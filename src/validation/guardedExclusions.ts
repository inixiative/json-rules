import { EXCLUSION_OPERATORS, SET_OPERATORS } from '../operatorCatalog';
import { type ConditionNode, isPlainGroup } from '../traverse';
import type { Condition } from '../types';
import { isPlainObject } from './plainObject';

// Not the simplifier's `literalKindOf`: what a guarded exclusion may name must not grow with what
// the simplifier can fold.
const isScalarLiteral = (value: unknown): boolean =>
  typeof value === 'string' || typeof value === 'boolean' || Number.isFinite(value);

// A column of the row itself: no path into a relation, no bridge, no scope reference.
const isOwnField = (field: unknown): field is string =>
  typeof field === 'string' && !/[.:[\]]/.test(field);

// `coerceRule` stamps `coerceType` on what an editor saves; no other extra key passes.
const hasOnlyKeys = (node: ConditionNode, keys: readonly string[]): boolean =>
  Object.keys(node).every((key) => key === 'coerceType' || keys.includes(key));

const isPlainExists = (node: unknown): node is { field: string; operator: 'exists' } =>
  isPlainObject(node) &&
  node.operator === 'exists' &&
  isOwnField(node.field) &&
  hasOnlyKeys(node, ['field', 'operator']);

const excludesLiterals = ({ operator, value }: ConditionNode): boolean => {
  if (!EXCLUSION_OPERATORS.includes(operator as string)) return false;
  const values = SET_OPERATORS.includes(operator as string) ? value : [value];
  return Array.isArray(values) && values.length > 0 && Array.from(values).every(isScalarLiteral);
};

// Each guarded exclusion read as `true`, since its `exists` already fails on a missing value; every
// other node keeps its index. Only the outer `all` counts: a caller checking literals against its
// schema reads the rule's own conjuncts, so an exclusion any deeper would pass it unread.
export const withoutGuardedExclusions = (condition: Condition): Condition => {
  if (!isPlainGroup(condition, 'all')) return condition;
  const fieldsWithPlainExists = new Set(
    condition.all.filter(isPlainExists).map(({ field }) => field),
  );
  const isGuardedExclusion = (node: unknown): boolean =>
    isPlainObject(node) &&
    fieldsWithPlainExists.has(node.field as string) &&
    hasOnlyKeys(node, ['field', 'operator', 'value']) &&
    excludesLiterals(node);
  return { all: condition.all.map((node) => (isGuardedExclusion(node) ? true : node)) };
};
