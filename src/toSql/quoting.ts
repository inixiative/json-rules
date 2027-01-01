import { escapeIdentifier } from './escape';

/**
 * Escape a value for use in a LIKE pattern.
 * Escapes \, %, and _ which are special characters in PostgreSQL LIKE.
 */
export const escapeLikePattern = (value: string): string => {
  return value.replace(/\\/g, '\\\\').replace(/%/g, '\\%').replace(/_/g, '\\_');
};

const ARRAY_INDEX = /^(0|[1-9]\d*)$/;

/** One step into a JSON value. A key a number spells reads through `#>`, which takes an array's
 *  element or an object's key; `->` with a string finds no element in an array. */
const jsonStep = (key: string, asText: boolean): string => {
  const text = asText ? '>' : '';
  return ARRAY_INDEX.test(key) ? `#>${text}'{${key}}'` : `->${text}'${key.replace(/'/g, "''")}'`;
};

/** The value `keys` lead to in the JSONB `json`: its leaf as text, or with `jsonb` as JSONB, for
 *  a function such as jsonb_array_elements(). */
export const jsonPathSql = (json: string, keys: readonly string[], jsonb = false): string =>
  json + keys.map((key, index) => jsonStep(key, !jsonb && index === keys.length - 1)).join('');

/** Whether a GIN index on the column serves `equals` at `jsonPath`: `@>` names an object's key, and
 *  a key a number spells can also be an array's position. */
export const isContainablePath = (jsonPath: readonly string[]): boolean =>
  jsonPath.length > 0 && !jsonPath.some((key) => ARRAY_INDEX.test(key));

/** The JSON a column contains (`@>`) when `value` is at `jsonPath`: `{"a":{"b":value}}`. */
export const jsonAtPath = (jsonPath: readonly string[], value: unknown): string =>
  jsonPath.reduceRight((json, key) => `{${JSON.stringify(key)}:${json}}`, JSON.stringify(value));

/** The JSONB `json` for a function that reads an array: NULL, so no items, for any other value. */
export const jsonArraySql = (json: string): string =>
  `(CASE WHEN jsonb_typeof(${json}) = 'array' THEN ${json} END)`;

/**
 * A path as SQL: its column, then any JSON sub-path (`jsonPathSql`).
 *
 *   ['name']                        → "name"
 *   ['data', 'theme']               → "data"->>'theme'        (jsonb: "data"->'theme')
 *   ['settings', 'display', 'mode'] → "settings"->'display'->>'mode'
 *   ['data', 'list', '0']           → "data"->'list'#>>'{0}'
 *   with an alias                   → "t0"."data"->>'theme'
 */
export const quoteField = (
  [column, ...jsonPath]: readonly string[],
  alias?: string,
  jsonb = false,
): string => {
  const columnExpr = alias
    ? `${escapeIdentifier(alias)}.${escapeIdentifier(column)}`
    : escapeIdentifier(column);
  return jsonPathSql(columnExpr, jsonPath, jsonb);
};
