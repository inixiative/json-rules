import { unitAmountProblem } from '../amount';
import { edgePeriod, isEdgeExpr, isPeriodExpr, namedPeriod, rollingShift } from '../dateExpr';
import { rangeExprRequired } from '../errors';
import type { DateOperator } from '../operator';
import { isRelativeUnit, PERIOD_UNITS, WINDOW_OPERATORS } from '../operatorCatalog';
import type { RawWhereTerminal } from '../toPrisma/rawWhere/terminal';
import type { DateExpr } from '../types';
import { SOURCE_KEYS } from '../valueSource';
import { pushIssue, refuseUnknownKeys } from './context';
import { isPlainObject } from './plainObject';
import { canRawWherePath } from './rawWhere';
import type { ValidationContext } from './types';
import { validateSource } from './valueSource';

// --- Date-expression validation ---
export const validateRelativeUnits = (
  units: unknown,
  path: string,
  context: ValidationContext,
  depth: number,
  terminal: RawWhereTerminal | null = null,
): void => {
  if (!isPlainObject(units) || Object.keys(units).length === 0) {
    pushIssue(
      context,
      path,
      'invalid_relative_units',
      'Relative offset requires at least one unit',
    );
    return;
  }
  for (const [key, magnitude] of Object.entries(units)) {
    if (!isRelativeUnit(key)) {
      pushIssue(
        context,
        `${path}.${key}`,
        'invalid_relative_unit',
        `Unknown relative unit '${key}'`,
      );
      continue;
    }
    // An amount is a literal number or a value source; a `{ value }` is checked like a literal.
    refuseUnknownKeys(magnitude, SOURCE_KEYS, 'a unit amount', `${path}.${key}`, context);
    const allowPath =
      isPlainObject(magnitude) &&
      typeof (magnitude as Record<string, unknown>).path === 'string' &&
      canRawWherePath(
        (magnitude as Record<string, unknown>).path as string,
        terminal,
        context,
        depth,
        false,
      );
    const form = isPlainObject(magnitude)
      ? validateSource(magnitude, `${path}.${key}`, context, depth, allowPath)
      : 'literal';
    if (form === null || form === 'path' || form === 'bind') continue;
    const amount = form === 'value' ? (magnitude as Record<string, unknown>).value : magnitude;
    const problem = unitAmountProblem(amount, key);
    if (problem) pushIssue(context, `${path}.${key}`, 'invalid_relative_magnitude', problem);
  }
};

const validatePeriodUnit = (unit: unknown, path: string, context: ValidationContext): void => {
  if (typeof unit !== 'string' || !PERIOD_UNITS.includes(unit)) {
    pushIssue(context, path, 'invalid_period_unit', `Unknown period unit '${String(unit)}'`);
  }
};

export const validateDateExpr = (
  expr: DateExpr,
  operator: DateOperator | undefined,
  path: string,
  context: ValidationContext,
  depth: number,
  terminal: RawWhereTerminal | null = null,
): void => {
  if (Object.keys(expr).length !== 1) {
    pushIssue(
      context,
      path,
      'invalid_date_expression',
      'A date expression takes one key (ago, ahead, this, last, next, start, or end)',
    );
    return;
  }
  const isRange = operator !== undefined && WINDOW_OPERATORS.includes(operator);

  const rolling = rollingShift(expr);
  if (rolling) {
    validateRelativeUnits(rolling[0], path, context, depth, terminal);
    return;
  }

  if (isPeriodExpr(expr)) {
    validatePeriodUnit(namedPeriod(expr), path, context);
    return;
  }

  if (isEdgeExpr(expr)) {
    if (isRange) {
      pushIssue(context, path, 'invalid_date_range', rangeExprRequired(operator).message);
      return;
    }
    const period = edgePeriod(expr);
    if (!isPlainObject(period) || !isPeriodExpr(period) || Object.keys(period).length !== 1) {
      pushIssue(context, path, 'invalid_period_unit', `start/end requires a this/last/next period`);
      return;
    }
    validatePeriodUnit(namedPeriod(period), path, context);
    return;
  }

  pushIssue(context, path, 'invalid_date_expression', 'Unrecognized date expression');
};
