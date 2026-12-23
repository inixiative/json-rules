import { isJsonEntry } from '../../fieldMap/entry';
import { type MapVisit, relationTargetOf } from '../../fieldMap/walk.ts';
import { readScopeRef } from '../../scope';
import { type LensWalk, lensPathEnd, unresolvedIssue } from './lensPath.ts';
import type { Policy } from './types.ts';

/** Where a rule visit stands: a model reached through the lens, or open inside a Json value. */
export type VisitScope = MapVisit & { open: boolean };

export const lensRootScope = (policy: Policy): VisitScope => ({
  mapName: policy.lens.mapName,
  modelName: policy.lens.model,
  relPath: [],
  open: false,
});

/**
 * The scope a node's `field` leads into — where its `condition` / `filter` resolve — with the
 * scope the walk started from and the walk that reached it (none inside an open Json scope), or the issue that stops it. A `$`-prefixed
 * field counts scopes up the stack as check() does.
 */
export const stepIntoField = (
  policy: Policy,
  scopes: readonly VisitScope[],
  field: string,
):
  | { from: VisitScope; next: VisitScope; walked: LensWalk | null }
  | {
      issue: {
        code: 'scope_out_of_bounds' | 'not_in_lens';
        message: string;
      };
    } => {
  const target = readScopeRef(field, scopes);
  if ('outOfBounds' in target)
    return { issue: { code: 'scope_out_of_bounds', message: target.outOfBounds } };
  if (target.scope.open) return { from: target.scope, next: target.scope, walked: null };
  const walked = lensPathEnd(policy, target.scope, target.path);
  if (!walked)
    return {
      issue: unresolvedIssue(
        policy,
        target.scope,
        target.path,
        'path does not resolve through the narrowed lens',
      ),
    };
  const open = isJsonEntry(walked.entry);
  const relation = relationTargetOf(walked.entry, walked.mapName);
  const next = relation
    ? { ...relation, relPath: [...walked.relPath, walked.terminalFieldName], open }
    : { ...target.scope, open };
  return { from: target.scope, next, walked };
};
