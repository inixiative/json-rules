import { aggregateModeNotCompiled, unknownAggregateMode, windowUnsupported } from '../errors';
import { ruleShapeOfWalk } from '../fieldMap/shape';
import { type MapWalkResult, walkWith } from '../fieldMap/walk';
import { AGGREGATE_MODES, isCompiledAggregateMode } from '../operatorCatalog';
import type { AggregateRule, Rule } from '../types';
import { hasWindow, isNullOverNoValues } from '../window';
import { buildFieldRule } from './field';
import { resolveFieldSql } from './join';
import { jsonKey } from './quoting';
import type { BuilderState } from './types';

export const buildAggregateRule = (
  rule: AggregateRule,
  state: BuilderState,
  walk?: MapWalkResult,
): string => {
  const { mode } = rule.aggregate;
  if (!AGGREGATE_MODES.includes(mode)) throw unknownAggregateMode(mode);
  // validateRule refuses it first (`unsupported_sql_aggregate_mode`).
  if (!isCompiledAggregateMode(mode)) throw aggregateModeNotCompiled(mode, 'toSql');
  if (hasWindow(rule)) throw windowUnsupported('toSql');
  if (rule.condition !== undefined) {
    throw new Error(
      `Aggregate condition filtering is not yet supported by toSql(). ` +
        `Use check() for in-memory evaluation or toPrisma() for database queries.`,
    );
  }

  const subquery = buildAggregateSubquery(rule, state, walk);
  // An aggregate compares like a field whose value the subquery computes; an average can be NULL.
  // Its coerceType parsed the items, which `::numeric` already does; the number compares as is.
  const { coerceType: _parsed, ...comparison } = rule;
  return buildFieldRule(comparison as unknown as Rule, state, subquery, isNullOverNoValues(rule));
};

const buildAggregateSubquery = (
  rule: AggregateRule,
  state: BuilderState,
  walk?: MapWalkResult,
): string => {
  const { mode, field: itemField } = rule.aggregate;
  const fn = mode === 'sum' ? 'SUM' : 'AVG';
  // The sum of nothing is 0, as check() reads it; the average of nothing stays NULL (FEAT-007).
  const total = (expr: string) =>
    mode === 'sum' ? `COALESCE(${fn}(${expr}), 0)` : `${fn}(${expr})`;

  const resolvedWalk = walk ?? walkWith(rule.field, state.map, state.currentModel);
  const shape = ruleShapeOfWalk(resolvedWalk, undefined);
  const entry = resolvedWalk?.kind === 'direct' ? resolvedWalk.entry : undefined;

  if (shape === 'relation' || entry?.kind === 'object') {
    throw new Error(
      `Field '${rule.field}' is a relation — toSql() cannot aggregate relation lists. Use toPrisma() instead.`,
    );
  }

  if (itemField?.includes('.')) {
    throw new Error(
      `aggregate.field '${itemField}' contains a nested path — toSql() only supports flat field names. Use check() for nested paths.`,
    );
  }

  const isNative = shape === 'list';
  // Aggregate functions read the array as JSONB (a native array as itself), never as text. A
  // Json value that is not an array — JSON null among them — has no elements, as check() reads
  // a null array.
  const read = resolveFieldSql(rule.field, state, { jsonb: !isNative, walk: resolvedWalk });
  const field = isNative ? read : `(CASE WHEN jsonb_typeof(${read}) = 'array' THEN ${read} END)`;

  if (isNative) {
    if (itemField) {
      throw new Error(
        `aggregate.field is not supported for native array types. Use a JSONB column for object arrays.`,
      );
    }
    // A coerceType parses each item, as the Json paths' ::numeric does: a String list adds.
    const agg = total(rule.coerceType ? 'elem::numeric' : 'elem');
    return `(SELECT ${agg} FROM unnest(${field}) AS elem)`;
  }

  if (itemField) {
    // JSONB object array
    const extract = `(elem->>${jsonKey(itemField)})::numeric`;
    const agg = total(extract);
    return `(SELECT ${agg} FROM jsonb_array_elements(${field}) AS elem)`;
  }

  // JSONB primitive array
  const extract = `elem::numeric`;
  const agg = total(extract);
  return `(SELECT ${agg} FROM jsonb_array_elements_text(${field}) AS elem)`;
};
