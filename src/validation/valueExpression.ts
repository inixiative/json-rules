import { clockFloorProblem, writtenOffset } from '../clock';
import { unknownValueAggregateMode } from '../errors';
import {
  isNumericAggregateMode,
  isValueAggregateMode,
  VALUE_READING_AGGREGATE_MODES,
} from '../operatorCatalog';
import type { DateExpr, ValueAggregateMode } from '../types';
import { validateAggregateReads } from './aggregateReads';
import { validateCoerceTypeName } from './coerceType';
import { newContext, pushIssue } from './context';
import { validateDateExpr } from './dateExpr';
import { validateNumericAggregateKind } from './numericAggregateKind';
import { validateOffsetSource } from './offset';
import { validationResult } from './result';
import type { ValidationResult } from './types';
import { validateSource } from './valueSource';

/** A value expression's aggregate checked without data: what the aggregate rule over the same
 *  rows reads (its list field, window, `aggregate.field` and condition), with a value mode
 *  (VALUE_AGGREGATE_MODES) in place of the comparison. */
export const validateAggregateValue = (node: Record<string, unknown>): ValidationResult => {
  const context = newContext();
  const agg = validateAggregateReads(node, '$', context, 1);
  const mode = agg?.mode;
  if (agg && !isValueAggregateMode(mode))
    pushIssue(
      context,
      '$.aggregate.mode',
      'invalid_aggregate_mode',
      unknownValueAggregateMode(mode).message,
    );
  // sum / avg parse each item as their aggregate rule does.
  if (isNumericAggregateMode(mode)) validateNumericAggregateKind(node, mode, '$', context, 1);
  else if (
    node.coerceType !== undefined &&
    validateCoerceTypeName(node, '$', context) &&
    !VALUE_READING_AGGREGATE_MODES.includes(mode as ValueAggregateMode)
  )
    pushIssue(
      context,
      '$.coerceType',
      'unexpected_coerce_type',
      'coerceType reads the values sum, avg, distinct, min, max and pick read',
    );
  if (node.caseInsensitive !== undefined && typeof node.caseInsensitive !== 'boolean')
    pushIssue(
      context,
      '$.caseInsensitive',
      'invalid_case_insensitive',
      'caseInsensitive must be a boolean',
    );
  else if (node.caseInsensitive !== undefined && mode !== 'distinct')
    pushIssue(
      context,
      '$.caseInsensitive',
      'unexpected_case_insensitive',
      'caseInsensitive folds the strings distinct returns',
    );
  return validationResult(context.errors);
};

/** One value source — `{ value } | { path } | { bind }` — checked as a rule's comparison value is. */
export const validateValueSource = (source: Record<string, unknown>): ValidationResult => {
  const context = newContext();
  validateSource(source, '$', context, 1);
  return validationResult(context.errors);
};

/** One date expression (`{ ago }`, `{ ahead }`, `{ this/last/next }`, `{ start/end }`) as a value. */
export const validateDateExprValue = (expr: unknown): ValidationResult => {
  const context = newContext();
  validateDateExpr(expr as DateExpr, undefined, '$', context, 1, null);
  const clockProblem = clockFloorProblem(expr);
  if (clockProblem) pushIssue(context, '$', 'clock_unit_below_floor', clockProblem);
  return validationResult(context.errors);
};

/** An offset on a value-expression source: a number or a rolling `{ ago }` / `{ ahead }`. */
export const validateValueOffset = (offset: unknown, baseValue: unknown): ValidationResult => {
  const context = newContext();
  validateOffsetSource(offset, 'value', '$', context, 1, null);
  const clockProblem = clockFloorProblem(baseValue, writtenOffset(offset));
  if (clockProblem) pushIssue(context, '$', 'clock_unit_below_floor', clockProblem);
  return validationResult(context.errors);
};
