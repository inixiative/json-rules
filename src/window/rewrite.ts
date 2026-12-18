import { ArrayOperator, Operator } from '../operator';
import { LOWER_BOUND_OPERATORS, UPPER_BOUND_OPERATORS } from '../operatorCatalog';
import { allOf, conditionShape, valueRefs } from '../traverse';
import type { AggregateRule, ArrayRule, Condition } from '../types';
import { hasWindow } from './shape';

const conditionOpAndField = (condition: unknown): { op: string; field: string } | null => {
  if (typeof condition !== 'object' || condition === null) return null;
  let current = condition as Record<string, unknown>;
  let shape = conditionShape(current);
  // Unwrap trivial single-arm logical wrappers (e.g. from `andCondition` / `orCondition`).
  while ((shape === 'all' || shape === 'any') && current.error === undefined) {
    const list = current[shape];
    if (
      !Array.isArray(list) ||
      list.length !== 1 ||
      typeof list[0] !== 'object' ||
      list[0] === null
    ) {
      return null;
    }
    current = list[0] as Record<string, unknown>;
    shape = conditionShape(current);
  }
  if ((shape !== 'field' && shape !== 'date') || typeof current.field !== 'string') return null;
  // A per-item path (direct, offset, or rolling unit) varies across items, so
  // max(field) > threshold(maxRow) ≠ ∃row. field > threshold(row).
  if (valueRefs(current).length > 0) return null;
  return {
    op: String(shape === 'date' ? current.dateOperator : current.operator),
    field: current.field,
  };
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

  const target = conditionOpAndField(rule.condition);
  if (!target || target.field !== orderField) return null;
  const isUpper = UPPER_BOUND_OPERATORS.includes(target.op);
  const isLower = LOWER_BOUND_OPERATORS.includes(target.op);
  if (!isUpper && !isLower) return null;

  const isMax = dir === 'desc';
  const aligned = kind === 'all' ? isMax === isUpper : isMax === isLower;
  if (!aligned) return null;

  const { filter, orderBy, take, skip, count, ...rest } = rule;
  const withFilter = (condition: Condition): Condition =>
    filter !== undefined ? allOf([filter, condition]) : condition;
  if (kind === 'any' || kind === 'none') {
    return {
      ...rest,
      arrayOperator: kind === 'any' ? ArrayOperator.any : ArrayOperator.none,
      condition: withFilter(rule.condition as Condition),
    } as ArrayRule;
  }
  const present = { field: orderField, operator: Operator.exists } as Condition;
  const presentFiltered = withFilter(present);
  const emptyBranch: ArrayRule =
    filter !== undefined
      ? { field: rule.field, arrayOperator: ArrayOperator.none, condition: filter }
      : { field: rule.field, arrayOperator: ArrayOperator.empty };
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
 * A windowed array or aggregate rule as one Prisma can compile, or null when it can't. A filter
 * alone selects the elements a rule reads, so it folds into the rule: into the condition of any /
 * none / a count / an aggregate, as the antecedent of `all`, and as the condition of `none` / `any`
 * for `empty` / `notEmpty`. An extremal window (with or without a pre-window filter) rewrites as
 * `extremalRewrite` does.
 */
export const windowRewrite = (rule: ArrayRule | AggregateRule): Condition | null => {
  if (!hasWindow(rule)) return rule as Condition;
  const hasOrderOrSlice =
    !!rule.orderBy?.length || rule.take !== undefined || rule.skip !== undefined;
  if (rule.filter !== undefined && !hasOrderOrSlice) {
    const { filter, ...rest } = rule;
    if ('arrayOperator' in rule) {
      if (rule.arrayOperator === ArrayOperator.empty) {
        return { ...rest, arrayOperator: ArrayOperator.none, condition: filter } as Condition;
      }
      if (rule.arrayOperator === ArrayOperator.notEmpty) {
        return { ...rest, arrayOperator: ArrayOperator.any, condition: filter } as Condition;
      }
      if (rule.condition === undefined) return rest as Condition;
      if (rule.arrayOperator === ArrayOperator.all) {
        return { ...rest, condition: { if: filter, then: rule.condition } } as Condition;
      }
      return { ...rest, condition: allOf([filter, rule.condition]) } as Condition;
    }
    return {
      ...rest,
      condition: rule.condition === undefined ? filter : allOf([filter, rule.condition]),
    } as Condition;
  }
  return 'aggregate' in rule ? null : extremalRewrite(rule);
};
