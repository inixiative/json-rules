import { ambiguousCondition, invalidCondition } from '../errors';
import { type ConditionShape, conditionShape, getConditionShapeKeys } from '../traverse';
import { validateAggregateRule } from './aggregate';
import { validateArrayRule } from './array';
import { pushIssue, refuseUnknownKeys } from './context';
import { validateDateRule } from './date';
import { validateFieldRule } from './field';
import { isPlainObject } from './plainObject';
import type { ValidationContext } from './types';

const CONDITION_LABELS: Record<ConditionShape, string> = {
  all: 'an all group',
  any: 'an any group',
  if: 'an if rule',
  field: 'a field rule',
  aggregate: 'an aggregate rule',
  array: 'an array rule',
  date: 'a date rule',
};

const FUZZY_KEYS = ['maxDistance', 'maxRatio'];

export const validateCondition = (
  condition: unknown,
  path: string,
  context: ValidationContext,
  depth: number,
): void => {
  if (typeof condition === 'boolean') return;

  if (!isPlainObject(condition)) {
    pushIssue(context, path, 'invalid_condition', invalidCondition().message);
    return;
  }

  const shape = conditionShape(condition);
  if (!shape) {
    pushIssue(context, path, 'ambiguous_condition', ambiguousCondition().message);
    return;
  }
  const { required, optional } = getConditionShapeKeys(shape);
  refuseUnknownKeys(condition, [...required, ...optional], CONDITION_LABELS[shape], path, context);

  // `check()` returns `error` where the rule fails, so `true` there would pass it.
  if (condition.error !== undefined && typeof condition.error !== 'string')
    pushIssue(context, `${path}.error`, 'invalid_error', 'error must be a string');

  switch (shape) {
    case 'all':
    case 'any':
      validateLogicalArray(condition[shape], `${path}.${shape}`, context, depth);
      break;
    case 'if':
      validateCondition(condition.if, `${path}.if`, context, depth);
      validateCondition(condition.then, `${path}.then`, context, depth);
      if (condition.else !== undefined)
        validateCondition(condition.else, `${path}.else`, context, depth);
      break;
    case 'field':
      refuseUnknownKeys(condition.fuzzy, FUZZY_KEYS, 'fuzzy', `${path}.fuzzy`, context);
      validateFieldRule(condition, path, context, depth);
      break;
    case 'aggregate':
      refuseUnknownKeys(condition.fuzzy, FUZZY_KEYS, 'fuzzy', `${path}.fuzzy`, context);
      validateAggregateRule(condition, path, context, depth);
      break;
    case 'array':
      validateArrayRule(condition, path, context, depth);
      break;
    case 'date':
      validateDateRule(condition, path, context, depth);
      break;
  }
};

const validateLogicalArray = (
  value: unknown,
  path: string,
  context: ValidationContext,
  depth: number,
): void => {
  if (!Array.isArray(value)) {
    pushIssue(
      context,
      path,
      'logical_array_required',
      'Logical operator requires an array of conditions',
    );
    return;
  }

  value.forEach((item, index) => {
    validateCondition(item, `${path}[${index}]`, context, depth);
  });
};
