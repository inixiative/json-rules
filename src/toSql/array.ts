import {
  conditionRequired,
  countRequired,
  fieldlessArrayError,
  unknownOperator,
  windowUnsupported,
} from '../errors';
import type { DeclaredWalk } from '../fieldMap/walk';
import { arrayFitViolation } from '../lens/fieldFit';
import { ArrayOperator } from '../operator';
import { ITEM } from '../scope';
import type { ArrayRule } from '../types';
import { hasWindow } from '../window';
import { emptinessSql } from './emptiness';
import { resolveField, resolveFieldSql } from './join';
import { nextParam } from './params';
import { buildCondition } from './recurse';
import type { BuilderState } from './types';
import { walkField } from './walk';

export const buildArrayRule = (rule: ArrayRule, state: BuilderState): string => {
  if (hasWindow(rule)) throw windowUnsupported('toSql');
  if (!rule.field) {
    throw fieldlessArrayError('toSql');
  }
  const walk = walkField(rule.field, state);
  const entry = walk?.kind === 'direct' ? walk.entry : undefined;
  if (entry?.kind === 'object')
    throw new Error(
      `Field '${rule.field}' is a relation — relation arrays are not supported in SQL; use toPrisma().`,
    );

  switch (rule.arrayOperator) {
    case ArrayOperator.empty:
    case ArrayOperator.notEmpty: {
      // A list column, or else a Json array — an array rule names one. A Json value that isn't an
      // array reads as empty, as an aggregate reads it (check() refuses it as malformed data).
      const field = resolveField(rule.field, state);
      const empty = rule.arrayOperator === ArrayOperator.empty;
      if (field.shape === 'list') {
        return emptinessSql(rule.field, field, { empty, emptyString: false }, state);
      }
      const j = resolveFieldSql(rule.field, state, { jsonb: true });
      return `(CASE WHEN jsonb_typeof(${j}) = 'array' THEN jsonb_array_length(${j}) ${empty ? '=' : '>'} 0 ELSE ${empty ? 'TRUE' : 'FALSE'} END)`;
    }

    case ArrayOperator.all:
    case ArrayOperator.any:
    case ArrayOperator.none:
    case ArrayOperator.atLeast:
    case ArrayOperator.atMost:
    case ArrayOperator.exactly:
      return itemsSql(rule, rule.field, state);

    default:
      throw unknownOperator((rule as ArrayRule).arrayOperator, 'array');
  }
};

const COUNT_SYMBOLS: Partial<Record<ArrayOperator, string>> = {
  [ArrayOperator.atLeast]: '>=',
  [ArrayOperator.atMost]: '<=',
  [ArrayOperator.exactly]: '=',
};

/** A condition on the items themselves (`$`), over the rows a list column or a Json array unnests to.
 *  A Json value that isn't an array has none, as with emptiness. */
const itemsSql = (rule: ArrayRule, field: string, state: BuilderState): string => {
  const { arrayOperator, condition, count } = rule;
  if (condition === undefined) throw conditionRequired(arrayOperator);
  const walk = walkField(field, state);
  const entry = walk?.kind === 'direct' ? walk.entry : undefined;
  const misfit = entry && arrayFitViolation(field, arrayOperator, entry);
  if (misfit) throw new Error(`toSql: ${misfit.message}`);
  const isNative = entry?.isList === true;
  const list = resolveFieldSql(field, state, { jsonb: !isNative });
  const outer = state.item;
  const depth = (outer?.depth ?? 0) + 1;
  const rows = isNative
    ? `unnest(${list})`
    : `jsonb_array_elements(CASE WHEN jsonb_typeof(${list}) = 'array' THEN ${list} END)`;
  const items = `${rows} AS item${depth}(value)`;
  const itemWalk: DeclaredWalk = {
    kind: 'direct',
    hops: [],
    entry: isNative
      ? { ...entry, isList: false, isRequired: false }
      : { kind: 'scalar', type: 'Json', isList: false },
    model: '',
    column: ITEM,
  };
  state.item = { sql: `item${depth}.value`, depth, walk: itemWalk };
  const matches = buildCondition(condition, state);
  state.item = outer;

  const some = (where: string): string => `EXISTS (SELECT 1 FROM ${items} WHERE ${where})`;
  if (arrayOperator === ArrayOperator.any) return some(matches);
  if (arrayOperator === ArrayOperator.none) return `NOT ${some(matches)}`;
  // An item the condition reads as NULL doesn't match.
  if (arrayOperator === ArrayOperator.all) return `NOT ${some(`(${matches}) IS NOT TRUE`)}`;
  if (count === undefined) throw countRequired(arrayOperator);
  return `(SELECT COUNT(*) FROM ${items} WHERE ${matches}) ${COUNT_SYMBOLS[arrayOperator]} ${nextParam(state, count)}`;
};
