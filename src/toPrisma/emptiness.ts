import { type FieldShape, isJsonShape } from '../fieldMap/shape';
import { andWhere, isMatchAll, matchNothing, notLeaf, orWhere } from './logical';
import { buildMapAwareFilter, hopArms, nullOf } from './mapFilter';
import type { PrismaWhere, ToPrismaOptions } from './types';

/** The non-null values that read as empty, as filters: `''`, and `[]` on a list or Json. */
const emptyValues = (shape: FieldShape, emptyString: boolean): Record<string, unknown>[] => {
  if (shape === 'list') return [{ isEmpty: true }];
  if (shape === 'json-list') return [{ equals: [] }];
  const values: Record<string, unknown>[] = emptyString ? [{ equals: '' }] : [];
  return isJsonShape(shape) ? [...values, { equals: [] }] : values;
};

const notEmptyFilter = (empty: Record<string, unknown>): Record<string, unknown> =>
  'isEmpty' in empty ? { isEmpty: false } : { not: empty.equals };

/**
 * Whether a field is empty — null (or absent through an optional relation), '', or an empty list
 * or Json array, as check() reads it — or, with `empty` false, not. When `present` is given (a
 * required column whose presence is determined by its owning row), it supplies the non-null /
 * missing arms in place of `equals: null` / `not: null`.
 */
export const emptinessWhere = (
  field: string,
  shape: FieldShape,
  mode: { empty: boolean; emptyString: boolean; present?: PrismaWhere },
  options?: ToPrismaOptions,
): PrismaWhere => {
  const at = (filter: unknown) => buildMapAwareFilter(field, filter, options);
  const values = emptyValues(shape, mode.emptyString);
  if (mode.empty) {
    const nullArms = mode.present
      ? [isMatchAll(mode.present) ? matchNothing() : notLeaf(mode.present)]
      : [at({ equals: nullOf(shape) }), ...hopArms(field, options)];
    return orWhere([...nullArms, ...values.map((value) => at(value))]);
  }
  // A list has no `not`; `isEmpty: false` is NULL — so false — for a NULL list.
  let nonNull: PrismaWhere[];
  if (mode.present) nonNull = [mode.present];
  else if (shape === 'list') nonNull = [];
  else nonNull = [at({ not: nullOf(shape) })];
  return andWhere([...nonNull, ...values.map((value) => at(notEmptyFilter(value)))]);
};
