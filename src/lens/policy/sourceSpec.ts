import { isPlainObject } from 'es-toolkit';
import { pathSegments } from '../../scope';
import { keysOf } from '../../unknownKeys';
import type { SourceEntry, SourceSpec } from '../types.ts';
import { LensRefusal } from './lensRefusal.ts';
import type { PathlessIssue } from './types.ts';

/** A `groupBy` as its list of axes (a bare string is one axis). */
export const normalizeGroupBy = (groupBy: string | string[] | undefined): string[] | undefined =>
  groupBy === undefined ? undefined : [groupBy].flat();

/** The sibling column a label names; null for a label read through a relation, as an axis is. */
export const labelColumn = (label: string): string | null => {
  const segments = pathSegments(label);
  return segments.length === 1 ? segments[0] : null;
};

export const SOURCE_SPEC_KEYS = keysOf<SourceSpec>({
  where: true,
  label: true,
  groupBy: true,
  from: true,
});

/** A `sources` entry is a `SourceSpec` when it carries one of its keys; else it's a bare
 *  `Condition`. */
export const isSourceSpec = (entry: SourceEntry): entry is SourceSpec =>
  isPlainObject(entry) && SOURCE_SPEC_KEYS.some((key) => key in entry);

/** Why an entry is no source: `{}` is neither a `Condition` nor a `SourceSpec`. */
export const sourceEntryIssue = (entry: SourceEntry): PathlessIssue | null =>
  isPlainObject(entry) && Object.keys(entry).length === 0
    ? {
        code: 'invalid_source',
        message: 'sources: {} is not a Condition — use `true` for an unconstrained source',
      }
    : null;

/** A `sources` entry as a `SourceSpec`: a bare `Condition` becomes its `where`. Refuses an entry
 *  that is no source. */
export const normalizeSource = (entry: SourceEntry): SourceSpec => {
  const issue = sourceEntryIssue(entry);
  if (issue) throw new LensRefusal(issue.message, issue.code);
  return isSourceSpec(entry) ? entry : { where: entry };
};
