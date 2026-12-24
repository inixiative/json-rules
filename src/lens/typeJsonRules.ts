import { type JsonTag, jsonTagOf, own, parseJsonType } from '@inixiative/field-map';
import { isPlainObject } from 'es-toolkit';
import { resolveCaseInsensitive } from '../engineGlobals';
import { asksForNullItem, isExistenceTest } from '../field';
import { isJsonEntry } from '../fieldMap/entry';
import type { FieldMapSet } from '../fieldMap/types';
import { type MapStep, type MapVisit, walkMaps } from '../fieldMap/walk';
import { Operator } from '../operator';
import { FieldKind, type RuleTarget } from '../operatorCatalog';
import { canonicalPath, formatPathSegments, pathSegments } from '../scope';
import { conditionShape, conjuncts, mapCondition } from '../traverse';
import type { Condition, DateRule, Rule } from '../types';
import type { ValidationIssue } from '../validation';
import { type JsonHolds, jsonFitViolations } from './fieldFit';
import { markJsonRule } from './jsonMark';

type Maps = FieldMapSet['maps'];

/** The model a rule reads, and what the `equals` rules beside it, or around it, hold each field to. */
type Scope = { visit: MapVisit; held: ReadonlyMap<string, string> };

/**
 * Reads each rule on a tagged Json column by the type its rows hold: the tag's own, or the one the
 * map's `jsonTypes` gives the key an `equals` in the same `all` names. A rule that doesn't fit the
 * type is an issue. The compilers read the mark left on the others: a list is searched for an item
 * alone. With no key to go by, a `@json` rule is left as it is.
 */
export const typeJsonRules = (
  condition: Condition,
  maps: Maps,
  from: MapVisit,
  target: RuleTarget,
): { typed: Condition; issues: ValidationIssue[] } => {
  const issues: ValidationIssue[] = [];
  // What isn't a rule is the compiler's to refuse, by name.
  if (!isPlainObject(condition)) return { typed: condition, issues };
  const typed = mapCondition<Scope>(
    condition,
    {
      rewrite: (node, scope) => {
        if (!['field', 'date'].includes(conditionShape(node) as string)) return node;
        const rule = node as unknown as Rule | DateRule;
        const step = lastStep(rule.field, scope.visit, maps);
        const tag = step?.entry?.kind === 'scalar' ? jsonTagOf(step.entry) : null;
        const type = step && tag && typeOfRows(tag, step, rule.field, scope.held, maps);
        const nullItem = 'operator' in rule && asksForNullItem(rule, rule.value);
        if (!type) {
          // check() finds a null item in the row; a database is asked for one only where a type allows it.
          const mayBeList = !step?.entry || step.entry.isList || isJsonEntry(step.entry);
          if (
            nullItem &&
            mayBeList &&
            target !== 'check' &&
            !leavesMaps(rule.field, scope.visit, maps)
          )
            issues.push({
              path: rule.field,
              code: 'unsupported_target',
              message: `${target} looks for a null item only in a Json list whose type has a '?' ('String?'), and '${rule.field}' has none; use check()`,
            });
          return node;
        }
        const { coerceType } = rule as Rule;
        // A builder stamps the column's own kind, Json, which says nothing of what it holds.
        const names = coerceType === FieldKind.Json ? undefined : coerceType;
        issues.push(...jsonFitViolations({ ...rule, coerceType: names } as Rule, type));
        const problem =
          type.type === 'DateTime'
            ? `'${rule.field}' holds dates in JSON, as text the database can't compare as dates; use check(), or a DateTime column`
            : names !== undefined && names !== type.type
              ? `coerceType '${names}' overrides the ${type.type ?? 'unknown type'} '${rule.field}' holds, but ${target} compares it as stored; use check()`
              : undefined;
        if (problem && target !== 'check' && !nullItem && !isExistenceTest(rule as Rule))
          issues.push({ path: rule.field, code: 'unsupported_target', message: problem });
        return markJsonRule(node, type.isList ? 'list' : 'value');
      },
      arms: (node, { visit, held }) => ({ visit, held: heldBeside(node as Condition, held) }),
      below: (node, { visit }) => {
        const next = lastStep(node.field, visit, maps)?.next;
        return next ? { visit: next, held: new Map() } : false;
      },
    },
    { visit: from, held: new Map() },
  );
  return { typed, issues };
};

/** The step a path ends on; null when it stops short of its end (undeclared, or inside Json). */
const lastStep = (field: unknown, visit: MapVisit, maps: Maps): MapStep | null => {
  if (typeof field !== 'string') return null;
  const segments = pathSegments(field);
  const step = [...walkMaps(maps, visit, segments)].at(-1);
  return step?.index === segments.length - 1 ? step : null;
};

/** Whether a path reads another source, whose map isn't here: a compiler leaves it to check(). */
const leavesMaps = (field: string, visit: MapVisit, maps: Maps): boolean =>
  [...walkMaps(maps, visit, field)].some(({ at }) => !own(maps, at.mapName));

const typeOfRows = (
  tag: JsonTag,
  { at, field }: MapStep,
  path: string,
  held: Scope['held'],
  maps: Maps,
): JsonHolds | null => {
  if ('type' in tag) return tag;
  const key = held.get(formatPathSegments([...pathSegments(path).slice(0, -1), tag.typeBy]));
  const types = own(own(own(maps, at.mapName)?.jsonTypes, at.modelName), field);
  const name = key === undefined ? undefined : own(types, key);
  if (name !== undefined) return parseJsonType(name, tag.isList);
  return tag.isList ? { isList: true, isNullable: true } : null;
};

const heldBeside = (group: Condition, outer: Scope['held']): Scope['held'] => {
  const held = new Map(outer);
  for (const child of conjuncts(group)) {
    if (conditionShape(child) !== 'field') continue;
    const { field, operator, value, caseInsensitive } = child as Rule;
    if (operator !== Operator.equals || typeof value !== 'string') continue;
    if (!resolveCaseInsensitive(caseInsensitive)) held.set(canonicalPath(field), value);
  }
  return held;
};
