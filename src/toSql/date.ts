import { resolveExpr } from '../amount';
import { assertWithinClockFloor } from '../clock';
import { coerceDateLiteral, dayNumbers } from '../date';
import {
  isDateExpr,
  requireNow,
  resolveDateExprRange,
  resolvePointForOperator,
  rollingShift,
} from '../dateExpr';
import { noCompiledForm, rangeExprRequired, unknownOperator } from '../errors';
import { type FieldShape, isRootRequiredColumn } from '../fieldMap/shape';
import { forwardFkPath } from '../fieldMap/walk';
import { orderPair, readPair } from '../number';
import { DateOperator } from '../operator';
import { NEGATED_OPERATORS } from '../operatorCatalog';
import type { DateExpr, DateRule } from '../types';
import { compareSql, noOperandSql, orderedSql, orNull, rangeSql } from './compare';
import { type FieldSql, resolveField } from './join';
import { offsetDate } from './offset';
import { nextParam } from './params';
import { asInstant, readsRow, shiftDate } from './shift';
import { restoreState, snapshotState } from './state';
import type { BuilderState } from './types';
import {
  compileTimeRead,
  dateConfigOf,
  isMissing,
  NO_VALUE,
  type ResolvedRhs,
  resolveSource,
} from './valueSource';
import { walkField } from './walk';

// A known bound binds as an ISO instant, which compares against the column as stored. A bound
// read per row, or a date stored as text, compares as instants on both sides — independent of
// the column types and the session zone.
const asOperand = (rhs: ResolvedRhs, state: BuilderState): ResolvedRhs =>
  rhs.type === 'column' && !rhs.computed
    ? { type: 'column', sql: asInstant(rhs, state), computed: true }
    : rhs;

// A date reads from a DateTime column, or text (a String column, a Json path), or a field the map
// doesn't declare; a number, an enum, a list or a whole Json column is not one on Postgres.
const readsDate = (shape: FieldShape | undefined): boolean =>
  shape === undefined ||
  shape === 'instant' ||
  shape === 'text' ||
  shape === 'json-path' ||
  shape === 'unknown';
const notADate = (field: string): Error =>
  noCompiledForm('toSql', `A date rule on '${field}'`, 'it is not a date column');

const sides = (
  field: FieldSql,
  ends: ResolvedRhs[],
  state: BuilderState,
): { lhs: string; ends: ResolvedRhs[] } => {
  const perRow = ends.some((end) => end.type === 'column');
  const text = field.shape === 'json-path' || field.shape === 'text';
  if (!perRow && !text) return { lhs: field.sql, ends };
  return { lhs: asInstant(field, state), ends: ends.map((end) => asOperand(end, state)) };
};

export const buildDateRule = (rule: DateRule, state: BuilderState): string => {
  let walk = walkField(rule.field, state);
  let fk = forwardFkPath(walk, state.map);
  while (fk) {
    walk = walkField(fk, state);
    fk = forwardFkPath(walk, state.map);
  }
  const field = resolveField(rule.field, state);
  if (!readsDate(field.shape)) throw notADate(rule.field);
  const nullable = !(isRootRequiredColumn(walk) && field.shape === 'instant');
  const beforeOperand = snapshotState(state);
  const operand = resolveSource(rule, state);
  if (operand.type === 'column' && !readsDate(operand.shape))
    throw notADate(String(rule.path ?? rule.field));
  if (!isMissing(operand)) {
    const by = rule.offset === undefined ? undefined : resolveSource(rule.offset, state);
    assertWithinClockFloor(
      operand.type === 'value' ? operand.value : undefined,
      by?.type === 'value' ? by.value : undefined,
    );
  }
  const ordered = orderedSql(rule.dateOperator, 'date');
  if (ordered) {
    const point = resolvePoint(rule, operand, state);
    if (isMissing(point)) {
      restoreState(state, beforeOperand);
      return noOperandSql(field.sql, { negated: ordered.negated, nullable });
    }
    const { lhs, ends } = sides(field, [point], state);
    return compareSql(lhs, ordered.symbol, ends[0], { negated: ordered.negated, nullable }, state);
  }

  const range = (
    resolveEnds: () => [ResolvedRhs, ResolvedRhs] | null,
    negated: boolean,
  ): string => {
    const pair = resolveEnds();
    if (!pair || pair.some(isMissing)) {
      restoreState(state, beforeOperand);
      return rangeSql(field.sql, null, { negated, nullable }, state);
    }
    const { lhs, ends } = sides(field, pair, state);
    return rangeSql(lhs, ends as [ResolvedRhs, ResolvedRhs], { negated, nullable }, state);
  };

  switch (rule.dateOperator) {
    case DateOperator.within:
    case DateOperator.notWithin:
      return range(
        () => resolveWindow(rule, operand, state),
        NEGATED_OPERATORS.includes(rule.dateOperator),
      );

    case DateOperator.between:
    case DateOperator.notBetween:
      return range(
        () => resolveRange(rule, operand, state),
        NEGATED_OPERATORS.includes(rule.dateOperator),
      );

    case DateOperator.dayIn:
    case DateOperator.dayNotIn: {
      const negated = rule.dateOperator === DateOperator.dayNotIn;
      if (operand.type === 'column')
        throw noCompiledForm('toSql', `A weekday list read from the row ('${rule.path}')`);
      const numbers = dayNumbers(operand.value);
      if (numbers === null) return noOperandSql(field.sql, { negated, nullable });
      const unique = [...new Set(numbers)];
      if (unique.length === 0) return negated ? 'TRUE' : 'FALSE';
      if (unique.length === 7) {
        if (negated) return nullable ? `${field.sql} IS NULL` : 'FALSE';
        return nullable ? `${field.sql} IS NOT NULL` : 'TRUE';
      }
      const zone = nextParam(state, dateConfigOf(state).timeZone);
      const days = nextParam(state, unique);
      const dow = `EXTRACT(DOW FROM (${asInstant(field, state)} AT TIME ZONE ${zone}))`;
      if (rule.dateOperator === DateOperator.dayIn) return `${dow} = ANY(${days})`;
      return nullable ? orNull(field.sql, `${dow} <> ALL(${days})`) : `${dow} <> ALL(${days})`;
    }

    default:
      throw unknownOperator((rule as DateRule).dateOperator, 'date');
  }
};

