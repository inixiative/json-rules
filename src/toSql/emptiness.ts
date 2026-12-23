import { isJsonShape } from '../fieldMap/shape';
import { type FieldSql, resolveFieldSql } from './join';
import type { BuilderState } from './types';

/**
 * Whether a field is empty — NULL, '', or an empty list or Json array, as check() reads it — or,
 * with `empty` false, not. One form for the emptiness operators and the array ones.
 */
export const emptinessSql = (
  path: string,
  field: FieldSql,
  mode: { empty: boolean; emptyString: boolean },
  state: BuilderState,
): string => {
  const { sql, shape } = field;
  const { empty, emptyString } = mode;
  if (shape === 'list') {
    return empty ? `(${sql} IS NULL OR cardinality(${sql}) = 0)` : `cardinality(${sql}) > 0`;
  }
  if (isJsonShape(shape)) {
    const j = resolveFieldSql(path, state, { jsonb: true });
    const values = [
      `'null'::jsonb`,
      ...(emptyString && shape !== 'json-list' ? [`'""'::jsonb`] : []),
      `'[]'::jsonb`,
    ].join(', ');
    return empty ? `(${j} IS NULL OR ${j} IN (${values}))` : `${j} NOT IN (${values})`;
  }
  if (!emptyString) return empty ? `${sql} IS NULL` : `${sql} IS NOT NULL`;
  return empty ? `(${sql} IS NULL OR ${sql} = '')` : `(${sql} IS NOT NULL AND ${sql} <> '')`;
};
