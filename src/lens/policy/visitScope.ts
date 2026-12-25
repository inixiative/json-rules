import { isJsonEntry } from '../../fieldMap/entry';
import { type MapVisit, visitBelow } from '../../fieldMap/walk.ts';
import { isWholeScope, readScopeRef } from '../../scope';
import { type LensPathEnd, readLensPath } from './lensPath.ts';
import { anchorVisit } from './relationHops.ts';
import type { Policy } from './types.ts';

/** Where a rule visit stands: a model reached through the lens, open inside a Json value, or on an `item` of a list column. */
export type VisitScope = MapVisit & { open: boolean; item?: LensPathEnd };

export const anchorScope = ({ lens }: Policy): VisitScope => ({
  ...anchorVisit(lens),
  open: false,
});

/** A plain item of a value list holds no fields for a ref to name. */
export const itemFieldIssue = (item: LensPathEnd) => ({
  code: 'not_in_lens' as const,
  message: `an item of the list '${item.field}' has no fields; '$' names the item itself`,
});

/**
 * The scope a node's `field` leads into — where its `condition` / `filter` resolve — with where the
 * field ends (`walked`: null inside an open Json scope), or the issue that stops it. A `$`-prefixed
 * field counts scopes up the stack as check() does.
 */
export const stepIntoField = (
  policy: Policy,
  scopes: readonly VisitScope[],
  field: string,
):
  | { next: VisitScope; walked: LensPathEnd | null }
  | { issue: { code: 'scope_out_of_bounds' | 'not_in_lens'; message: string } } => {
  const target = readScopeRef(field, scopes);
  if ('outOfBounds' in target)
    return { issue: { code: 'scope_out_of_bounds', message: target.outOfBounds } };
  if (target.scope.open) return { next: target.scope, walked: null };
  const { item } = target.scope;
  if (item) {
    if (!isWholeScope(field)) return { issue: itemFieldIssue(item) };
    return {
      next: target.scope,
      walked: { ...item, entry: { ...item.entry, isList: false } },
    };
  }
  const read = readLensPath(
    policy,
    target.scope,
    target.path,
    'path does not resolve through the narrowed lens',
  );
  if ('issue' in read) return read;
  const { end: walked } = read;
  const below = visitBelow(walked, walked.field, walked.entry);
  const open = isJsonEntry(walked.entry);
  const isValueList = !below && !open && walked.entry.isList;
  return {
    next: { ...(below ?? target.scope), open, ...(isValueList && { item: walked }) },
    walked,
  };
};
