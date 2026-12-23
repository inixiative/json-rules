import { isValid } from 'date-fns';
import { clockFloorProblem, writtenOffset } from '../clock';
import { parseDateValue } from '../date';
import { DEFAULT_ZONE, isDateExpr } from '../dateExpr';
import { rangeExprRequired, unknownOperator } from '../errors';
import { isOrderedValue } from '../number';
import type { DateOperator } from '../operator';
import {
  catalogEntry,
  comparatorOf,
  DAY_NAMES,
  getValueShape,
  isDayName,
  isOperatorSupportedForTarget,
  WINDOW_OPERATORS,
} from '../operatorCatalog';
import { columnCompareError, dateColumnCompare } from '../toPrisma/columnRef';
import {
  canRawWhereDateColumnCompare,
  canRawWhereDateField,
} from '../toPrisma/rawWhere/capabilities';
import type { DateRule } from '../types';
import { pushIssue, targetSlug } from './context';
import { validateDateExpr } from './dateExpr';
import { validateOffset } from './offset';
import { rawWhereTerminalFor } from './rawWhere';
import type { ValidationContext } from './types';
import { rejectSqlRowRange, validateField, validateSource } from './valueSource';

export const validateDateRule = (
  rule: Record<string, unknown>,
  path: string,
  context: ValidationContext,
  depth: number,
): void => {
  if (typeof rule.field !== 'string') {
    pushIssue(context, `${path}.field`, 'field_required', 'Date rule requires a string field');
  }
  validateField(rule, path, context, depth);

  if (typeof rule.dateOperator !== 'string' || !catalogEntry(rule.dateOperator, 'date')) {
    pushIssue(
      context,
      `${path}.dateOperator`,
      'invalid_date_operator',
      unknownOperator(rule.dateOperator, 'date').message,
    );
    return;
  }

  const operator = rule.dateOperator as DateOperator;
  const terminal = rawWhereTerminalFor(rule, context, depth);
  const dateRawWhereTerminal = canRawWhereDateField(terminal, context.map) ? terminal : null;
  validateOffset(rule, 'date', operator, path, context, depth, dateRawWhereTerminal);
  const clockProblem = clockFloorProblem(rule.value, writtenOffset(rule.offset));
  if (clockProblem) pushIssue(context, path, 'clock_unit_below_floor', clockProblem);

  const rawWhereDateOpSupported =
    dateRawWhereTerminal !== null && isOperatorSupportedForTarget(operator, 'date', 'toSql');
  if (!isOperatorSupportedForTarget(operator, 'date', context.target) && !rawWhereDateOpSupported) {
    pushIssue(
      context,
      `${path}.dateOperator`,
      `unsupported_${targetSlug(context.target)}_date_operator`,
      `Date operator '${operator}' is not supported by ${context.target}()`,
    );
  }

  const shape = getValueShape(operator, 'date');

  if (shape === 'dayList') {
    if (validateSource(rule, path, context, depth) !== 'value') return;
    const days = rule.value;
    if (!Array.isArray(days) || !days.every((day) => typeof day === 'string' && isDayName(day)))
      pushIssue(
        context,
        `${path}.value`,
        'invalid_day_list',
        `Date operator '${operator}' requires an array of day names (${DAY_NAMES.join(', ')})`,
      );
    return;
  }

  const allowDateColumnCompare = comparatorOf(operator, 'date') !== undefined;
  if (validateSource(rule, path, context, depth, allowDateColumnCompare) === null) return;
  rejectSqlRowRange(rule, operator, path, context);
  if (context.target === 'toPrisma' && typeof rule.path === 'string' && allowDateColumnCompare) {
    const compare = dateColumnCompare(
      rule as unknown as DateRule,
      context.map,
      context.scopeModels[depth - 1],
      { nested: depth > 1, inStep: context.stepScopes[depth - 1] === true },
    );
    if ('problem' in compare) {
      const rawWhereSupported = canRawWhereDateColumnCompare(
        rule,
        dateRawWhereTerminal,
        context.map,
        context.scopeModels[depth - 1],
        depth > 1,
      );
      if (!rawWhereSupported) {
        pushIssue(
          context,
          `${path}.path`,
          'unsupported_prisma_path',
          columnCompareError(rule.path, compare.problem).message,
        );
      }
    }
  }
  if (typeof rule.path === 'string' || typeof rule.bind === 'string') return;

  // Structured date expressions: ago/ahead, this/last/next, start/end.
  if (isDateExpr(rule.value)) {
    validateDateExpr(rule.value, operator, `${path}.value`, context, depth, dateRawWhereTerminal);
    return;
  }

  if (WINDOW_OPERATORS.includes(operator)) {
    // The range operators only accept an expression range (period or rolling), not a literal pair.
    pushIssue(context, `${path}.value`, 'invalid_date_range', rangeExprRequired(operator).message);
    return;
  }

  if (shape === 'dateRange') {
    if (!isDateRangeOrExprPair(rule.value)) {
      pushIssue(
        context,
        `${path}.value`,
        'invalid_date_range',
        `Date operator '${operator}' requires a two-item date range`,
      );
      return;
    }
    (rule.value as unknown[]).forEach((item, i) => {
      if (isDateExpr(item)) {
        validateDateExpr(
          item,
          operator,
          `${path}.value[${i}]`,
          context,
          depth,
          dateRawWhereTerminal,
        );
      } else if (isOrderedValue(item) && !isValid(parseDateValue(item, DEFAULT_ZONE))) {
        pushIssue(
          context,
          `${path}.value[${i}]`,
          'invalid_date_value',
          `Date operator '${operator}' value '${String(item)}' does not parse as a date`,
        );
      }
    });
    return;
  }

  if (!isOrderedValue(rule.value)) {
    pushIssue(
      context,
      `${path}.value`,
      'invalid_date_value',
      `Date operator '${operator}' requires a date-like value`,
    );
    return;
  }

  // A date-like value must actually parse — a string that survives validation but
  // fails the compilers/check() would persist clean and then fail at evaluation.
  if (!isValid(parseDateValue(rule.value, DEFAULT_ZONE))) {
    pushIssue(
      context,
      `${path}.value`,
      'invalid_date_value',
      `Date operator '${operator}' value '${String(rule.value)}' does not parse as a date`,
    );
  }
};

const isDateRangeOrExprPair = (value: unknown): boolean =>
  Array.isArray(value) &&
  value.length === 2 &&
  (isOrderedValue(value[0]) || isDateExpr(value[0])) &&
  (isOrderedValue(value[1]) || isDateExpr(value[1]));
