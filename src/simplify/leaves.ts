import { Operator } from '../operator';
import { catalogEntry, holdsForEmpty } from '../operatorCatalog';
import { parseScopeRef } from '../scope';
import { conditionShape } from '../traverse';
import type { ArrayRule, Condition, Rule } from '../types';

export const PLAIN_LITERAL_FIELD_KEYS = new Set([
  'field',
  'operator',
  'value',
  'caseInsensitive',
  'coerceType',
]);
export const NUMERIC_INTERVAL_KEYS = new Set(['field', 'operator', 'value', 'coerceType']);
export const DATE_KEYS = new Set(['field', 'dateOperator', 'value']);
export const AGGREGATE_KEYS = new Set([
  'field',
  'aggregate',
  'operator',
  'value',
  'condition',
  'filter',
  'coerceType',
]);

export const normalizeNumber = (value: number): number => (Object.is(value, -0) ? 0 : value);

export const hasOnlyDefinedKeys = (
  record: Record<string, unknown>,
  allowed: Set<string>,
): boolean => {
  const keys = Object.keys(record);
  if (Reflect.ownKeys(record).length !== keys.length) return false;
  return keys.every((key) => record[key] === undefined || allowed.has(key));
};

export const isPlainPath = (field: string): boolean =>
  field !== '' && !field.includes('[') && !field.includes(']') && parseScopeRef(field) === null;

export const asPlainFieldRule = (arm: Condition): Rule | null => {
  if (typeof arm !== 'object' || arm === null) return null;
  if (conditionShape(arm) !== 'field') return null;
  const rule = arm as Rule;
  return rule.error === undefined ? rule : null;
};

/** Whether a declared array rule requires at least one element (never holds on an empty array). */
export const requiresElement = (rule: ArrayRule): boolean =>
  catalogEntry(rule.arrayOperator, 'array') !== undefined && !holdsForEmpty(rule);

/** Whether a plain field leaf is `{ operator: 'in', value: [] }`, which matches no row. */
export const isEmptyInRule = (arm: Condition): boolean => {
  const rule = asPlainFieldRule(arm);
  if (!rule || rule.operator !== Operator.in) return false;
  if (!hasOnlyDefinedKeys(rule as unknown as Record<string, unknown>, PLAIN_LITERAL_FIELD_KEYS)) {
    return false;
  }
  return Array.isArray(rule.value) && rule.value.length === 0;
};
