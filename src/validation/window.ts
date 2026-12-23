import { windowUnsupported } from '../errors';
import { countsInAStep } from '../operatorCatalog';
import { conditionShape } from '../traverse';
import type { ArrayRule, WindowFields } from '../types';
import { hasWindow, orderByShapeIssues, windowRewrite } from '../window';
import { validateCondition } from './condition';
import { enterScope, pushIssue, targetSlug } from './context';
import type { ValidationContext } from './types';

export const arrayCountsInAStep = (
  rule: Record<string, unknown>,
  target: ValidationContext['target'],
): boolean => {
  if (target === 'toPrisma' && hasWindow(rule as WindowFields)) {
    const rewritten = windowRewrite(rule as unknown as ArrayRule);
    if (conditionShape(rewritten) === 'array') {
      return countsInAStep(rewritten as ArrayRule);
    }
    if (rewritten !== null) return false;
  }
  return countsInAStep(rule);
};

export const validateWindow = (
  rule: Record<string, unknown>,
  path: string,
  context: ValidationContext,
  depth: number,
): void => {
  const windowed = hasWindow(rule as WindowFields);

  if (windowed && context.target !== 'check') {
    // toPrisma compiles a filter-only window and the extremal (take:1, aligned) one.
    const eligible =
      context.target === 'toPrisma' && windowRewrite(rule as unknown as ArrayRule) !== null;
    if (!eligible) {
      pushIssue(
        context,
        path,
        `unsupported_${targetSlug(context.target)}_window`,
        windowUnsupported(context.target).message,
      );
    }
  }

  if ('filter' in rule && rule.filter !== undefined) {
    enterScope(
      context,
      depth,
      rule.field,
      'aggregate' in rule || arrayCountsInAStep(rule, context.target),
    );
    validateCondition(rule.filter, `${path}.filter`, context, depth + 1);
  }

  if ('orderBy' in rule && rule.orderBy !== undefined) {
    // An empty orderBy orders nothing: no window, as hasWindow reads it.
    context.errors.push(...orderByShapeIssues(rule.orderBy, `${path}.orderBy`));
  }

  for (const key of ['take', 'skip'] as const) {
    if (key in rule && rule[key] !== undefined) {
      const v = rule[key];
      if (typeof v !== 'number' || !Number.isInteger(v) || v < 0) {
        pushIssue(
          context,
          `${path}.${key}`,
          `invalid_window_${key}`,
          `${key} must be a non-negative integer`,
        );
      }
    }
  }
};
