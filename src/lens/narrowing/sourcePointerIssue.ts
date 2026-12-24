import type { PathlessIssue } from '../policy';
import type { SourceSpec } from '../types.ts';
import type { CheckedNode } from './types.ts';

/** Why a source's `from` can't stand. It points at its model's own source: it lives on a path,
 *  names `mapDefaults`, and takes that source's label and axes. */
export const sourcePointerIssue = (
  { isDefault }: CheckedNode,
  spec: SourceSpec,
): PathlessIssue | null => {
  // Read as stored data: `from` may hold anything.
  const { from, label, groupBy }: Record<string, unknown> = spec;
  const refuse = (message: string) => ({ code: 'invalid_source', message });
  if (from === undefined) return null;
  if (from !== 'mapDefaults') return refuse(`from takes 'mapDefaults', not '${String(from)}'`);
  if (isDefault)
    return refuse(
      `a mapDefaults source is what a path source's from: 'mapDefaults' points at; it can't point itself`,
    );
  if (label !== undefined || groupBy !== undefined)
    return refuse(`a from: 'mapDefaults' source takes the model source's label and groupBy`);
  return null;
};
