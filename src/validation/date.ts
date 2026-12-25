import { isValid } from 'date-fns';
import { clockFloorProblem, writtenOffset } from '../clock';
import { parseDateValue } from '../date';
import { DEFAULT_ZONE, isDateExpr } from '../dateExpr';
import { noCompiledForm, rangeExprRequired, unknownOperator } from '../errors';
import { entryShape } from '../fieldMap/shape';
import { isOrderedValue } from '../number';
import {
  catalogEntry,
  comparatorOf,
  DAY_NAMES,
  getValueShape,
  isDayName,
} from '../operatorCatalog';
import { columnCompareError, dateColumnCompare } from '../toPrisma/columnRef';
import {
  canRawWhereDateColumnCompare,
  canRawWhereDateField,
} from '../toPrisma/rawWhere/capabilities';
import type { RawWhereTerminal } from '../toPrisma/rawWhere/terminal';
import { readsDate } from '../toSql/date';
import type { DateRule } from '../types';
import { pushIssue, targetSlug } from './context';
import { validateDateExpr } from './dateExpr';
import { validateOffset } from './offset';
import { operatorCompiles, rawWhereTerminalFor } from './rawWhere';
import { validateFieldRef } from './ref';
import type { ValidationContext } from './types';
import { refuseSqlRowRange, validateSource } from './valueSource';

export const validateDateRule = (
  rule: Record<string, unknown>,
  path: string,
  context: ValidationContext,
  depth: number,
): void => {
  validateFieldRef(rule, 'Date rule requires a string field', path, context, depth);

  if (typeof rule.dateOperator !== 'string' || !catalogEntry(rule.dateOperator, 'date')) {
    pushIssue(
      context,
      `${path}.dateOperator`,
      'invalid_date_operator',
      unknownOperator(rule.dateOperator, 'date').message,
    );
    return;
  }

  const operator = rule.dateOperator;
  const fieldTerminal = rawWhereTerminalFor(rule, context, depth);
  const terminal = canRawWhereDateField(fieldTerminal, context.map) ? fieldTerminal : null;
  validateOffset(rule, 'date', operator, path, context, depth, terminal);
  const clockProblem = clockFloorProblem(rule.value, writtenOffset(rule.offset));
  if (clockProblem) pushIssue(context, path, 'clock_unit_below_floor', clockProblem);

  if (!operatorCompiles(operator, 'date', terminal, context))
    pushIssue(
      context,
      `${path}.dateOperator`,
      `unsupported_${targetSlug(context.target)}_date_operator`,
      `Date operator '${operator}' is not supported by ${context.target}()`,
    );

  const item = context.itemScopes[depth - 1];
  if (context.target === 'toSql' && item && !readsDate(entryShape(item)))
    pushIssue(
      context,
      `${path}.dateOperator`,
      'unsupported_sql_date_operator',
      noCompiledForm('toSql', "A date rule on '$'", 'it is not a date column').message,
    );

  const comparesColumn = comparatorOf(operator, 'date') !== undefined;
  const form = validateSource(rule, path, context, depth, comparesColumn);
  if (form === null) return;
  refuseSqlRowRange(rule, operator, path, context);
  if (
    context.target === 'toPrisma' &&
    typeof rule.field === 'string' &&
    typeof rule.path === 'string' &&
    comparesColumn
  ) {
    const model = context.scopeModels[depth - 1];
    const nested = depth > 1;
    const compare = dateColumnCompare(rule as unknown as DateRule, context.map, model, {
      nested,
      inStep: context.stepScopes[depth - 1],
    });
    if (
      'problem' in compare &&
      !canRawWhereDateColumnCompare(rule, terminal, context.map, model, nested)
    )
      pushIssue(
        context,
        `${path}.path`,
        'unsupported_prisma_path',
        columnCompareError(rule.path, compare.problem).message,
      );
  }
  if (form !== 'value') return;

  const { value } = rule;
  const shape = getValueShape(operator, 'date');
  if (shape === 'dayList') {
    if (!Array.isArray(value) || !value.every((day) => typeof day === 'string' && isDayName(day)))
      pushIssue(
        context,
        `${path}.value`,
        'invalid_day_list',
        `Date operator '${operator}' requires an array of day names (${DAY_NAMES.join(', ')})`,
      );
    return;
  }
  // A window takes an expression range (period or rolling) only, not a literal pair.
  if (shape === 'dateWindow' && !isDateExpr(value)) {
    pushIssue(context, `${path}.value`, 'invalid_date_range', rangeExprRequired(operator).message);
    return;
  }
  if (shape !== 'dateRange') {
    validateDateValue(value, operator, `${path}.value`, context, depth, terminal);
    return;
  }
  if (!isDatePair(value)) {
    pushIssue(
      context,
      `${path}.value`,
      'invalid_date_range',
      `Date operator '${operator}' requires a two-item date range`,
    );
    return;
  }
  value.forEach((end, i) => {
    validateDateValue(end, operator, `${path}.value[${i}]`, context, depth, terminal);
  });
};

// One date: an expression (ago/ahead, this/last/next, start/end), or a literal that must parse,
// since one that doesn't would persist clean and then fail at evaluation.
const validateDateValue = (
  value: unknown,
  operator: string,
  path: string,
  context: ValidationContext,
  depth: number,
  terminal: RawWhereTerminal | null,
): void => {
  if (isDateExpr(value)) validateDateExpr(value, operator, path, context, depth, terminal);
  else if (!isOrderedValue(value))
    pushIssue(
      context,
      path,
      'invalid_date_value',
      `Date operator '${operator}' requires a date-like value`,
    );
  else if (!isValid(parseDateValue(value, DEFAULT_ZONE)))
    pushIssue(
      context,
      path,
      'invalid_date_value',
      `Date operator '${operator}' value '${String(value)}' does not parse as a date`,
    );
};

const isDatePair = (value: unknown): value is [unknown, unknown] =>
  Array.isArray(value) &&
  value.length === 2 &&
  (isOrderedValue(value[0]) || isDateExpr(value[0])) &&
  (isOrderedValue(value[1]) || isDateExpr(value[1]));
