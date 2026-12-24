import { listCoerceTypeMisplaced, relationsNotValue } from '../errors';
import { CONTAINS_OPERATORS, FieldKind, isFieldKind, isJsonListKind } from '../operatorCatalog';
import type { Rule } from '../types';
import { isJsonEntry, jsonTypeOf } from './entry';
import type { FieldMapEntry } from './types';
import type { MapWalkResult } from './walk';

/**
 * What a field reads, for the operators whose form depends on it: `text` (a String column),
 * `json` (a whole Json column), `json-list` / `json-scalar` (one whose type is known: a list, or
 * one value), `json-path` (inside one), `list` (a scalar list), `relation` (a
 * to-one relation, which exists or not), `relations` (a to-many one, which only array operators
 * read), `instant` (a DateTime column), `scalar` (any other column), or `unknown` (no map, or a
 * path the map doesn't declare).
 */
export type FieldShape =
  | 'relations'
  | 'enum'
  | 'text'
  | 'json'
  | 'json-list'
  | 'json-scalar'
  | 'json-path'
  | 'list'
  | 'relation'
  | 'instant'
  | 'scalar'
  | 'unknown';

export const fieldShape = (
  walk: MapWalkResult | undefined,
  coerceType?: Rule['coerceType'],
): FieldShape => {
  if (walk?.kind === 'json-path') return 'json-path';
  if (walk?.kind !== 'direct') return 'unknown';
  if (walk.entry.kind === 'object') return walk.entry.isList ? 'relations' : 'relation';
  if (walk.entry.isList) return 'list';
  if (walk.entry.kind === 'enum') return 'enum';
  const json = jsonTypeOf(walk.entry, coerceType);
  if (json) return json.isList ? 'json-list' : 'json-scalar';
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
 * the fallback; with neither, an untyped field keeps its `''` branch. A Json column of lists has none.
 */
export const acceptsEmptyString = (
  coerceType: Rule['coerceType'],
  entry: FieldMapEntry | undefined,
): boolean => {
  if (entry && isJsonEntry(entry)) return !jsonTypeOf(entry, coerceType)?.isList;
  if (entry) return entry.kind === 'scalar' && entry.type === 'String';
  return coerceType === undefined || coerceType === 'String' || coerceType === 'Json';
};

export const isJsonShape = (shape: FieldShape | undefined): boolean =>
  shape === 'json' || shape === 'json-path' || isTypedJsonShape(shape);

/** A Json column that holds one known type, so a negation keeps no value of another. */
export const isTypedJsonShape = (shape: FieldShape | undefined): boolean =>
  shape === 'json-list' || shape === 'json-scalar';

/** A Json column read whole, not at a path inside it. */
export const isWholeJsonShape = (shape: FieldShape | undefined): boolean =>
  isJsonShape(shape) && shape !== 'json-path';

/** Whether a rule asks for a null item: `contains: null` on a list, or on Json that may be one.
 *  Anywhere else a null has nothing to look for (`hasNoOperand`). */
export const isNullItemTest = (
  rule: Pick<Rule, 'operator' | 'offset'>,
  value: unknown,
  shape: FieldShape | undefined,
): boolean =>
  value === null &&
  rule.offset === undefined &&
  CONTAINS_OPERATORS.includes(rule.operator) &&
  (shape === 'list' || (isJsonShape(shape) && shape !== 'json-scalar'));

/** A list of plain values, in a list column or a Json one. */
export const isListShape = (shape: FieldShape | undefined): boolean =>
  shape === 'list' || shape === 'json-list';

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

/** A rule's field shape from an already-computed walk. A list `coerceType` names what a Json column
 *  holds: anywhere else no rail could honor it. */
export const ruleShapeOfWalk = (
  walk: MapWalkResult | undefined,
  coerceType: Rule['coerceType'],
): FieldShape => {
  const shape = fieldShape(walk, coerceType);
  if (isJsonListKind(coerceType)) {
    if (shape !== 'json-list') throw listCoerceTypeMisplaced(coerceType);
    return shape;
  }
  return shape === 'unknown' && coerceType !== undefined ? kindShape(coerceType) : shape;
};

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
