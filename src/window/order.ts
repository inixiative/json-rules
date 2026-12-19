import { readOwnPath } from '../scope';
import type { OrderBy, WindowFields } from '../types';

/** Two sort keys in `dir` order, a NULL (or absent) one last either way — the extreme element
 *  is the extreme value, as "latest" or "earliest" reads. */
const compareNullsLast = (a: unknown, b: unknown, dir: 'asc' | 'desc'): number => {
  const aNull = a === null || a === undefined;
  const bNull = b === null || b === undefined;
  if (aNull && bNull) return 0;
  if (aNull) return 1;
  if (bNull) return -1;
  const x = a instanceof Date ? a.getTime() : (a as number | string);
  const y = b instanceof Date ? b.getTime() : (b as number | string);
  let order = 0;
  if (x < y) order = -1;
  else if (x > y) order = 1;
  return dir === 'asc' ? order : -order;
};

/**
 * Records sorted by an `OrderBy`, the way every rail orders a window: each key in turn, read as an
 * own-property path, `dir` order, a NULL (or absent) value last in either direction; ties keep their
 * input order. A new array; the input is not mutated. `read` reads a key off a record (a lens
 * reads a Decimal column as its number).
 */
export const orderRecords = <T>(
  items: readonly T[],
  orderBy: OrderBy,
  read: (item: T, field: string) => unknown = readOwnPath,
): T[] =>
  [...items].sort((a, b) => {
    for (const { field, dir } of orderBy) {
      const order = compareNullsLast(read(a, field), read(b, field), dir);
      if (order !== 0) return order;
    }
    return 0;
  });

/**
 * Apply the window pipeline to an array: filter → order → skip → take.
 * `filterFn` evaluates `rule.filter` per item and must be supplied by the caller
 * when `rule.filter` is set (window stays free of the evaluator).
 * Direction comes from orderBy `dir`; take/skip are positive offsets.
 */
export const applyWindow = <T>(
  items: T[],
  rule: WindowFields,
  filterFn?: (item: T) => boolean,
): T[] => {
  let out = items;
  if (rule.filter !== undefined && filterFn) out = out.filter(filterFn);
  if (rule.orderBy?.length) out = orderRecords(out, rule.orderBy);
  if (rule.skip !== undefined) out = out.slice(rule.skip);
  if (rule.take !== undefined) out = out.slice(0, rule.take);
  return out;
};
