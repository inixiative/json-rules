import { separatedKey } from '@inixiative/field-map';
import type { Operator } from '../operator';
import { HOLDS_ON_ABSENT_OPERATORS, NO_VALUE_OPERATORS } from '../operatorCatalog';
import { parseScopeRef, pathSegments, type ScopeRef } from '../scope';
import { conditionShape, conjuncts, leafSources, valueRefs, visitCondition } from '../traverse';
import type { Condition } from '../types';
import { pushIssue } from './context';
import { isPlainObject } from './plainObject';
import type { ValidationContext } from './types';

const NOT_POSITIVE_SHAPES = ['if', 'array', 'aggregate'];

// A rule that names a missing value: `equals null`, or `in` with null among its values. It holds on
// every row without one, so it is not positive (Aron 2026-11-19: "If you have a null check,
// everything that matches that null check matches").
const namesMissingValue = (node: Record<string, unknown>): boolean => {
  const value =
    isPlainObject(node.value) && 'value' in (node.value as object)
      ? (node.value as { value: unknown }).value
      : node.value;
  if (!('value' in node)) return false;
  if (node.operator === 'equals') return value === null;
  if (node.operator === 'in') return Array.isArray(value) && value.includes(null);
  return false;
};

const fieldScopeRef = (field: string): ScopeRef =>
  parseScopeRef(field) ?? { depth: 1, path: field };

// The value a ref reads, keyed by `(depth, path)` as `check()` reads it: `$.a`, `a` and `["a"]`
// name one depth-1 value, while `$$.a` is a distinct depth-2 read.
const readKey = (ref: string): string => {
  const { depth, path } = fieldScopeRef(ref);
  return separatedKey(String(depth), ...pathSegments(path));
};

// The field a match compares with another read (a path or a bind): two missing values match, so
// it needs exists. A comparison with a literal already fails on a missing value.
const matchedField = (node: Record<string, unknown>): string | null => {
  if (typeof node.field !== 'string') return null;
  if (typeof node.operator === 'string' && NO_VALUE_OPERATORS.includes(node.operator as Operator))
    return null;
  const matchesARead =
    valueRefs(node).length > 0 ||
    leafSources(node).some(({ source }) => typeof source.bind === 'string');
  return matchesARead ? node.field : null;
};

// The key of the row a field is read on, in the same scope depth: `org.deletedAt` needs `org.id`
// (depth 1), `$$.org.deletedAt` needs `$$.org.id` (depth 2).
const rowKeyBeside = (field: string, rowKey: string): string => {
  const { depth, path } = fieldScopeRef(field);
  return separatedKey(String(depth), ...pathSegments(path).slice(0, -1), rowKey);
};

const formatPathSegments = (segments: readonly string[]): string =>
  segments
    .map((segment, index) => {
      if (/[.[\]"]/.test(segment)) return `[${JSON.stringify(segment)}]`;
      return index === 0 ? segment : `.${segment}`;
    })
    .join('');

const rowKeyFieldBeside = (field: string, rowKey: string): string => {
  const { depth, path } = fieldScopeRef(field);
  const prefix = depth > 1 ? `${'$'.repeat(depth)}.` : '';
  return `${prefix}${formatPathSegments([...pathSegments(path).slice(0, -1), rowKey])}`;
};

// The fields an `all` makes exist for everything under it: its `exists` conjuncts.
const existsInAll = (children: Condition[]): string[] =>
  conjuncts({ all: children }).flatMap((child) => {
    const node = isPlainObject(child) ? (child as Record<string, unknown>) : {};
    return node.operator === 'exists' && typeof node.field === 'string'
      ? [readKey(node.field)]
      : [];
  });

// why: an `all`'s `exists` holds for its siblings but an `any`'s does not, a scope visitCondition does not carry; complete because the positive gate refuses every other shape
const validateExistsWithMatches = (
  condition: unknown,
  at: string,
  exists: ReadonlySet<string>,
  context: ValidationContext,
): void => {
  if (!isPlainObject(condition)) return;
  const node = condition as Record<string, unknown>;
  if (Array.isArray(node.all)) {
    const inner = new Set([...exists, ...existsInAll(node.all as Condition[])]);
    node.all.forEach((child, i) => {
      validateExistsWithMatches(child, `${at}.all[${i}]`, inner, context);
    });
    return;
  }
  if (Array.isArray(node.any)) {
    node.any.forEach((child, i) => {
      validateExistsWithMatches(child, `${at}.any[${i}]`, exists, context);
    });
    return;
  }
  const shape = conditionShape(node);
  if (shape !== 'field' && shape !== 'date') return;
  const field = matchedField(node);
  if (field && !exists.has(readKey(field)))
    pushIssue(
      context,
      at,
      'matchWithoutExists',
      `\`${field}\` is matched against another read, and two missing values match: put { field: '${field}', operator: 'exists' } beside it in an all`,
    );
  if (
    context.rowKey &&
    shape === 'field' &&
    typeof node.field === 'string' &&
    namesMissingValue(node) &&
    !exists.has(rowKeyBeside(node.field, context.rowKey))
  )
    pushIssue(
      context,
      at,
      'nullCheckWithoutRowKey',
      `\`${node.field}\` is checked for null, which also holds where its row is missing: put { field: '${rowKeyFieldBeside(node.field, context.rowKey)}', operator: 'exists' } beside it in an all`,
    );
};

export const validatePositive = (condition: unknown, context: ValidationContext): void => {
  validateExistsWithMatches(condition, '$', new Set(), context);
  visitPositiveShapes(condition, context);
};

const visitPositiveShapes = (condition: unknown, context: ValidationContext): void =>
  visitCondition(condition as Condition, (node) => {
    const shape = conditionShape(node);
    const operator = node.operator ?? node.dateOperator;
    if (
      (shape && NOT_POSITIVE_SHAPES.includes(shape)) ||
      (typeof operator === 'string' && HOLDS_ON_ABSENT_OPERATORS.includes(operator))
    )
      pushIssue(
        context,
        '$',
        'notPositive',
        `${shape === 'field' || shape === 'date' ? operator : shape} can hold on a missing value`,
      );
    else if (
      !context.rowKey &&
      shape === 'field' &&
      namesMissingValue(node as Record<string, unknown>)
    )
      pushIssue(
        context,
        '$',
        'notPositive',
        `${operator} null holds on every row without a value: name the value that is there`,
      );
    return false;
  });
