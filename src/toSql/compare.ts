import {
  type Comparator,
  comparatorOf,
  NEGATED_OPERATORS,
  type OperatorFamily,
} from '../operatorCatalog';
import { nextParam } from './params';
import type { BuilderState } from './types';
import { isMissing, type ResolvedRhs } from './valueSource';

// A field against an operand, for the field and date compilers alike. A negated comparison is
// the complement of its positive form, as check() evaluates it: SQL's three-valued logic makes
// it NULL — never true — for a NULL field, so every negation carries the NULL rows explicitly.
// An operand that reads nothing matches no row, and a negation keeps the NULL fields only.

/** A comparator as SQL. */
const SQL_COMPARATOR: Record<Comparator, string> = {
  lt: '<',
  lte: '<=',
  gt: '>',
  gte: '>=',
  equals: '=',
};

/** An ordered or counting comparison's SQL symbol and whether it negates (keeps NULL); undefined for any
 *  other operator. */
export const orderedSql = (
  operator: string,
  family: OperatorFamily,
): { symbol: string; negated: boolean } | undefined => {
  const comparator = comparatorOf(operator, family);
  return comparator
    ? { symbol: SQL_COMPARATOR[comparator], negated: NEGATED_OPERATORS.includes(operator) }
    : undefined;
};

const operandSql = (rhs: ResolvedRhs, state: BuilderState): string =>
  rhs.type === 'column' ? rhs.sql : nextParam(state, rhs.value);

export const orNull = (field: string, expr: string): string => `(${expr} OR ${field} IS NULL)`;

export type CompareFlags = { negated: boolean; nullable?: boolean };

/** No operand to compare against: no row, or the NULL fields for a negation. */
export const noOperandSql = (field: string, { negated, nullable = true }: CompareFlags): string =>
  negated && nullable ? `${field} IS NULL` : 'FALSE';

/** `field <symbol> operand`. */
export const compareSql = (
  field: string,
  symbol: string,
  rhs: ResolvedRhs,
  flags: CompareFlags,
  state: BuilderState,
): string => {
  if (isMissing(rhs)) return noOperandSql(field, flags);
  const comparison = `${field} ${symbol} ${operandSql(rhs, state)}`;
  const { negated, nullable = true } = flags;
  return negated && nullable ? orNull(field, comparison) : comparison;
};

/** `field BETWEEN a AND b`. Ends known now arrive sorted; ends read per row sort in SQL
 *  (SYMMETRIC), and a per-row end that reads NULL matches nothing. */
export const rangeSql = (
  field: string,
  ends: [ResolvedRhs, ResolvedRhs] | null,
  flags: CompareFlags,
  state: BuilderState,
): string => {
  if (!ends || ends.some(isMissing)) return noOperandSql(field, flags);
  const [a, b] = ends.map((end) => operandSql(end, state));
  const perRow = ends.some((end) => end.type === 'column');
  const symmetric = perRow ? 'SYMMETRIC ' : '';
  const { negated, nullable = true } = flags;
  if (!negated) return `${field} BETWEEN ${symmetric}${a} AND ${b}`;
  const outside = `${field} NOT BETWEEN ${symmetric}${a} AND ${b}`;
  const guarded = perRow ? `(${outside} AND ${a} IS NOT NULL AND ${b} IS NOT NULL)` : outside;
  return nullable ? orNull(field, guarded) : guarded;
};

/** Membership (`in` / `notIn`) with empty-set and NULL handling shared by `toSql`, JSON
 *  comparisons, and `toWhereSql`. */
export const membershipSql = (
  field: string,
  operator: 'in' | 'notIn',
  split: { values: unknown[]; hasNull: boolean },
  buildExpr: (values: unknown[]) => string,
  nullable = true,
): string => {
  const { values, hasNull } = split;
  if (operator === 'in') {
    if (!values.length) return hasNull ? `${field} IS NULL` : 'FALSE';
    const expr = buildExpr(values);
    return hasNull && nullable ? orNull(field, expr) : expr;
  }
  if (!values.length) return hasNull ? `${field} IS NOT NULL` : 'TRUE';
  const expr = buildExpr(values);
  if (!hasNull) return nullable ? orNull(field, expr) : expr;
  return nullable ? `(${expr} AND ${field} IS NOT NULL)` : expr;
};