const nowOperand = (state: BuilderState): ResolvedRhs => ({
  type: 'value',
  value: requireNow(dateConfigOf(state)),
});

const expressionPoint = (expr: DateExpr, operator: string, state: BuilderState): ResolvedRhs => {
  const rolling = rollingShift(expr);
  if (rolling && readsRow(rolling[0])) return shiftDate(nowOperand(state), ...rolling, state);
  const resolved = resolveExpr(expr, compileTimeRead(state));
  if (resolved === null) return NO_VALUE;
  return {
    type: 'value',
    value: resolvePointForOperator(resolved, operator, dateConfigOf(state)),
  };
};

const toPoint = (value: unknown, operator: string, state: BuilderState): ResolvedRhs => {
  if (value === null || value === undefined) return NO_VALUE;
  if (isDateExpr(value)) return expressionPoint(value, operator, state);
  return { type: 'value', value: coerceDateLiteral(value, dateConfigOf(state).timeZone) };
};

const withOffset = (rhs: ResolvedRhs, rule: DateRule, state: BuilderState): ResolvedRhs =>
  rule.offset === undefined ? rhs : offsetDate(rhs, rule.offset, state);

const resolvePoint = (rule: DateRule, source: ResolvedRhs, state: BuilderState): ResolvedRhs => {
  const point = source.type === 'column' ? source : toPoint(source.value, rule.dateOperator, state);
  return withOffset(point, rule, state);
};

const resolveWindow = (
  rule: DateRule,
  source: ResolvedRhs,
  state: BuilderState,
): [ResolvedRhs, ResolvedRhs] | null => {
  if (isMissing(source)) return null;
  if (source.type === 'column' || !isDateExpr(source.value))
    throw rangeExprRequired(rule.dateOperator);
  const rolling = rollingShift(source.value);
  if (rolling && readsRow(rolling[0])) {
    const now = nowOperand(state);
    const moved = shiftDate(now, ...rolling, state);
    return rolling[1] === -1 ? [moved, now] : [now, moved];
  }
  const resolved = resolveExpr(source.value, compileTimeRead(state));
  if (resolved === null) return null;
  const ends = resolveDateExprRange(resolved, dateConfigOf(state));
  return [
    { type: 'value', value: ends[0] },
    { type: 'value', value: ends[1] },
  ];
};

const resolveRange = (
  rule: DateRule,
  source: ResolvedRhs,
  state: BuilderState,
): [ResolvedRhs, ResolvedRhs] | null => {
  if (isMissing(source)) return null;
  const raw = source.type === 'value' ? source.value : undefined;
  const points = readPair(raw, rule.dateOperator).map((el) =>
    toPoint(el, rule.dateOperator, state),
  );
  if (points.some(isMissing)) return null;
  const [first, second] = points;
  let ends: ResolvedRhs[] = points;
  if (first.type === 'value' && second.type === 'value') {
    ends = orderPair([first.value as Date, second.value as Date]).map((value) => ({
      type: 'value' as const,
      value,
    }));
  }
  return ends.map((end) => withOffset(end, rule, state)) as [ResolvedRhs, ResolvedRhs];
};
