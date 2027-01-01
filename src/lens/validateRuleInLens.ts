import { isStrictSourcesEnabled } from '../engineGlobals';
import { ambiguousCondition, relationNotValue, relationsNotValue } from '../errors';
import { isExistenceTest } from '../field';
import { isRelationEntry } from '../fieldMap/entry.ts';
import { entryKind, valueKind } from '../fieldMap/shape';
import type { FieldMapEntry } from '../fieldMap/types';
import type { MapVisit } from '../fieldMap/walk.ts';
import {
  INTEGER_KINDS,
  isCountAggregateMode,
  isNumericAggregateMode,
  NUMERIC_KINDS,
} from '../operatorCatalog';
import { isWholeScope, parseScopeRef, readScopeRef } from '../scope';
import {
  conditionShape,
  elementRefs,
  isLogicalNode,
  valueRefRoles,
  visitCondition,
} from '../traverse';
import type { Condition, DateRule, Rule, WindowFields } from '../types';
import {
  type ValidationIssue,
  type ValidationResult,
  validateShape,
  validationResult,
} from '../validation';
import { numericAggregateKindIssue } from '../value/aggregateType';
import { picksOne } from '../window';
import { arrayFitViolation, leafFitViolations, ruleLiterals } from './fieldFit.ts';
import { narrowRuleWithPolicy } from './narrowRule.ts';
import type { Policy } from './policy';
import {
  anchorScope,
  itemFieldIssue,
  type LensPathEnd,
  LensRefusal,
  lensPathEnd,
  readLensPath,
  resolvePolicy,
  sourceLabelComparisonIssue,
  stepIntoField,
  type VisitScope,
} from './policy';
import { typeJsonRules } from './typeJsonRules.ts';
import type { Lens, LensNarrowing } from './types.ts';

const nodeSourceLabelComparisonIssue = (
  policy: Policy,
  kind: ReturnType<typeof conditionShape>,
  cond: Exclude<Condition, boolean>,
  walked: LensPathEnd,
  aggregate: { mode?: unknown; field?: unknown } | undefined,
  aggregateEnd: LensPathEnd | null,
): ValidationIssue | null => {
  const isPresence = 'operator' in cond && isExistenceTest(cond as unknown as Rule);
  if (kind === 'aggregate') {
    if (!('operator' in cond) || isPresence || isCountAggregateMode(aggregate?.mode)) return null;
    if (typeof aggregate?.field === 'string')
      return aggregateEnd
        ? sourceLabelComparisonIssue(policy, aggregateEnd, aggregate.field)
        : null;
    return isRelationEntry(walked.entry)
      ? null
      : sourceLabelComparisonIssue(policy, walked, (cond as { field: string }).field);
  }
  if (isRelationEntry(walked.entry) || (kind !== 'field' && kind !== 'date') || isPresence)
    return null;
  return sourceLabelComparisonIssue(policy, walked, (cond as Rule | DateRule).field);
};

