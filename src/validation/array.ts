import { conditionRequired, countRequired, noCompiledForm, unknownOperator } from '../errors';
import { isRelationEntry } from '../fieldMap/entry';
import { fieldEntry } from '../fieldMap/walk';
import type { ArrayOperator } from '../operator';
import { catalogEntry, getValueShape, isOperatorSupportedForTarget } from '../operatorCatalog';
import { validateCondition } from './condition';
import { enterScope, pushIssue, targetSlug } from './context';
import { validateGroupStep } from './groupStep';
import type { ValidationContext } from './types';
import { validateField } from './valueSource';
import { arrayCountsInAStep, validateWindow } from './window';

export const validateArrayRule = (
  rule: Record<string, unknown>,
  path: string,
  context: ValidationContext,
  depth: number,
): void => {
  if (typeof rule.field !== 'string') {
    if (context.target !== 'check') {
      pushIssue(
        context,
        `${path}.field`,
        'field_required',
        'Array rule requires a string field for this target',
      );
    }
  }
  validateField(rule, path, context, depth);

  validateWindow(rule, path, context, depth);

  if (typeof rule.arrayOperator !== 'string' || !catalogEntry(rule.arrayOperator, 'array')) {
    pushIssue(
      context,
      `${path}.arrayOperator`,
      'invalid_array_operator',
      unknownOperator(rule.arrayOperator, 'array').message,
    );
    return;
  }

  const operator = rule.arrayOperator as ArrayOperator;
  const inStep = arrayCountsInAStep(rule, context.target);
  if (inStep) validateGroupStep(rule, path, context, depth, 'Count operators');
  // An array a column holds (a scalar list, a Json array) has no Prisma filter over its elements:
  // only its unfiltered emptiness compiles.
  const held =
    context.target === 'toPrisma' && context.map && typeof rule.field === 'string'
      ? fieldEntry(rule.field, context.map, context.scopeModels[depth - 1])
      : undefined;
  if (
    held &&
    !isRelationEntry(held) &&
    ((operator !== 'empty' && operator !== 'notEmpty') || rule.filter !== undefined)
  )
    pushIssue(
      context,
      `${path}.arrayOperator`,
      'unsupported_prisma_array_operator',
      noCompiledForm('toPrisma', `'${operator}' over the array column '${rule.field}'`).message,
    );

  if (!isOperatorSupportedForTarget(operator, 'array', context.target)) {
    pushIssue(
      context,
      `${path}.arrayOperator`,
      `unsupported_${targetSlug(context.target)}_array_operator`,
      `Array operator '${operator}' is not supported by ${context.target}()`,
    );
  }

  // What the operator reads, as the catalog says: nothing, a predicate per element, or a count of
  // the elements that match.
  const shape = getValueShape(operator as ArrayOperator, 'array');
  const hasCondition = rule.condition !== undefined;
  const refuseCount = (): void => {
    if (rule.count !== undefined)
      pushIssue(
        context,
        `${path}.count`,
        'unexpected_count',
        `Array operator '${operator}' does not accept count`,
      );
  };
  if (shape === 'none') {
    if (hasCondition)
      pushIssue(
        context,
        `${path}.condition`,
        'unexpected_condition',
        `Array operator '${operator}' does not accept condition`,
      );
    refuseCount();
  } else if (shape === 'predicate') {
    if (hasCondition) {
      enterScope(context, depth, rule.field);
      validateCondition(rule.condition, `${path}.condition`, context, depth + 1);
    } else
      pushIssue(
        context,
        `${path}.condition`,
        'missing_condition',
        conditionRequired(operator).message,
      );
    refuseCount();
  } else if (shape === 'count') {
    // Every rail requires both (check, and toPrisma's count step; toSql refuses the operator).
    if (typeof rule.count !== 'number')
      pushIssue(context, `${path}.count`, 'missing_count', countRequired(operator).message);
    else if (
      rule.count !== undefined &&
      !(typeof rule.count === 'number' && Number.isInteger(rule.count) && rule.count >= 0)
    )
      pushIssue(
        context,
        `${path}.count`,
        'invalid_count',
        'count must be a non-negative whole number',
      );
    if (hasCondition) {
      enterScope(context, depth, rule.field, inStep);
      validateCondition(rule.condition, `${path}.condition`, context, depth + 1);
    } else
      pushIssue(
        context,
        `${path}.condition`,
        'missing_condition',
        conditionRequired(operator).message,
      );
  }
};
