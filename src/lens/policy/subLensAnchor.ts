import { modelOf, own } from '@inixiative/field-map';
import { isRelationEntry } from '../../fieldMap/entry';
import { type MapVisit, walkMaps } from '../../fieldMap/walk.ts';
import { formatPathSegments, pathSegments } from '../../scope';
import { LensRefusal } from './lensRefusal.ts';
import type { PathlessIssue, Policy } from './types.ts';
import { visitSurface } from './visitSurface.ts';

export const isSubLens = (policy: Policy): boolean => policy.anchor.relPath.length > 0;

export const isRelPathAtOrBelow = (
  relPath: readonly string[],
  anchorRelPath: readonly string[],
): boolean =>
  relPath.length >= anchorRelPath.length &&
  anchorRelPath.every((segment, index) => relPath[index] === segment);

export const assertNotSubLens = (policy: Policy, caller: string): void => {
  if (!isSubLens(policy)) return;
  throw new LensRefusal(
    `${caller}: cannot run on a sub-lens anchored at '${formatPathSegments(policy.anchor.relPath)}' — ancestor clamps cannot be expressed on the element model; fetch or compile through the parent lens`,
    'unsupported_sub_lens',
  );
};

/** Walk a `subLens` `at` path from `policy.anchor`, verifying every hop is a shown relation whose
 *  target model exists in the lens. Empty path keeps the current anchor. */
export const resolveSubLensAnchor = (
  policy: Policy,
  path: string,
): { anchor: MapVisit } | { issue: PathlessIssue } => {
  if (path === '') return { anchor: policy.anchor };
  const segments = pathSegments(path);
  if (segments.length === 0)
    return { issue: { code: 'not_in_lens', message: `'${path}' is not a relation path` } };

  let last: MapVisit | null = null;
  let steps = 0;
  for (const { index, field, at, entry, next } of walkMaps(
    policy.lens.maps,
    policy.anchor,
    segments,
  )) {
    const prefix = formatPathSegments(segments.slice(0, index + 1));
    if (!entry) return { issue: { code: 'not_in_lens', message: `'${prefix}' not on model` } };
    if (!isRelationEntry(entry))
      return {
        issue: {
          code: 'wrong_kind',
          message: `'${prefix}' is not a relation (kind=${entry.kind})`,
        },
      };
    if (!visitSurface(policy, at).shownRelations.has(field))
      return {
        issue: { code: 'not_visible', message: `'${prefix}' is not shown by the parent` },
      };
    if (!next || !modelOf(own(policy.lens.maps, next.mapName), next.modelName))
      return {
        issue: {
          code: 'not_in_lens',
          message: `the model '${prefix}' leads to is not in the lens`,
        },
      };
    last = next;
    steps += 1;
  }
  if (!last || steps !== segments.length)
    return {
      issue: { code: 'not_in_lens', message: `'${path}' does not resolve through the lens` },
    };
  return { anchor: last };
};
