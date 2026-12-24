import { windowUnsupported } from '../errors';
import { fieldShape, isJsonShape } from '../fieldMap/shape';
import { walkWith } from '../fieldMap/walk';
import { countsInAStep } from '../operatorCatalog';
import type { ArrayRule, WindowFields } from '../types';
import { hasWindow, orderByShapeIssues, windowRewrite } from '../window';
import { validateCondition } from './condition';
import { enterScope, pushIssue, targetSlug } from './context';
import type { ValidationContext } from './types';

export const arrayCountsInAStep = (
  rule: Record<string, unknown>,
  target: ValidationContext['target'],
): boolean => {
  const rewritten = target === 'toPrisma' ? windowRewrite(rule as unknown as ArrayRule) : null;
  return countsInAStep((rewritten ?? rule) as ArrayRule);
};

export const validateWindow = (
  rule: Record<string, unknown>,
  path: string,
  context: ValidationContext,
  depth: number,
): void => {
  // toPrisma compiles a filter-only window and the extremal (take:1, aligned) one, over rows: a
  // list column or a Json array has none.
  const { map } = context;
  const model = context.scopeModels[depth - 1];
  const shape =
    map && model && typeof rule.field === 'string'
      ? fieldShape(walkWith(rule.field, map, model))
      : undefined;
  const compiles =
    context.target === 'toPrisma' &&
    shape !== 'list' &&
    !isJsonShape(shape) &&
    windowRewrite(rule as unknown as ArrayRule) !== null;
  if (context.target !== 'check' && hasWindow(rule as WindowFields) && !compiles)
    pushIssue(
      context,
      path,
      `unsupported_${targetSlug(context.target)}_window`,
      windowUnsupported(context.target).message,
    );

  if (rule.filter !== undefined) {
    enterScope(
      context,
      depth,
      rule.field,
      'aggregate' in rule || arrayCountsInAStep(rule, context.target),
    );
    validateCondition(rule.filter, `${path}.filter`, context, depth + 1);
  }

  if (rule.orderBy !== undefined) {
    // An empty orderBy orders nothing: no window, as hasWindow reads it.
    context.errors.push(...orderByShapeIssues(rule.orderBy, `${path}.orderBy`));
  }

  for (const key of ['take', 'skip'] as const) {
    const v = rule[key];
    if (v !== undefined && (typeof v !== 'number' || !Number.isInteger(v) || v < 0))
      pushIssue(
        context,
        `${path}.${key}`,
        `invalid_window_${key}`,
        `${key} must be a non-negative integer`,
      );
  }
};
