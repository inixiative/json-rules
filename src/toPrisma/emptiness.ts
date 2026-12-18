import type { FieldShape } from '../fieldMap/shape';
import { andWhere, orWhere } from './logical';
import { buildMapAwareFilter, hopArms, isJson, nullOf } from './mapFilter';
import type { PrismaWhere, ToPrismaOptions } from './types';

/** The non-null values that read as empty, as filters: `''`, and `[]` on a list or Json. */
export const emptyValues = (shape: FieldShape, emptyString: boolean): Record<string, unknown>[] => {
  if (shape === 'list') return [{ isEmpty: true }];
  const values: Record<string, unknown>[] = emptyString ? [{ equals: '' }] : [];
  return isJson(shape) ? [...values, { equals: [] }] : values;
};

export const notEmpty = (empty: Record<string, unknown>): Record<string, unknown> =>
  'isEmpty' in empty ? { isEmpty: false } : { not: empty.equals };

/**
 * Whether a field is empty — null (or absent through an optional relation), '', or an empty list
 * or Json array, as check() reads it — or, with `empty` false, not. One form for the emptiness
 * operators and the array ones.
 */
export const emptinessWhere = (
  field: string,
  shape: FieldShape,
  mode: { empty: boolean; emptyString: boolean },
  options?: ToPrismaOptions,
): PrismaWhere => {
  const at = (filter: unknown) => buildMapAwareFilter(field, filter, options);
  const values = emptyValues(shape, mode.emptyString);
  if (mode.empty) {
    return orWhere([
      at({ equals: nullOf(shape) }),
      ...hopArms(field, options),
      ...values.map((value) => at(value)),
    ]);
  }
  // A list has no `not`; `isEmpty: false` is NULL — so false — for a NULL list.
  const nonNull = shape === 'list' ? [] : [at({ not: nullOf(shape) })];
  return andWhere([...nonNull, ...values.map((value) => at(notEmpty(value)))]);
};
