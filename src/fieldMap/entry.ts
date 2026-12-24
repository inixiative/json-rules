import {
  isJsonTypeName,
  type JsonScalarType,
  type JsonTag,
  jsonTagOf,
  own,
  parseJsonType,
} from '@inixiative/field-map';
import type { Rule } from '../types';
import type { FieldMapEntry } from './types';

/**
 * A Json column. It declares no sub-fields, so a dotted sub-path into it is open-ended —
 * `check`/`toPrisma`/`toSql` resolve the remaining segments against the JSON value at
 * evaluation time. Lens path resolution stops at this boundary.
 */
export const isJsonEntry = (entry: FieldMapEntry): boolean =>
  entry.kind === 'scalar' && entry.type === 'Json';

/** What an entry's `@json` or `@jsonArray` tag says it holds; null without one. */
export const jsonTagOfEntry = (entry: FieldMapEntry | null | undefined): JsonTag | null =>
  entry?.kind === 'scalar' ? jsonTagOf(entry) : null;

/** What a Json column is known to hold; no `type` where it is a list of items not known. */
export type KnownJsonType = { readonly type?: JsonScalarType; readonly isList: boolean };

/** What a Json column holds in the rows a rule reads: what its tag says, or, where another column
 *  decides, what the rule's `coerceType` says. Null when neither does. */
export const jsonTypeOf = (
  entry: FieldMapEntry | undefined,
  coerceType?: Rule['coerceType'],
): KnownJsonType | null => {
  const tag = jsonTagOfEntry(entry);
  if (!tag) return null;
  if ('type' in tag) return tag;
  if (isJsonTypeName(coerceType)) return parseJsonType(coerceType);
  return tag.isList ? { isList: true } : null;
};

/** Whether a path may continue into a field: a Json column not declared to hold plain values. */
export const isUntypedJsonEntry = (entry: FieldMapEntry): boolean =>
  isJsonEntry(entry) && jsonTypeOf(entry) === null;

/** A relation to another model, in this source or across a bridge. */
export const isRelationEntry = (entry: FieldMapEntry): boolean =>
  entry.kind === 'object' || entry.kind === 'bridge';

/** An enum field's declared values: the entry's own, else the registry's for its type. */
export const declaredEnumValues = (
  entry: FieldMapEntry,
  enums: Record<string, readonly string[]> | undefined,
): readonly string[] | undefined => entry.values ?? own(enums, entry.type);
