import { relationsNotValue } from '../errors';
import { FieldKind, isFieldKind } from '../operatorCatalog';
import type { Rule } from '../types';
import { isJsonEntry } from './entry';
import type { FieldMapEntry, LensFieldMap } from './types';
import { type MapWalkResult, walkWith } from './walk';

/**
 * What a field reads, for the operators whose form depends on it: `text` (a String column),
 * `json` (a whole Json column), `json-path` (inside one), `list` (a scalar list), `relation` (a
 * to-one relation, which exists or not), `relations` (a to-many one, which only array operators
 * read), `instant` (a DateTime column), `scalar` (any other column), or `unknown` (no map, or a
 * path the map doesn't declare).
 */
export type FieldShape =
  | 'relations'
  | 'enum'
  | 'text'
  | 'json'
  | 'json-path'
  | 'list'
  | 'relation'
  | 'instant'
  | 'scalar'
  | 'unknown';

export const fieldShape = (walk: MapWalkResult | undefined): FieldShape => {
  if (walk?.kind === 'json-path') return 'json-path';
  if (walk?.kind !== 'direct') return 'unknown';
  if (walk.entry.kind === 'object') return walk.entry.isList ? 'relations' : 'relation';
  if (walk.entry.isList) return 'list';
  if (walk.entry.kind === 'enum') return 'enum';
  return kindShape(walk.entry.type);
};

const kindShape = (kind: string): FieldShape => {
  if (kind === FieldKind.Json) return 'json';
  if (kind === FieldKind.Enum) return 'enum';
  if (kind === FieldKind.DateTime) return 'instant';
  return kind === FieldKind.String ? 'text' : 'scalar';
};

/**
 * Whether the emptiness operators may compare a field against `''`. Only a String (or Json)
 * column takes it — Postgres rejects `''` on a timestamp or integer, Prisma rejects
 * `equals: ''` on DateTime/Int/enum. The field map is the authority, a stamped `coerceType`
 * the fallback; with neither, an untyped field keeps its `''` branch.
 */
export const acceptsEmptyString = (
  coerceType: Rule['coerceType'],
  entry: FieldMapEntry | undefined,
): boolean => {
  if (entry) return entry.kind === 'scalar' && (entry.type === 'String' || entry.type === 'Json');
  return coerceType === undefined || coerceType === 'String' || coerceType === 'Json';
};

export const isJsonShape = (shape: FieldShape | undefined): boolean =>
  shape === 'json' || shape === 'json-path';

/** Whether a walk lands directly on a NOT NULL column of the root model (zero relation hops). */
export const isRootRequiredColumn = (walk: MapWalkResult | undefined): boolean =>
  walk?.kind === 'direct' && walk.hops.length === 0 && walk.entry.isRequired === true;

/** A field or date rule on a to-many relation: rows, which an array operator reads. */
export const refuseRelationsValue = (field: string, walk: MapWalkResult | undefined): void => {
  if (fieldShape(walk) === 'relations') throw relationsNotValue(field);
};

/** A shape whose values read as text (an undeclared field may). */
export const readsText = (shape: FieldShape | undefined): boolean =>
  shape !== 'scalar' &&
  shape !== 'instant' &&
  shape !== 'list' &&
  shape !== 'enum' &&
  shape !== 'relation' &&
  shape !== 'relations';

/** Whether a case-insensitive comparison applies — text against a string operand (or a list
 *  holding one), as check() lowercases only strings. */
export const comparesText = (shape: FieldShape | undefined, operand: unknown): boolean =>
  readsText(shape) && holdsString(operand);

// check() lowers strings through lists at any depth.
const holdsString = (v: unknown): boolean =>
  typeof v === 'string' || (Array.isArray(v) && v.some(holdsString));

/** A rule's field shape from an already-computed walk. */
export const ruleShapeOfWalk = (
  walk: MapWalkResult | undefined,
  coerceType: Rule['coerceType'],
): FieldShape => {
  const shape = fieldShape(walk);
  return shape === 'unknown' && coerceType !== undefined ? kindShape(coerceType) : shape;
};

/** A rule's field shape: the map's authority, a stamped `coerceType` the fallback. */
export const ruleShape = (
  rule: Pick<Rule, 'field' | 'coerceType'>,
  map: LensFieldMap | undefined,
  model: string | undefined,
): FieldShape => ruleShapeOfWalk(walkWith(rule.field, map, model), rule.coerceType);

/** The kind of a column's values (or of each item of a scalar list), preserving `Json`;
 *  undefined for relations and scalar types outside `FieldKind`. */
export const valueKind = (entry: FieldMapEntry, inJson = false): FieldKind | undefined => {
  if (inJson || isJsonEntry(entry)) return FieldKind.Json;
  if (entry.kind === 'enum') return FieldKind.Enum;
  if (entry.kind !== 'scalar') return undefined;
  return isFieldKind(entry.type) ? entry.type : undefined;
};

/** The kind a declared field compares as — undefined where the map does not pin one down:
 *  relations, Json (open-ended), scalar lists, and scalar types outside FieldKind. */
export const entryKind = (entry: FieldMapEntry): FieldKind | undefined =>
  entry.isList || isJsonEntry(entry) ? undefined : valueKind(entry);