const visit = (
  rule: Condition,
  policy: Policy,
  root: VisitScope,
  issues: ValidationIssue[],
  strictSources: boolean,
): void =>
  visitCondition<readonly VisitScope[]>(
    rule,
    (node, scopes) => {
      // A node of two kinds evaluates as one or the other depending on the rail; the gate
      // refuses it rather than vouch for half of it.
      const kind = conditionShape(node as Record<string, unknown>);
      if (kind === null) {
        issues.push({
          path: typeof node.field === 'string' ? node.field : '',
          code: 'ambiguous_condition',
          message: ambiguousCondition().message,
        });
        return false;
      }
      if (isLogicalNode(node)) return;
      const cond = node as unknown as Exclude<Condition, boolean>;

      // A bare ref resolves at the current visit; `$`-prefixed refs count scopes up the stack.
      const scopeFor = (ref: string): { scope: VisitScope; field: string } | null => {
        const target = readScopeRef(ref, scopes);
        if ('outOfBounds' in target) {
          issues.push({ path: ref, code: 'scope_out_of_bounds', message: target.outOfBounds });
          return null;
        }
        return { scope: target.scope, field: target.path };
      };

      let next: VisitScope = scopes[scopes.length - 1];
      let fieldOk = true;
      let walked: LensPathEnd | null = null;
      if ('field' in cond && typeof cond.field === 'string') {
        const step = stepIntoField(policy, scopes, cond.field);
        if ('issue' in step) {
          issues.push({ path: cond.field, ...step.issue });
          fieldOk = false;
        } else {
          ({ next, walked } = step);
        }
      }
      const terminalEntry: FieldMapEntry | null = walked?.entry ?? null;
      // What the comparison reads: the rule's field, or — a pick of one — the column it picks,
      // compared as a field rule on that column is. A list pick tests the list and a pick with
      // no `aggregate.field` a scalar list's elements: neither names one column to check.
      const { aggregate } = cond as unknown as { aggregate?: { mode?: unknown; field?: unknown } };
      const aggregateEnd =
        kind === 'aggregate' && !next.open && typeof aggregate?.field === 'string'
          ? lensPathEnd(policy, next, aggregate.field)
          : null;
      const pickedColumn =
        kind === 'aggregate' &&
        !next.open &&
        aggregate?.mode === 'pick' &&
        picksOne(cond as WindowFields) &&
        typeof aggregate.field === 'string'
          ? aggregate.field
          : null;
      const compared = pickedColumn === null ? walked : aggregateEnd;
      const terminalFieldName = compared?.field ?? null;
      const terminalIsEnum = compared?.entry.kind === 'enum';
      const terminalEnumType = compared?.entry.type ?? null;
      // Below a Json boundary the value is undeclared, so the column's own allowed set says
      // nothing about it — only gate a path that ends ON the declared entry.
      const terminalAllowedValues =
        compared && compared.jsonSubPath.length === 0
          ? compared.effect.allowedValues.get(compared.field)
          : undefined;

      // Gate every value-side ref — the RHS `path`, an offset `{ path }`, each magnitude `{ path }` —
      // the same way the LHS `field` is gated; otherwise a rule can reference outside the lens
      // through its comparison value. Prefixed refs resolve at the scope they name; bare refs read
      // the root row (resolve at the lens anchor). Inside an open scope a prefixed ref points
      // into the JSON value, so there is nothing to resolve — a root ref is still gated. An amount
      // reads a number, and a calendar unit's amount a whole number.
      for (const { ref, role } of valueRefRoles(cond as Record<string, unknown>)) {
        const target = parseScopeRef(ref)
          ? scopeFor(ref)
          : { scope: anchorScope(policy), field: ref };
        if (!target || target.scope.open) continue;
        const { item } = target.scope;
        if (item) {
          if (!isWholeScope(ref)) issues.push({ path: ref, ...itemFieldIssue(item) });
          else if (strictSources) {
            const labelComparisonIssue = sourceLabelComparisonIssue(policy, item, ref);
            if (labelComparisonIssue) issues.push(labelComparisonIssue);
          }
          continue;
        }
        const read = readLensPath(
          policy,
          target.scope,
          target.field,
          role === 'value'
            ? 'path (comparison ref) does not resolve through the narrowed lens'
            : 'offset or magnitude ref does not resolve through the narrowed lens',
        );
        if ('issue' in read) {
          issues.push({ path: ref, ...read.issue });
          continue;
        }
        const { entry } = read.end;
        // A ref reads a column; a relation is rows, which the clamp and the field's picks don't
        // scope.
        if (isRelationEntry(entry)) {
          issues.push({
            path: ref,
            code: 'not_in_lens',
            message: 'a value ref reads a column, not a relation',
          });
          continue;
        }
        if (strictSources) {
          const labelComparisonIssue = sourceLabelComparisonIssue(policy, read.end, ref);
          if (labelComparisonIssue) issues.push(labelComparisonIssue);
        }
        const kind = entryKind(entry);
        if (role === 'value' || role === 'shift' || kind === undefined) continue;
        const fits = role === 'whole' ? INTEGER_KINDS.includes(kind) : NUMERIC_KINDS.includes(kind);
        if (!fits)
          issues.push({
            path: ref,
            code: 'operator_kind_mismatch',
            message: `${role === 'whole' ? 'a calendar unit reads a whole number' : 'an offset or magnitude reads a number'}, not ${kind}`,
          });
      }

      if (!fieldOk) return false;

      // An array operator iterates its field. On a non-list the node cannot evaluate, and its
      // `condition`/`filter` have no element scope to resolve against — report it and stop.
      if ('arrayOperator' in cond && typeof cond.field === 'string' && terminalEntry) {
        const misfit = arrayFitViolation(cond.field, cond.arrayOperator, terminalEntry);
        if (misfit) {
          issues.push(misfit);
          return false;
        }
      }

      // A relation is rows, not a value: a to-many one takes an array operator, a to-one one
      // exists or doesn't.
      if (
        terminalEntry &&
        isRelationEntry(terminalEntry) &&
        (kind === 'field' || kind === 'date') &&
        (terminalEntry.isList || !isExistenceTest(cond as Rule))
      ) {
        const field = (cond as Rule).field;
        issues.push({
          path: field,
          code: 'operator_kind_mismatch',
          message: (terminalEntry.isList ? relationsNotValue(field) : relationNotValue(field))
            .message,
        });
        return false;
      }

      // Operator and literal against the field's kind (an aggregate's operator compares the
      // aggregate, not the field).
      // A scalar list's elements carry the kind (a stamp names it), but its operators test the list.
      if (!terminalEntry?.isList && (kind === 'field' || kind === 'date')) {
        issues.push(
          ...leafFitViolations(
            cond as Rule | DateRule,
            terminalEntry ? entryKind(terminalEntry) : undefined,
          ),
        );
      }

      // Under strictSources, a rule cannot compare a column that labels a source: presence tests
      // stay allowed, as do aggregate value reads (which carry no operator) and window orderBy.
      if (strictSources && walked) {
        const labelComparisonIssue = nodeSourceLabelComparisonIssue(
          policy,
          kind,
          cond,
          walked,
          aggregate,
          aggregateEnd,
        );
        if (labelComparisonIssue) issues.push(labelComparisonIssue);
      }

      if (pickedColumn !== null && compared && !isRelationEntry(compared.entry))
        issues.push(
          ...leafFitViolations(
            { ...cond, field: pickedColumn } as unknown as Rule,
            entryKind(compared.entry),
          ),
        );

      // A numeric aggregate rule (`sum` / `avg`, carrying an operator — not a value expression read
      // via `valueReads`, which `inferValueType` types): validate its column and any `coerceType`.
      if (kind === 'aggregate' && 'operator' in cond && isNumericAggregateMode(aggregate?.mode)) {
        const isRelationList = terminalEntry !== null && isRelationEntry(terminalEntry);
        const itemWalked = isRelationList ? aggregateEnd : null;
        if (isRelationList && aggregate?.field === undefined) {
          issues.push({
            path: (cond as Rule).field,
            code: 'invalid_aggregate_field',
            message: `'${aggregate?.mode}' over rows needs the field to read: aggregate.field`,
          });
        } else if (itemWalked && !isRelationEntry(itemWalked.entry) && itemWalked.entry.isList) {
          issues.push({
            path: aggregate.field as string,
            code: 'invalid_aggregate_field',
            message: `'${aggregate.field as string}' is not one value per row`,
          });
        } else {
          let itemEntry: FieldMapEntry | null = null;
          if (itemWalked && !isRelationEntry(itemWalked.entry)) {
            itemEntry = itemWalked.entry;
          } else if (!isRelationList && terminalEntry?.isList) {
            itemEntry = terminalEntry;
          }
          const inJson = itemWalked
            ? itemWalked.jsonSubPath.length > 0
            : (walked?.jsonSubPath.length ?? 0) > 0;
          const storedKind = itemEntry ? (valueKind(itemEntry, inJson) ?? null) : null;
          let atField = '';
          if (isRelationList && typeof aggregate.field === 'string') {
            atField = aggregate.field;
          } else if ('field' in cond && typeof cond.field === 'string') {
            atField = cond.field;
          }
          const issue = numericAggregateKindIssue(
            aggregate.mode,
            storedKind,
            (cond as Record<string, unknown>).coerceType,
            atField,
            atField,
          );
          if (issue) issues.push(issue);
        }
      }

      // The fields a relation node orders or aggregates by read its elements.
      if (!next.open)
        for (const ref of elementRefs(cond as Record<string, unknown>)) {
          const read = readLensPath(
            policy,
            next,
            ref,
            'an orderBy or aggregate field does not resolve through the narrowed lens',
          );
          if ('issue' in read) issues.push({ path: ref, ...read.issue });
        }

      // Value-set validation for leaf rules. Fires whenever the field carries an
      // allowed set — an enum (registry/narrowed) or any other kind with explicit
      // `values`.
      if (terminalAllowedValues && 'operator' in cond && terminalFieldName) {
        const literals = ruleLiterals(cond as { value?: unknown; path?: unknown });
        if (literals) {
          const allowed = new Set(terminalAllowedValues);
          const scope = terminalIsEnum
            ? `enum '${terminalEnumType}'`
            : `field '${terminalFieldName}'`;
          for (const v of literals) {
            if (typeof v === 'string' && !allowed.has(v)) {
              issues.push({
                path: terminalFieldName,
                code: 'value_not_allowed',
                message: `value '${v}' is not in the allowed set for ${scope} (allowed: ${[...allowed].join(', ')})`,
              });
            }
          }
        }
      }

      return [...scopes, next];
    },
    [root],
  );

