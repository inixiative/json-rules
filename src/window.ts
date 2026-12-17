import { isPlainObject } from 'lodash-es';
import { ArrayOperator, Operator } from './operator';
import {
  AGGREGATE_MODE_CATALOG,
  isValueAggregateMode,
  LOWER_BOUND_OPERATORS,
  UPPER_BOUND_OPERATORS,
} from './operatorCatalog';
import { readOwnPath } from './scope';
import { allOf, conditionShape } from './traverse';
import type { AggregateRule, ArrayRule, Condition, OrderBy, WindowFields } from './types';
import type { ValidationIssue } from './validate';
import { hasPath } from './valueSource';

/** True when a rule carries any windowing selector (filter/orderBy/take/skip). */
export const hasWindow = (rule: WindowFields): boolean =>
  rule.filter !== undefined ||
  !!rule.orderBy?.length ||
  rule.take !== undefined ||
  rule.skip !== undefined;

/** What is wrong with the shape of the `orderBy` at `path`: an issue per bad item, or one for the
 *  list itself; none when it is a list of `{ field, dir }`. */
export const orderByShapeIssues = (orderBy: unknown, path: string): ValidationIssue[] =>
  Array.isArray(orderBy)
    ? orderBy.flatMap((item, index) =>
        isPlainObject(item) &&
        typeof item.field === 'string' &&
        (item.dir === 'asc' || item.dir === 'desc')
          ? []
          : [
              {
                path: `${path}[${index}]`,
                code: 'invalid_order_by',
                message: "orderBy entries must be { field: string, dir: 'asc' | 'desc' }",
              },
            ],
      )
    : [{ path, code: 'invalid_order_by', message: 'orderBy must be an array of { field, dir }' }];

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

const conditionOpAndField = (condition: unknown): { op: string; field: string } | null => {
  if (typeof condition !== 'object' || condition === null) return null;
  let c = condition as Record<string, unknown>;
  let shape = conditionShape(c);
  // Unwrap trivial single-arm logical wrappers (e.g. from `andCondition` / `orCondition`).
  while ((shape === 'all' || shape === 'any') && c.error === undefined) {
    const list = c[shape];
    if (
      !Array.isArray(list) ||
      list.length !== 1 ||
      typeof list[0] !== 'object' ||
      list[0] === null
    )
      return null;
    c = list[0] as Record<string, unknown>;
    shape = conditionShape(c);
  }
  if ((shape !== 'field' && shape !== 'date') || typeof c.field !== 'string') return null;
  // A per-item `path` varies across items, so max(field) > threshold(maxRow) ≠ ∃row. field > threshold(row).
  if (hasPath(c)) return null;
  return { op: String(shape === 'date' ? c.dateOperator : c.operator), field: c.field };
};

/**
 * Extremal-window rewrite for compilation (toPrisma).
 *
 * When `take: 1` selects the extremal element (max via desc / min via asc; NULLs sort last, so
 * it is the extreme non-null value when there is one) and the condition compares that same
 * ordered field with a monotonic positive operator, the windowed predicate collapses to un-windowed
 * array rules (preserving any `filter`, e.g. lens soft-delete/tenant clamps):
 *   - any  + (desc & lower-bound) | (asc & upper-bound)  ⟺  some filtered element satisfies it
 *   - none + (desc & lower-bound) | (asc & upper-bound)  ⟺  no filtered element satisfies it
 *   - all  + (desc & upper-bound) | (asc & lower-bound)  ⟺  no filtered element exists, or some
 *     filtered element has a value and every filtered element with one satisfies it
 * `atLeast: 1` is treated as `any`. Returns the de-windowed condition, or null when the
 * rule is windowed but not extremal-eligible (caller throws "unsupported").
 */
