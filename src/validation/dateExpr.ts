import { unitAmountProblem } from '../amount';
import { edgePeriod, isPeriodExpr, namedPeriod, rollingShift } from '../dateExpr';
import { rangeExprRequired, unknownPeriodUnit } from '../errors';
import { isPeriodUnit, isRelativeUnit, WINDOW_OPERATORS } from '../operatorCatalog';
import type { RawWhereTerminal } from '../toPrisma/rawWhere/terminal';
import type { DateExpr, EdgeExpr } from '../types';
import { SOURCE_KEYS } from '../valueSource';
import { pushIssue, refuseUnknownKeys } from './context';
import { isPlainObject } from './plainObject';
import { canRawWherePath } from './rawWhere';
import type { ValidationContext } from './types';
import { validateSource } from './valueSource';

export const validateRelativeUnits = (
  units: unknown,
  path: string,
  context: ValidationContext,
  depth: number,
  terminal: RawWhereTerminal | null,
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
    const at = `${path}.${key}`;
    if (!isRelativeUnit(key)) {
      pushIssue(context, at, 'invalid_relative_unit', `Unknown relative unit '${key}'`);
      continue;
    }
    // An amount is a literal number or a value source; a `{ value }` is checked like a literal.
    let amount = magnitude;
    if (isPlainObject(magnitude)) {
      refuseUnknownKeys(magnitude, SOURCE_KEYS, 'a unit amount', at, context);
      const allowPath = canRawWherePath(magnitude, terminal, context, depth);
      if (validateSource(magnitude, at, context, depth, allowPath) !== 'value') continue;
      amount = magnitude.value;
    }
    const problem = unitAmountProblem(amount, key);
    if (problem) pushIssue(context, at, 'invalid_relative_magnitude', problem);
  }
};

const validatePeriodUnit = (unit: unknown, path: string, context: ValidationContext): void => {
  if (!isPeriodUnit(unit))
    pushIssue(context, path, 'invalid_period_unit', unknownPeriodUnit(unit).message);
};

export const validateDateExpr = (
  expr: DateExpr,
  operator: string | undefined,
  path: string,
  context: ValidationContext,
  depth: number,
  terminal: RawWhereTerminal | null,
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
  const rolling = rollingShift(expr);
  if (rolling) {
    validateRelativeUnits(rolling[0], path, context, depth, terminal);
    return;
  }

  if (isPeriodExpr(expr)) {
    validatePeriodUnit(namedPeriod(expr), path, context);
    return;
  }

  // An edge is a single point.
  if (operator !== undefined && WINDOW_OPERATORS.includes(operator)) {
    pushIssue(context, path, 'invalid_date_range', rangeExprRequired(operator).message);
    return;
  }
  const period = edgePeriod(expr as EdgeExpr);
  if (!isPlainObject(period) || !isPeriodExpr(period) || Object.keys(period).length !== 1) {
    pushIssue(context, path, 'invalid_period_unit', 'start/end requires a this/last/next period');
    return;
  }
  validatePeriodUnit(namedPeriod(period), path, context);
};
