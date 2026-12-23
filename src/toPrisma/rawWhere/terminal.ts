import { columnName, hasColumn, modelOf } from '@inixiative/field-map';
import { isPrismaRawWhereEnabled } from '../../engineGlobals';
import { pastScalarError, toManyHopError } from '../../errors';
import { isRelationEntry } from '../../fieldMap/entry';
import type { FieldMapEntry, LensFieldMap } from '../../fieldMap/types';
import {
  columnSegments,
  type DeclaredWalk,
  type MapHop,
  type MapWalkResult,
  toManyHop,
  walkFieldUnwrappingForwardFk,
} from '../../fieldMap/walk';
import { formatPathSegments, parseScopeRef } from '../../scope';
import type { ToPrismaOptions } from '../types';
import { walkField } from '../walk';

export type RawWhereTerminal = {
  readonly hops: readonly MapHop[];
  readonly model: string;
  readonly field: string;
  readonly anchorField: string;
};

const isMappedField = (name: string, entry: FieldMapEntry): boolean =>
  entry.kind !== 'bridge' && hasColumn(entry) && columnName(entry, name) !== name;

const isStringAnchor = (name: string, entry: FieldMapEntry): boolean =>
  entry.kind === 'scalar' &&
  entry.type === 'String' &&
  !entry.isList &&
  !isMappedField(name, entry);

const anchorForModel = (map: LensFieldMap, model: string): string | null => {
  const fields = modelOf(map, model)?.fields;
  if (!fields) return null;
  let fallback: string | null = null;
  for (const [name, entry] of Object.entries(fields)) {
    if (!isStringAnchor(name, entry)) continue;
    if ('isId' in entry && entry.isId === true) return name;
    if (fallback === null) fallback = name;
  }
  return fallback;
};

/** Whether a walk ends on a column whose field name is its column name. */
const endsOnUnmappedColumn = (walk: MapWalkResult | undefined): walk is DeclaredWalk =>
  (walk?.kind === 'direct' || walk?.kind === 'json-path') &&
  !isRelationEntry(walk.entry) &&
  !isMappedField(walk.column, walk.entry);

const rawWhereTerminalFromWalk = (
  walk: MapWalkResult | undefined,
  map: LensFieldMap,
): RawWhereTerminal | null => {
  if (!endsOnUnmappedColumn(walk) || toManyHop(walk.hops)) return null;
  const anchorField = anchorForModel(map, walk.model);
  const field = formatPathSegments(columnSegments(walk));
  return anchorField ? { hops: walk.hops, model: walk.model, field, anchorField } : null;
};

/** Resolve a single-model rawWhere terminal for `field` on `model` (used by `validateRule`). */
export const rawWhereTerminal = (
  field: string,
  map: LensFieldMap | undefined,
  model: string | undefined,
): RawWhereTerminal | null => {
  if (!map || !model) return null;
  const { walk } = walkFieldUnwrappingForwardFk(field, map, model);
  return rawWhereTerminalFromWalk(walk, map);
};

export const compileTerminal = (
  field: string,
  options: ToPrismaOptions | undefined,
): RawWhereTerminal | 'bridge' | null => {
  if (!isPrismaRawWhereEnabled(options) || !options?.map || !options?.model) return null;
  const map = options.map as LensFieldMap;
  const walk = walkField(field, options);
  if (!walk) return null;
  if (walk.kind === 'bridge') return 'bridge';
  if (walk.kind === 'past-scalar') throw pastScalarError(field, walk.column);
  const toMany = toManyHop(walk.hops);
  if (toMany) throw toManyHopError(field, toMany);
  return rawWhereTerminalFromWalk(walk, map);
};

/** Resolve a rule-local `path` reference against the same terminal model and relation-hop chain. */
export const rewriteSameModelPath = (
  ref: string,
  terminal: RawWhereTerminal,
  map: LensFieldMap,
  rootModel: string,
  nested: boolean,
): string | null => {
  const scoped = parseScopeRef(ref);
  if (scoped && scoped.depth > 1) return null;
  if (!scoped && nested) return null;
  const raw = scoped ? scoped.path : ref;

  const { walk } = walkFieldUnwrappingForwardFk(raw, map, rootModel);
  if (
    !endsOnUnmappedColumn(walk) ||
    walk.hops.length !== terminal.hops.length ||
    !terminal.hops.every((hop, i) => walk.hops[i]?.field === hop.field)
  ) {
    return null;
  }
  return formatPathSegments(columnSegments(walk));
};