const extremalRewrite = (rule: ArrayRule): Condition | null => {
  if (rule.skip !== undefined && rule.skip !== 0) return null;
  if (rule.take !== 1) return null;
  if (rule.orderBy?.length !== 1) return null;
  const { field: orderField, dir } = rule.orderBy[0];
  if (dir !== 'asc' && dir !== 'desc') return null;

  let kind: 'all' | 'any' | 'none' | null = null;
  if (rule.arrayOperator === ArrayOperator.all) kind = 'all';
  else if (rule.arrayOperator === ArrayOperator.any) kind = 'any';
  else if (rule.arrayOperator === ArrayOperator.none) kind = 'none';
  else if (rule.arrayOperator === ArrayOperator.atLeast && rule.count === 1) kind = 'any';
  if (!kind) return null;

  const cof = conditionOpAndField(rule.condition);
  if (!cof || cof.field !== orderField) return null;
  const isUpper = UPPER_BOUND_OPERATORS.includes(cof.op);
  const isLower = LOWER_BOUND_OPERATORS.includes(cof.op);
  if (!isUpper && !isLower) return null;

  const max = dir === 'desc';
  const aligned =
    kind === 'all' ? (max && isUpper) || (!max && isLower) : (max && isLower) || (!max && isUpper);
  if (!aligned) return null;

  const { filter, orderBy, take, skip, count, ...rest } = rule;
  const withFilter = (cond: Condition): Condition =>
    filter !== undefined ? allOf([filter, cond]) : cond;
  if (kind === 'any' || kind === 'none') {
    return {
      ...rest,
      arrayOperator: kind === 'any' ? ArrayOperator.any : ArrayOperator.none,
      condition: withFilter(rule.condition as Condition),
    } as ArrayRule;
  }
  const present = { field: orderField, operator: Operator.exists } as Condition;
  const presentFiltered = withFilter(present);
  const emptyBranch: Condition =
    filter !== undefined
      ? ({ field: rule.field, arrayOperator: ArrayOperator.none, condition: filter } as ArrayRule)
      : ({ field: rule.field, arrayOperator: ArrayOperator.empty } as ArrayRule);
  return {
    any: [
      emptyBranch,
      {
        all: [
          { field: rule.field, arrayOperator: ArrayOperator.any, condition: presentFiltered },
          {
            ...rest,
            arrayOperator: ArrayOperator.all,
            condition: { if: presentFiltered, then: rule.condition },
          },
        ],
      },
    ],
  } as Condition;
};

/**
 * Apply the window pipeline to an array: filter → order → skip → take.
 * `filterFn` evaluates `rule.filter` per item and must be supplied by the caller
 * when `rule.filter` is set (window.ts stays free of the evaluator).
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

/** Two sort keys in `dir` order, a NULL (or absent) one last either way — the extreme element
 *  is the extreme value, as "latest" or "earliest" reads. */
const compareNullsLast = (a: unknown, b: unknown, dir: 'asc' | 'desc'): number => {
  const aNull = a === null || a === undefined;
  const bNull = b === null || b === undefined;
  if (aNull || bNull) return aNull === bNull ? 0 : aNull ? 1 : -1;
  const x = a instanceof Date ? a.getTime() : (a as number | string);
  const y = b instanceof Date ? b.getTime() : (b as number | string);
  const order = x < y ? -1 : x > y ? 1 : 0;
  return dir === 'asc' ? order : -order;
};

/**
 * A windowed array or aggregate rule as one Prisma can compile, or null when it can't. A filter
 * alone selects the elements a rule reads, so it folds into the rule: into the condition of any /
 * none / a count / an aggregate, as the antecedent of `all`, and as the condition of `none` / `any`
 * for `empty` / `notEmpty`. An extremal window (with or without a pre-window filter) rewrites as
 * `extremalRewrite` does.
 */
export const windowRewrite = (rule: ArrayRule | AggregateRule): Condition | null => {
  if (!hasWindow(rule)) return rule as Condition;
  const ordered = !!rule.orderBy?.length || rule.take !== undefined || rule.skip !== undefined;
  if (rule.filter !== undefined && !ordered) {
    const { filter, ...rest } = rule;
    if ('aggregate' in rule)
      return {
        ...rest,
        condition: rule.condition === undefined ? filter : allOf([filter, rule.condition]),
      } as Condition;
    switch (rule.arrayOperator) {
      case 'all':
        return {
          ...rest,
          condition: { if: filter, then: rule.condition === undefined ? true : rule.condition },
        } as Condition;
      case 'empty':
        return { ...rest, arrayOperator: 'none', condition: filter } as Condition;
      case 'notEmpty':
        return { ...rest, arrayOperator: 'any', condition: filter } as Condition;
      default:
        return {
          ...rest,
          condition: rule.condition === undefined ? filter : allOf([filter, rule.condition]),
        } as Condition;
    }
  }
  return 'aggregate' in rule ? null : extremalRewrite(rule);
};
