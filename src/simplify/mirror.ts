import { omit } from 'es-toolkit';
import { MIRRORED_OPERATORS } from '../operatorCatalog';
import { parseScopeRef } from '../scope';
import { type ConditionNode, canonicalKey, conditionShape } from '../traverse';
import { hasOnlyDefinedKeys } from './leaves';

const FIELD_KEYS = new Set(['field', 'operator', 'path', 'coerceType', 'caseInsensitive', 'error']);
const DATE_KEYS = new Set(['field', 'dateOperator', 'path', 'error']);

/** One key for a comparison of two paths, whichever of them is the field: `a before b` is
 *  `b after a`. Null when changing the sides round could change the answer: check() reads date text
 *  as a date only beside a Date in `field`, unless `coerceType` says what both sides are. */
export const mirroredKey = (node: ConditionNode, nesting: number): string | null => {
  const shape = conditionShape(node);
  const isDate = shape === 'date';
  if (!isDate && (shape !== 'field' || node.coerceType === undefined)) return null;
  if (!hasOnlyDefinedKeys(node, isDate ? DATE_KEYS : FIELD_KEYS)) return null;
  const { field, path } = node;
  const operatorKey = isDate ? 'dateOperator' : 'operator';
  const operator = node[operatorKey] as string;
  const mirrored = MIRRORED_OPERATORS[operator];
  if (typeof field !== 'string' || typeof path !== 'string' || !mirrored) return null;

  // A bare field reads the item the rule sits in, and a bare path the row.
  const scoped = (ref: string, depth: number) =>
    parseScopeRef(ref) ? ref : `${'$'.repeat(depth)}.${ref}`;
  const left = scoped(field, 1);
  const right = scoped(path, nesting + 1);
  const rest = omit(node, ['field', 'path', operatorKey]);
  return canonicalKey(
    left <= right
      ? { ...rest, left, [operatorKey]: operator, right }
      : { ...rest, left: right, [operatorKey]: mirrored, right: left },
  );
};
