import { aggregateModeNotCompiled, unknownAggregateMode } from '../errors';
import {
  AGGREGATE_MODES,
  isCompiledAggregateMode,
  isNumericAggregateMode,
} from '../operatorCatalog';
import type { AggregateMode } from '../types';
import { validateAggregateComparison } from './aggregateComparison';
import { validateAggregateReads } from './aggregateReads';
import { validateCoerceTypeName } from './coerceType';
import { pushIssue, targetSlug } from './context';
import { validateNumericAggregateKind } from './numericAggregateKind';
import type { ValidationContext } from './types';

// An aggregate rule reads a list, computes one value from it, and compares that value.
export const validateAggregateRule = (
  rule: Record<string, unknown>,
  path: string,
  context: ValidationContext,
  depth: number,
): void => {
  const aggregate = validateAggregateReads(rule, path, context, depth);
  if (!aggregate) return;
  const { mode } = aggregate;
  validateMode(mode, `${path}.aggregate.mode`, context);

  // A pick takes values of any kind; a sum or an average takes numbers.
  if (mode === 'pick') validateCoerceTypeName(rule, path, context);
  if (isNumericAggregateMode(mode)) validateNumericAggregateKind(rule, mode, path, context, depth);

  validateAggregateComparison(rule, mode as AggregateMode, path, context, depth);
};

const validateMode = (mode: unknown, path: string, context: ValidationContext): void => {
  if (!AGGREGATE_MODES.includes(mode as AggregateMode)) {
    pushIssue(context, path, 'invalid_aggregate_mode', unknownAggregateMode(mode).message);
    return;
  }
  if (context.target === 'check' || isCompiledAggregateMode(mode)) return;
  pushIssue(
    context,
    path,
    `unsupported_${targetSlug(context.target)}_aggregate_mode`,
    aggregateModeNotCompiled(mode, context.target).message,
  );
};
