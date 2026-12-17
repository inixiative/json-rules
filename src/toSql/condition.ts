import { unrecognizedCondition } from '../errors';
import { refuseRelationsValue } from '../fieldMap/shape';
import { walkWith } from '../fieldMap/walk';
import { rejectScopedField } from '../scope';
import { conditionShape } from '../traverse';
import type { Condition } from '../types';
import { buildAggregateRule } from './aggregate';
import { buildArrayRule } from './array';
import { buildDateRule } from './date';
import { buildFieldRule } from './field';
import { buildAll, buildAny, buildIfThenElse } from './logical';
import { setConditionBuilder } from './recurse';
import type { BuilderState } from './types';

export const buildCondition = (condition: Condition, state: BuilderState): string => {
  if (typeof condition === 'boolean') {
    return condition ? 'TRUE' : 'FALSE';
  }
  const shape = conditionShape(condition);
  if (!shape) throw unrecognizedCondition(condition);
  rejectScopedField(condition, 'toSql');

  const field =
    'field' in condition && typeof condition.field === 'string' ? condition.field : undefined;
  const walk =
    field !== undefined && state.map && state.currentModel
      ? walkWith(field, state.map, state.currentModel)
      : undefined;
  if (walk?.kind === 'bridge') return 'TRUE';

  if ((shape === 'field' || shape === 'date') && field !== undefined)
    refuseRelationsValue(field, walk);

  const node = condition as never;
  switch (shape) {
    case 'all':
      return buildAll(node, state);
    case 'any':
      return buildAny(node, state);
    case 'if':
      return buildIfThenElse(node, state);
    case 'array':
      return buildArrayRule(node, state, walk);
    case 'aggregate':
      return buildAggregateRule(node, state, walk);
    case 'date':
      return buildDateRule(node, state, walk);
    case 'field':
      return buildFieldRule(node, state, undefined, false, walk);
    default:
      throw unrecognizedCondition(condition);
  }
};

setConditionBuilder(buildCondition);
