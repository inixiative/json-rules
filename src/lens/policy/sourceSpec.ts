import { pathSegments } from '../../scope';
import type { SourceEntry, SourceSpec } from '../types.ts';
import { LensRefusal } from './lensRefusal.ts';

/** A `groupBy` as its list of axes (a bare string is one axis). */
export const normalizeGroupBy = (groupBy: string | string[] | undefined): string[] | undefined =>
  groupBy === undefined ? undefined : [groupBy].flat();

/** The sibling column a label names; null for a label read through a relation, as an axis is. */
export const labelColumn = (label: string): string | null => {
  const [column, ...below] = pathSegments(label);
  return below.length ? null : column;
};

/** A `sources` entry is a `SourceSpec` when it carries `where`, `label`, `groupBy` or `from`; else
 *  it's a bare `Condition`. */
export const isSourceSpec = (entry: SourceEntry): entry is SourceSpec =>
  typeof entry === 'object' &&
  entry !== null &&
  !Array.isArray(entry) &&
  ('where' in entry || 'label' in entry || 'groupBy' in entry || 'from' in entry);

/** A `sources` entry as a `SourceSpec`: a bare `Condition` becomes its `where`; `{}` is neither, and
 *  refused. */
export const normalizeSource = (entry: SourceEntry): SourceSpec => {
  if (isSourceSpec(entry)) return entry;
  const isEmpty =
    typeof entry === 'object' &&
    entry !== null &&
    !Array.isArray(entry) &&
    Object.keys(entry).length === 0;
  if (isEmpty)
    throw new LensRefusal(
      'sources: {} is not a Condition — use `true` for an unconstrained source',
      'invalid_source',
    );
  return { where: entry };
};
