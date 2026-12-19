import { own } from '@inixiative/field-map';
import { pruneAbsentArms } from '../algebra';
import { isDateExpr, isPeriodExpr } from '../dateExpr';
import { hasNoOperand } from '../field';
import { Operator } from '../operator';
import {
  catalogEntry,
  HOLDS_ON_ABSENT_OPERATORS,
  NEGATED_OPERATORS,
  NON_NULL_DATE_COMPLEMENTS,
  NON_NULL_EXISTENCE_OPERATORS,
} from '../operatorCatalog';
import { conditionShape, isPlainGroup } from '../traverse';
import type { ArrayRule, Condition, DateRule, Rule, WindowFields } from '../types';
import { hasPath } from '../valueSource';
import { hasWindow } from '../window';
import type { SimplifyContext } from './edits';
import {
  asPlainFieldRule,
  DATE_KEYS,
  hasOnlyDefinedKeys,
  isPlainPath,
  PLAIN_LITERAL_FIELD_KEYS,
  requiresElement,
} from './leaves';

const addPrefixes = (target: Set<string>, field: string): void => {
  target.add(field);
  for (let dot = field.indexOf('.'); dot !== -1; dot = field.indexOf('.', dot + 1)) {
    target.add(field.slice(0, dot));
  }
};

const fieldGuaranteesPresence = (rule: Rule): boolean => {
  if (!isPlainPath(rule.field) || catalogEntry(rule.operator, 'field') === undefined) return false;
  if (NON_NULL_EXISTENCE_OPERATORS.includes(rule.operator)) return true;
  if (HOLDS_ON_ABSENT_OPERATORS.includes(rule.operator)) return false;
  if (hasNoOperand(rule, rule.value)) return false;
  // `equals` against a `path`, `bind`, or `offset` may match `null === null`; require a literal.
  if (rule.operator === Operator.equals) {
    if (rule.value === null || rule.value === undefined) return false;
    if (hasPath(rule) || typeof rule.bind === 'string' || rule.offset !== undefined) return false;
  }
  if (rule.operator === Operator.in && Array.isArray(rule.value) && rule.value.includes(null)) {
    return false;
  }
  return true;
};

const guaranteedPresentPaths = (condition: Condition): Set<string> => {
  const out = new Set<string>();
  const shape = conditionShape(condition);
  if (shape === 'all') {
    const arms = (condition as { all?: unknown }).all;
    if (!Array.isArray(arms)) return out;
    for (const child of arms) {
      for (const path of guaranteedPresentPaths(child as Condition)) out.add(path);
    }
    return out;
  }
  if (shape === 'any') {
    const arms = (condition as { any?: unknown }).any;
    if (!Array.isArray(arms) || arms.length === 0) return out;
    let common = guaranteedPresentPaths(arms[0] as Condition);
    for (let i = 1; i < arms.length && common.size > 0; i++) {
      const next = guaranteedPresentPaths(arms[i] as Condition);
      common = new Set([...common].filter((path) => next.has(path)));
    }
    return common;
  }
  if (shape === 'field') {
    const rule = condition as Rule;
    if (fieldGuaranteesPresence(rule)) addPrefixes(out, rule.field);
    return out;
  }
  if (shape === 'date') {
    const rule = condition as DateRule;
    if (
      isPlainPath(rule.field) &&
      catalogEntry(rule.dateOperator, 'date') !== undefined &&
      !NEGATED_OPERATORS.includes(rule.dateOperator)
    ) {
      addPrefixes(out, rule.field);
    }
    return out;
  }
  if (shape === 'array') {
    const rule = condition as ArrayRule;
    if (
      typeof rule.field === 'string' &&
      isPlainPath(rule.field) &&
      !hasWindow(rule as WindowFields) &&
      requiresElement(rule)
    ) {
      addPrefixes(out, rule.field);
    }
  }
  return out;
};

const nullCheckField = (arm: Condition): string | null => {
  const rule = asPlainFieldRule(arm);
  if (!rule || !isPlainPath(rule.field)) return null;
  if (rule.operator === Operator.notExists) return rule.field;
  if (rule.operator !== Operator.equals || rule.value !== null) return null;
  const record = rule as unknown as Record<string, unknown>;
  return hasOnlyDefinedKeys(record, PLAIN_LITERAL_FIELD_KEYS) ? rule.field : null;
};

const rewriteNegatedDateWhenPresent = (
  arm: Condition,
  presentPathCounts: ReadonlyMap<string, number>,
): Condition | null => {
  if (conditionShape(arm) !== 'date') return null;
  const node = arm as unknown as Record<string, unknown>;
  if (typeof node.field !== 'string' || !presentPathCounts.has(node.field)) return null;
  if (!hasOnlyDefinedKeys(node, DATE_KEYS)) return null;
  // Bare period expressions anchor to `start` on `notBefore` vs `end` on `onOrAfter`; skip them.
  if (isDateExpr(node.value) && isPeriodExpr(node.value)) return null;
  const replacement = own(NON_NULL_DATE_COMPLEMENTS, String(node.dateOperator));
  if (!replacement) return null;
  return { field: node.field, dateOperator: replacement, value: node.value } as Condition;
};

export const simplifyAllPresence = (
  rawArms: Condition[],
  ctx: SimplifyContext,
): Condition[] | false => {
  const result = pruneAbsentArms(rawArms, {
    presentPathsOf: guaranteedPresentPaths,
    absentPathOf: nullCheckField,
    disjunctsOf: (arm) => (isPlainGroup(arm, 'any') ? arm.any : null),
    conjunctsOf: (arm) => (isPlainGroup(arm, 'all') ? arm.all : [arm]),
    rebuildDisjunction: ctx.any,
    rewriteArm: rewriteNegatedDateWhenPresent,
  });
  if (result === 'contradiction') return false;
  const { arms, presentPathCounts } = result;
  return arms.filter((arm) => {
    const rule = asPlainFieldRule(arm);
    if (!rule || rule.operator !== Operator.exists || !isPlainPath(rule.field)) return true;
    const count = presentPathCounts.get(rule.field) ?? 0;
    if (count > 1) {
      presentPathCounts.set(rule.field, count - 1);
      return false;
    }
    return true;
  });
};
