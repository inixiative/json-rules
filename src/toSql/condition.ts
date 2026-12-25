import { noCompiledForm, unrecognizedCondition } from '../errors';
import { refuseRelationsValue } from '../fieldMap/shape';
import { ITEM, rejectScopedField } from '../scope';
import { conditionShape } from '../traverse';
import type { Condition } from '../types';
import { buildAggregateRule } from './aggregate';
import { buildArrayRule } from './array';
import { buildDateRule } from './date';
import { buildFieldRule } from './field';
import { buildAll, buildAny, buildIfThenElse } from './logical';
import { setConditionBuilder } from './recurse';
import { restoreState, snapshotState } from './state';
import type { BuilderState } from './types';
import { walkField } from './walk';

const compileLeaf = (
  shape: 'array' | 'aggregate' | 'date' | 'field',
  node: never,
  state: BuilderState,
): string => {
  const before = snapshotState(state);
  let sql: string;
  switch (shape) {
    case 'array':
      sql = buildArrayRule(node, state);
      break;
    case 'aggregate':
      sql = buildAggregateRule(node, state);
      break;
    case 'date':
      sql = buildDateRule(node, state);
      break;
    case 'field':
      sql = buildFieldRule(node, state);
      break;
  }
  if (sql === 'TRUE' || sql === 'FALSE') restoreState(state, before);
  return sql;
};

// why: a field of an item has no declared type, so only the item itself compiles.
const requireItemField = (condition: object): void => {
  if (!('field' in condition) || condition.field === ITEM) return;
  rejectScopedField(condition, 'toSql');
  throw noCompiledForm('toSql', `'${condition.field}', a field of a list item,`);
};

export const buildCondition = (condition: Condition, state: BuilderState): string => {
  if (typeof condition === 'boolean') {
    return condition ? 'TRUE' : 'FALSE';
  }
  const shape = conditionShape(condition);
  if (!shape) throw unrecognizedCondition(condition);
  if (state.item) requireItemField(condition);
  else rejectScopedField(condition, 'toSql');

  const field =
    'field' in condition && typeof condition.field === 'string' ? condition.field : undefined;
  const walk = field !== undefined ? walkField(field, state) : undefined;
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
    case 'aggregate':
    case 'date':
    case 'field':
      return compileLeaf(shape, node, state);
    default:
      throw unrecognizedCondition(condition);
  }
};

setConditionBuilder(buildCondition);
