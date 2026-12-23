import { isPlainObject } from 'es-toolkit';
import { AGGREGATE_MODE_CATALOG, isValueAggregateMode } from '../operatorCatalog';
import type { WindowFields } from '../types';
import { unknownKeyIssues } from '../unknownKeys';
import type { ValidationIssue } from '../validation';

const ORDER_BY_KEYS = ['field', 'dir'];

/** True when a rule carries ordering or slicing (`orderBy`/`take`/`skip`). */
export const hasOrderOrSlice = (rule: WindowFields): boolean =>
  !!rule.orderBy?.length || rule.take !== undefined || rule.skip !== undefined;

/** True when a rule carries any windowing selector (`filter`/`orderBy`/`take`/`skip`). */
export const hasWindow = (rule: WindowFields): boolean =>
  rule.filter !== undefined || hasOrderOrSlice(rule);

/** What is wrong with the shape of the `orderBy` at `path`: an issue per bad item, or one for the
 *  list itself; none when it is a list of `{ field, dir }`. */
export const orderByShapeIssues = (orderBy: unknown, path: string): ValidationIssue[] => {
  if (!Array.isArray(orderBy)) {
    return [
      { path, code: 'invalid_order_by', message: 'orderBy must be an array of { field, dir }' },
    ];
  }
  return orderBy.flatMap((item, index) => {
    const valid =
      isPlainObject(item) &&
      typeof item.field === 'string' &&
      (item.dir === 'asc' || item.dir === 'desc');
    if (valid)
      return unknownKeyIssues(item, ORDER_BY_KEYS, 'an orderBy entry', `${path}[${index}]`);
    return [
      {
        path: `${path}[${index}]`,
        code: 'invalid_order_by',
        message: "orderBy entries must be { field: string, dir: 'asc' | 'desc' }",
      },
    ];
  });
};

/** Whether a `pick` returns one value: its window takes one row. Any other `take`, or none, picks
 *  a list. */
export const picksOne = (window: WindowFields): boolean => window.take === 1;

/** Whether an aggregate gives no value over no items: `avg`, `min` / `max`, and a pick of one
 *  (`sum` and `count` give 0, a list is empty). */
export const isNullOverNoValues = (
  node: WindowFields & { aggregate: { mode?: unknown } },
): boolean => {
  const { mode } = node.aggregate;
  return (
    isValueAggregateMode(mode) &&
    AGGREGATE_MODE_CATALOG[mode].nullOverNoValues &&
    (mode !== 'pick' || picksOne(node))
  );
};
