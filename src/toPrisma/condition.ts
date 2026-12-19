import { unrecognizedCondition } from '../errors';
import { refuseRelationsValue } from '../fieldMap/shape';
import { rejectScopedField } from '../scope';
import { conditionShape } from '../traverse';
import type { Condition } from '../types';
import { buildAggregateRule } from './aggregate';
import { buildArrayRule } from './array';
import { buildDateRule } from './date';
import { buildFieldRule } from './field';
import { buildAll, buildAny, buildIfThenElse, matchNothing } from './logical';
import { setConditionBuilder } from './recurse';
import type { PrismaBuildState, PrismaWhere, ToPrismaOptions } from './types';
import { walkField } from './walk';

export const buildCondition = (
  condition: Condition,
  options?: ToPrismaOptions,
  state?: PrismaBuildState,
): PrismaWhere => {
  // Prisma's empty OR matches nothing — `false` compiles, same as toSql's FALSE. `{}` is
  // match-all only at the top level and under AND; the logical builders fold both
  // constants so neither ever lands under OR or NOT (see logical.ts).
  if (typeof condition === 'boolean') {
    return condition ? {} : matchNothing();
  }
  const shape = conditionShape(condition);
  if (!shape) throw unrecognizedCondition(condition);
  rejectScopedField(condition, 'toPrisma');
  const node = condition as never;
  switch (shape) {
    case 'all':
      return buildAll(node, options, state);
    case 'any':
      return buildAny(node, options, state);
    case 'if':
      return buildIfThenElse(node, options, state);
    case 'array':
      return buildArrayRule(node, options, state);
    case 'aggregate':
      return buildAggregateRule(node, options, state);
    case 'date': {
      const field = (condition as { field: string }).field;
      refuseRelationsValue(field, walkField(field, options));
      return buildDateRule(node, options);
    }
    case 'field': {
      const field = (condition as { field: string }).field;
      refuseRelationsValue(field, walkField(field, options));
      return buildFieldRule(node, options);
    }
    default:
      throw unrecognizedCondition(condition);
  }
};

setConditionBuilder(buildCondition);
