import { columnName, fieldOf, hasColumn, modelOf } from '@inixiative/field-map';
import { isPrismaRawWhereEnabled } from '../../engineGlobals';
import { pastScalarError, toManyHopError } from '../../errors';
import { isRelationEntry } from '../../fieldMap/entry';
import type { FieldMapEntry, LensFieldMap } from '../../fieldMap/types';
import {
  type MapHop,
  type MapWalkResult,
  toManyHop,
  walkFieldUnwrappingForwardFk,
} from '../../fieldMap/walk';
import { parseScopeRef, pathSegments } from '../../scope';
import type { ToPrismaOptions } from '../types';
import { walkField } from '../walk';

export type RawWhereTerminal = {
  readonly hops: readonly MapHop[];
  readonly model: string;
  readonly field: string;
  readonly anchorField: string;
};

const isMappedField = (name: string, entry: FieldMapEntry | undefined): boolean =>
  entry !== undefined &&
  entry.kind !== 'bridge' &&
  hasColumn(entry) &&
  columnName(entry, name) !== name;

const hasMappedField = (map: LensFieldMap, model: string, fieldPath: string): boolean => {
  const column = pathSegments(fieldPath)[0] ?? fieldPath;
  return isMappedField(column, fieldOf(map, model, column));
};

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

const terminalFieldOf = (walk: Extract<MapWalkResult, { kind: 'direct' | 'json-path' }>): string =>
  walk.kind === 'json-path' ? [walk.column, ...walk.jsonPath].join('.') : walk.column;

const rawWhereTerminalFromWalk = (
  walk: MapWalkResult,
  map: LensFieldMap,
): RawWhereTerminal | null => {
  if (walk.kind !== 'direct' && walk.kind !== 'json-path') return null;
  if (walk.kind === 'direct' && isRelationEntry(walk.entry)) return null;
  if (toManyHop(walk.hops)) return null;
  const field = terminalFieldOf(walk);
  if (hasMappedField(map, walk.model, field)) return null;
  const anchorField = anchorForModel(map, walk.model);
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
  return walk ? rawWhereTerminalFromWalk(walk, map) : null;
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
  if (!walk || (walk.kind !== 'direct' && walk.kind !== 'json-path')) return null;
  if (walk.kind === 'direct' && isRelationEntry(walk.entry)) return null;
  if (
    walk.hops.length !== terminal.hops.length ||
    !terminal.hops.every((hop, i) => walk.hops[i]?.field === hop.field)
  ) {
    return null;
  }
  const field = terminalFieldOf(walk);
  return hasMappedField(map, terminal.model, field) ? null : field;
};
