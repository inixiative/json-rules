import { isJsonTypeName, type JsonTag, jsonTagOf, own, parseJsonType } from '@inixiative/field-map';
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

/** Whether a Json column holds lists in the rows a rule reads: its tag says so, or, where another
 *  column decides, the `coerceType` stamped on the rule does. Null when neither tells. */
export const holdsJsonList = (
  entry: FieldMapEntry | undefined,
  coerceType: Rule['coerceType'],
): boolean | null => {
  const tag = jsonTagOfEntry(entry);
  if (!tag || tag.isList) return tag && true;
  return isJsonTypeName(coerceType) ? parseJsonType(coerceType).isList : null;
};

/** Whether a path may continue into a field: a Json column not declared to hold lists. */
export const allowsJsonSubPath = (entry: FieldMapEntry): boolean =>
  isJsonEntry(entry) && !jsonTagOfEntry(entry)?.isList;

/** A relation to another model, in this source or across a bridge. */
export const isRelationEntry = (entry: FieldMapEntry): boolean =>
  entry.kind === 'object' || entry.kind === 'bridge';

/** An enum field's declared values: the entry's own, else the registry's for its type. */
export const declaredEnumValues = (
  entry: FieldMapEntry,
  enums: Record<string, readonly string[]> | undefined,
): readonly string[] | undefined => entry.values ?? own(enums, entry.type);
