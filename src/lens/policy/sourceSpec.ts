import type { SourceEntry, SourceSpec } from '../types.ts';
import { emptySource } from './refusals.ts';

/** Normalize a `groupBy` declaration to its axes array (a bare string is one axis). */
export const normalizeGroupBy = (g: string | string[] | undefined): string[] | undefined =>
  g === undefined ? undefined : Array.isArray(g) ? g : [g];

/** A `sources` entry is a `SourceSpec` when it carries `where`/`label`/`groupBy`; else it's a bare `Condition`. */
export const isSourceSpec = (v: SourceEntry): v is SourceSpec =>
  typeof v === 'object' &&
  v !== null &&
  !Array.isArray(v) &&
  ('where' in v || 'label' in v || 'groupBy' in v || 'from' in v);

/** Normalize a `sources` entry to a `SourceSpec` — a bare `Condition` becomes its `where`; `{}` is
 *  neither, and refused. */
export const normalizeSource = (v: SourceEntry): SourceSpec => {
  if (isSourceSpec(v)) return v;
  if (typeof v === 'object' && v !== null && !Array.isArray(v) && Object.keys(v).length === 0)
    throw emptySource();
  return { where: v };
};

export const declaredKey = (
  field: string,
  kind: 'label' | 'groupBy',
  value: string | string[],
): string => JSON.stringify([field, kind, value]);
