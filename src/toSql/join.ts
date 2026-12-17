import { modelOf } from '@inixiative/field-map';
import { pastScalarError, toManyHopError } from '../errors';
import { type FieldShape, fieldShape } from '../fieldMap/shape';
import type { FieldMapEntry, LensFieldMap } from '../fieldMap/types';
import { type MapHop, type MapWalkResult, toManyHop, walkFieldPath } from '../fieldMap/walk';
import { relationKeys } from '../toPrisma/relationUtils';
import { escapeIdentifier } from './escape';
import { quoteField } from './quoting';
import type { BuilderState } from './types';

/** A field's SQL and what it reads (a JSON path reads text unless `jsonb`). */
export type FieldSql = { sql: string; shape: FieldShape };

/**
 * A dot-notation field as SQL. With a map, the path is walked once (walkFieldPath): each relation
 * hop becomes a LEFT JOIN (reused across the query), and the terminal column is qualified by the
 * last hop's alias, with a Json column's tail as a JSON path. Without a map, or for a path the
 * map doesn't declare, the path reads as written. Mutates state.joins / joinCounter / joinRegistry.
 */
export const resolveField = (
  field: string,
  state: BuilderState,
  { jsonb = false, walk }: { jsonb?: boolean; walk?: MapWalkResult } = {},
): FieldSql => {
  // As written, a dotted path is a JSON path.
  const asWritten = (): FieldSql => ({
    sql: quoteField(field, undefined, jsonb),
    shape: field.includes('.') ? 'json-path' : 'unknown',
  });
  if (!state.map || !state.currentModel || !state.currentAlias) return asWritten();
  const resolvedWalk = walk ?? walkFieldPath(field, state.map, state.currentModel);
  if (resolvedWalk.kind === 'past-scalar') throw pastScalarError(field, resolvedWalk.column);
  if (resolvedWalk.kind === 'bridge')
    throw new Error(`'${field}' crosses a bridge to another source; toSql() has no column for it`);
  if (
    resolvedWalk.kind === 'fallback' ||
    (resolvedWalk.entry.kind === 'object' && resolvedWalk.entry.isList)
  )
    return asWritten();
  const toMany = toManyHop(resolvedWalk.hops);
  if (toMany) throw toManyHopError(field, toMany);
  let alias = state.currentAlias;
  for (const hop of resolvedWalk.hops) {
    const joined = joinAlias(state, alias, hop);
    if (!joined) return asWritten();
    alias = joined;
  }
  const shape = fieldShape(resolvedWalk);
  // A to-one relation as a field reads the joined row's key: NULL when there is no row.
  if (resolvedWalk.kind === 'direct' && resolvedWalk.entry.kind === 'object') {
    const hop = {
      field: resolvedWalk.column,
      prefix: field,
      entry: resolvedWalk.entry,
      from: resolvedWalk.model,
    };
    const keys = relationKeys(state.map, resolvedWalk.model, resolvedWalk.entry);
    const joined = joinAlias(state, alias, hop);
    if (!keys || !joined) return asWritten();
    return { sql: `${escapeIdentifier(joined)}.${escapeIdentifier(keys[0].there)}`, shape };
  }
  const column =
    resolvedWalk.kind === 'json-path'
      ? [resolvedWalk.column, ...resolvedWalk.jsonPath]
      : [resolvedWalk.column];
  const sql = quoteField(column.join('.'), alias, jsonb);
  // A JSON null in a Json column is null, as check() reads it.
  return { sql: shape === 'json' && !jsonb ? `NULLIF(${sql}, 'null'::jsonb)` : sql, shape };
};

export const resolveFieldSql = (
  field: string,
  state: BuilderState,
  options?: { jsonb?: boolean; walk?: MapWalkResult },
): string => resolveField(field, state, options).sql;

/** The alias a relation hop joins as — reused when the query already joined it. */
const joinAlias = (state: BuilderState, fromAlias: string, hop: MapHop): string | null => {
  const key = `${fromAlias}.${hop.field}`;
  const existing = state.joinRegistry?.get(key);
  if (existing) return existing;
  if (!state.joinCounter || !state.map) return null;
  const alias = `t${state.joinCounter.n + 1}`;
  const clause = buildJoinClause(state.map, hop.from, fromAlias, hop.entry, alias);
  if (!clause) return null;
  state.joinCounter.n += 1;
  state.joins?.push(clause);
  state.joinRegistry?.set(key, alias);
  return alias;
};

/**
 * Build a LEFT JOIN clause string for a relation field traversal.
 * Returns null when the FK cannot be determined.
 */
const buildJoinClause = (
  map: LensFieldMap,
  currentModel: string,
  currentAlias: string,
  fieldEntry: FieldMapEntry,
  targetAlias: string,
): string | null => {
  const targetModel = fieldEntry.type;
  const targetDbName = modelOf(map, targetModel)?.dbName ?? targetModel;

  const keys = relationKeys(map, currentModel, fieldEntry);
  if (!keys) return null;
  const onCondition = keys
    .map(
      ({ here, there }) =>
        `${escapeIdentifier(targetAlias)}.${escapeIdentifier(there)} = ` +
        `${escapeIdentifier(currentAlias)}.${escapeIdentifier(here)}`,
    )
    .join(' AND ');

  return `LEFT JOIN ${escapeIdentifier(targetDbName as string)} AS ${escapeIdentifier(targetAlias)} ON ${onCondition}`;
};
