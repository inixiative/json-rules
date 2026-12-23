import { clockFloorProblem, writtenOffset } from '../clock';
import { unknownValueAggregateMode } from '../errors';
import {
  isNumericAggregateMode,
  isValueAggregateMode,
  VALUE_READING_AGGREGATE_MODES,
} from '../operatorCatalog';
import type { DateExpr, ValueAggregateMode } from '../types';
import { validateAggregateKind, validateAggregateReads } from './aggregate';
import { validateCoerceTypeName } from './coerceType';
import { newContext, pushIssue } from './context';
import { validateDateExpr } from './dateExpr';
import { validateOffsetSource } from './offset';
import { isPlainObject } from './plainObject';
import { validationResult } from './result';
import type { ValidationResult } from './types';
import { validateSource } from './valueSource';

/** A value expression's aggregate checked without data: what the aggregate rule over the same
 *  rows reads (its list field, window, `aggregate.field` and condition), with a value mode
 *  (VALUE_AGGREGATE_MODES) in place of the comparison. */
export const validateAggregateValue = (node: unknown): ValidationResult => {
  const context = newContext();
  const agg = isPlainObject(node) ? validateAggregateReads(node, '$', context, 1) : null;
  if (agg && !isValueAggregateMode(agg.mode))
    pushIssue(
      context,
      '$.aggregate.mode',
      'invalid_aggregate_mode',
      unknownValueAggregateMode(agg.mode).message,
    );
  const value = (isPlainObject(node) ? node : {}) as Record<string, unknown>;
  const mode = agg?.mode;
  // sum / avg parse each item as their aggregate rule does.
  if (isNumericAggregateMode(mode)) validateAggregateKind(value, '$', context, 1, mode);
  else if (value.coerceType !== undefined) {
    if (
      validateCoerceTypeName(value, '$', context) &&
      !VALUE_READING_AGGREGATE_MODES.includes(mode as ValueAggregateMode)
    )
      pushIssue(
        context,
        '$.coerceType',
        'unexpected_coerce_type',
        'coerceType reads the values sum, avg, distinct, min, max and pick read',
      );
  }
  if (value.caseInsensitive !== undefined) {
    if (typeof value.caseInsensitive !== 'boolean')
      pushIssue(
        context,
        '$.caseInsensitive',
        'invalid_case_insensitive',
        'caseInsensitive must be a boolean',
      );
    else if (mode !== 'distinct')
      pushIssue(
        context,
        '$.caseInsensitive',
        'unexpected_case_insensitive',
        'caseInsensitive folds the strings distinct returns',
      );
  }
  return validationResult(context.errors);
};

/** One value source — `{ value } | { path } | { bind }` — checked as a rule's comparison value is. */
export const validateValueSource = (source: unknown): ValidationResult => {
  const context = newContext();
  if (isPlainObject(source)) validateSource(source, '$', context, 1);
  return validationResult(context.errors);
};

/** One date expression (`{ ago }`, `{ ahead }`, `{ this/last/next }`, `{ start/end }`) as a value. */
export const validateDateExprValue = (expr: unknown): ValidationResult => {
  const context = newContext();
  validateDateExpr(expr as DateExpr, undefined, '$', context, 1);
  const clockProblem = clockFloorProblem(expr);
  if (clockProblem) pushIssue(context, '$', 'clock_unit_below_floor', clockProblem);
  return validationResult(context.errors);
};

/** An offset on a value-expression source: a number or a rolling `{ ago }` / `{ ahead }`. */
export const validateValueOffset = (offset: unknown, baseValue?: unknown): ValidationResult => {
  const context = newContext();
  validateOffsetSource(offset, 'value', '$', context, 1);
  const clockProblem = clockFloorProblem(baseValue, writtenOffset(offset));
  if (clockProblem) pushIssue(context, '$', 'clock_unit_below_floor', clockProblem);
  return validationResult(context.errors);
};
