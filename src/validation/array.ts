import { conditionRequired, countRequired, noCompiledForm, unknownOperator } from '../errors';
import { isJsonEntry, isRelationEntry, listItemEntry } from '../fieldMap/entry';
import { fieldEntry } from '../fieldMap/walk';
import { catalogEntry, getValueShape, isOperatorSupportedForTarget } from '../operatorCatalog';
import { ITEM } from '../scope';
import { validateCondition } from './condition';
import { enterScope, pushIssue, targetSlug } from './context';
import { validateGroupStep } from './groupStep';
import { rawWhereTerminalFor } from './rawWhere';
import { validateFieldRef } from './ref';
import type { ValidationContext } from './types';

import { arrayCountsInAStep, validateWindow } from './window';

export const validateArrayRule = (
  rule: Record<string, unknown>,
  path: string,
  context: ValidationContext,
  depth: number,
): void => {
  // A root array has no field; only check() reads one.
  const missingMessage =
    context.target === 'check' ? null : 'Array rule requires a string field for this target';
  validateFieldRef(rule, missingMessage, path, context, depth);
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

  const operator = rule.arrayOperator;
  // What the operator reads, as the catalog says: nothing, a predicate per element, or a count of
  // the elements that match.
  const shape = getValueShape(operator, 'array');
  const isPrisma = context.target === 'toPrisma';
  const isSql = context.target === 'toSql';
  const item = rule.field === ITEM ? context.itemScopes[depth - 1] : undefined;
  const held =
    item ??
    (typeof rule.field === 'string'
      ? fieldEntry(rule.field, context.map, context.scopeModels[depth - 1])
      : undefined);
  // SQL, and a rawWhere leaf, test the items of a list column or a Json array.
  const holdsItems =
    !held || (!isRelationEntry(held) && (held.isList === true || isJsonEntry(held)));
  const readsItems =
    shape !== 'none' && holdsItems && (isSql || rawWhereTerminalFor(rule, context, depth) !== null);
  const inStep = !readsItems && arrayCountsInAStep(rule, context.target);
  if (inStep) validateGroupStep(rule, 'Count operators', path, context, depth);
  // An array a column holds (a scalar list, a Json array) has no Prisma filter over its elements:
  // only its unfiltered emptiness compiles.
  if (
    isPrisma &&
    held &&
    !isRelationEntry(held) &&
    ((shape !== 'none' && !readsItems) || rule.filter !== undefined)
  )
    pushIssue(
      context,
      `${path}.arrayOperator`,
      'unsupported_prisma_array_operator',
      noCompiledForm('toPrisma', `'${operator}' over the array column '${rule.field}'`).message,
    );
  if (isSql && !holdsItems)
    pushIssue(
      context,
      `${path}.arrayOperator`,
      'unsupported_sql_array_operator',
      noCompiledForm('toSql', `'${operator}' over '${rule.field}'`, 'it is not a list column')
        .message,
    );

  if (!isOperatorSupportedForTarget(operator, 'array', context.target)) {
    pushIssue(
      context,
      `${path}.arrayOperator`,
      `unsupported_${targetSlug(context.target)}_array_operator`,
      `Array operator '${operator}' is not supported by ${context.target}()`,
    );
  }

  // Every rail requires a count and a condition (check, toPrisma's count step, and SQL).
  if (shape === 'count') {
    if (typeof rule.count !== 'number')
      pushIssue(context, `${path}.count`, 'missing_count', countRequired(operator).message);
    else if (!Number.isInteger(rule.count) || rule.count < 0)
      pushIssue(
        context,
        `${path}.count`,
        'invalid_count',
        'count must be a non-negative whole number',
      );
  }

  if (rule.condition === undefined) {
    if (shape !== 'none')
      pushIssue(
        context,
        `${path}.condition`,
        'missing_condition',
        conditionRequired(operator).message,
      );
  } else if (shape === 'none') {
    pushIssue(
      context,
      `${path}.condition`,
      'unexpected_condition',
      `Array operator '${operator}' does not accept condition`,
    );
  } else {
    enterScope(context, depth, rule.field, inStep, readsItems ? listItemEntry(held) : undefined);
    const { target } = context;
    if (readsItems) context.target = 'toSql';
    validateCondition(rule.condition, `${path}.condition`, context, depth + 1);
    context.target = target;
  }

  if (shape !== 'count' && rule.count !== undefined)
    pushIssue(
      context,
      `${path}.count`,
      'unexpected_count',
      `Array operator '${operator}' does not accept count`,
    );
};
