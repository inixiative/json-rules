import { modelOf } from '@inixiative/field-map';
import { pastScalarError, toManyHopError } from '../errors';
import { type FieldShape, fieldShape } from '../fieldMap/shape';
import type { FieldMapEntry, LensFieldMap } from '../fieldMap/types';
import { columnSegments, forwardFkColumns, type MapHop, toManyHop } from '../fieldMap/walk';
import { fieldSegments, ITEM } from '../scope';
import { relationKeys } from '../toPrisma/relationUtils';
import { escapeIdentifier } from './escape';
import { quoteField } from './quoting';
import type { BuilderState } from './types';
import { walkFieldUnwrappingForwardFk } from './walk';

/** A field's SQL and what it reads (a JSON path reads text unless `jsonb`), with the column and the
 *  path into it that `sql` was built from. */
export type FieldSql = {
  sql: string;
  shape: FieldShape;
  column?: string;
  jsonPath?: readonly string[];
};

/** Whether a to-one hop is a required forward FK whose owning FK columns are declared non-null
 *  scalars/enums — under enforced DB FK integrity, the target row is guaranteed to exist so
 *  `INNER JOIN` preserves exact outer-row cardinality. */
const isRequiredForwardHop = (
  map: LensFieldMap,
  fromModel: string,
  entry: FieldMapEntry,
): boolean =>
  entry.isRequired === true &&
  forwardFkColumns(map, fromModel, entry)?.every((fk) => fk.isRequired === true) === true;

/**
 * A dot-notation field as SQL. With a map, the path is walked once (walkFieldUnwrappingForwardFk): each relation
 * hop becomes an `INNER JOIN` when the entire hop chain is a required forward FK or a `LEFT JOIN`
 * otherwise (reused across the query), and the terminal column is qualified by the last hop's
 * alias, with a Json column's tail as a JSON path. Without a map, or for a path the map doesn't
 * declare, the path reads as written. Mutates state.joins / joinCounter / joinRegistry.
 */
export const resolveField = (
  field: string,
  state: BuilderState,
  { jsonb = false }: { jsonb?: boolean } = {},
): FieldSql => {
  // As written, a dotted path is a JSON path.
  const asWritten = (): FieldSql => {
    const segments = fieldSegments(field);
    return {
      sql: quoteField(segments, undefined, jsonb),
      shape: segments.length > 1 ? 'json-path' : 'unknown',
      ...columnAndPath(segments),
    };
  };
  if (field === ITEM && state.item) return valueSql('item.value', fieldShape(state.item), jsonb);
  if (!state.map || !state.currentModel || !state.currentAlias) return asWritten();
  const { walk } = walkFieldUnwrappingForwardFk(field, state);
  if (!walk) return asWritten();
  if (walk.kind === 'past-scalar') throw pastScalarError(field, walk.column);
  if (walk.kind === 'bridge')
    throw new Error(`'${field}' crosses a bridge to another source; toSql() has no column for it`);
  if (walk.kind === 'fallback' || (walk.entry.kind === 'object' && walk.entry.isList))
    return asWritten();
  const toMany = toManyHop(walk.hops);
  if (toMany) throw toManyHopError(field, toMany);
  let alias = state.currentAlias;
  let allRequired = true;
  for (const hop of walk.hops) {
    allRequired = allRequired && isRequiredForwardHop(state.map, hop.from, hop.entry);
    const joined = joinAlias(state, alias, hop, allRequired);
    if (!joined) return asWritten();
    alias = joined;
  }
  const shape = fieldShape(walk);
  // A to-one relation as a field reads the joined row's key: NULL when there is no row.
  if (walk.kind === 'direct' && walk.entry.kind === 'object') {
    const hop = {
      field: walk.column,
      prefix: field,
      entry: walk.entry,
      from: walk.model,
    };
    const keys = relationKeys(state.map, walk.model, walk.entry);
    const inner = allRequired && isRequiredForwardHop(state.map, walk.model, walk.entry);
    const joined = joinAlias(state, alias, hop, inner);
    if (!keys || !joined) return asWritten();
    return { sql: `${escapeIdentifier(joined)}.${escapeIdentifier(keys[0].there)}`, shape };
  }
  const segments = columnSegments(walk);
  return {
    ...valueSql(quoteField(segments, alias, jsonb), shape, jsonb),
    ...columnAndPath(segments, alias),
  };
};

const columnAndPath = (
  [column, ...jsonPath]: readonly string[],
  alias?: string,
): Pick<FieldSql, 'column' | 'jsonPath'> => ({ column: quoteField([column], alias), jsonPath });

// A JSON null is null, as check() reads it.
const valueSql = (sql: string, shape: FieldShape, jsonb: boolean): FieldSql => ({
  sql: shape === 'json' && !jsonb ? `NULLIF(${sql}, 'null'::jsonb)` : sql,
  shape,
});

export const resolveFieldSql = (
  field: string,
  state: BuilderState,
  options?: { jsonb?: boolean },
): string => resolveField(field, state, options).sql;

/** The alias a relation hop joins as — reused when the query already joined it. */
const joinAlias = (
  state: BuilderState,
  fromAlias: string,
  hop: MapHop,
  inner = false,
): string | null => {
  const key = `${fromAlias}.${hop.field}`;
  const existing = state.joinRegistry?.get(key);
  if (existing) return existing;
  if (!state.joinCounter || !state.map) return null;
  const alias = `t${state.joinCounter.n + 1}`;
  const clause = buildJoinClause(state.map, hop.from, fromAlias, hop.entry, alias, inner);
  if (!clause) return null;
  state.joinCounter.n += 1;
  state.joins?.push(clause);
  state.joinRegistry?.set(key, alias);
  return alias;
};

/**
 * Build a JOIN clause string for a relation field traversal (`INNER JOIN` when every hop in the
 * chain is a required forward FK, otherwise `LEFT JOIN`). Returns null when the FK cannot be
 * determined.
 */
const buildJoinClause = (
  map: LensFieldMap,
  currentModel: string,
  currentAlias: string,
  fieldEntry: FieldMapEntry,
  targetAlias: string,
  inner = false,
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

  const joinType = inner ? 'INNER JOIN' : 'LEFT JOIN';
  return `${joinType} ${escapeIdentifier(targetDbName as string)} AS ${escapeIdentifier(targetAlias)} ON ${onCondition}`;
};