/**
 * Gate a condition whose `field` refs are relative to a visit of `policy` — the shape of a
 * narrowing `where` anchored at a relation node or a model default. The policy keeps its real
 * anchor, so a bare `path` ref still resolves at the lens root (the root row) and a
 * `$.` ref at the visit. Internal to the lens layer.
 */
export const checkConditionAtVisit = (
  cond: Condition,
  policy: Policy,
  at: MapVisit,
  strictSources: boolean,
): ValidationIssue[] => {
  const issues: ValidationIssue[] = [];
  visit(cond, policy, { ...at, open: false }, issues, strictSources);
  return issues;
};

/** Gate and narrow a rule in one policy pass so callers (compileUnderLens) reuse the narrowed rule
 *  instead of resolving the policy and narrowing twice. */
export const validateAndNarrowRule = (
  rule: Condition,
  lensOrNarrowing: Lens | LensNarrowing,
): { gate: ValidationResult; narrowed?: Condition } => {
  const policy = resolvePolicy(lensOrNarrowing);
  try {
    const issues = checkConditionAtVisit(
      rule,
      policy,
      anchorScope(policy),
      isStrictSourcesEnabled(),
    );
    // What the gate admits, narrowRule must be able to narrow: a clamp it can't re-root under a
    // hop the rule crosses is refused here, with its message.
    const narrowed = issues.length === 0 ? narrowRuleWithPolicy(rule, policy) : undefined;
    // A clamp may hold the key a Json column's type reads, so types are checked once it is in.
    if (narrowed !== undefined)
      issues.push(...typeJsonRules(narrowed, policy.lens.maps, policy.anchor, 'check').issues);
    return { gate: validationResult(issues), narrowed };
  } catch (error) {
    // A clamp the lens refuses to apply on this rule's visits is the rule's refusal too.
    if (!(error instanceof LensRefusal)) throw error;
    return {
      gate: validationResult([{ path: '', code: error.code, message: error.message }]),
    };
  }
};

/** Gate a rule against a lens: every field and value-side ref resolves through it, every operator,
 *  value and amount fits the field it reaches, and the rule is well formed, as `validateRule` has it. */
export const validateRuleInLens = (
  rule: Condition,
  lensOrNarrowing: Lens | LensNarrowing,
): ValidationResult => {
  const { gate } = validateAndNarrowRule(rule, lensOrNarrowing);
  return gate.ok ? validateShape(rule) : gate;
};
