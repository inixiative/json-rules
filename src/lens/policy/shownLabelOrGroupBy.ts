import { type MapVisit, walkMaps } from '../../fieldMap/walk.ts';
import { pathSegments } from '../../scope';
import { resolveVisit } from './resolveVisit.ts';
import type { Policy } from './types.ts';
import { isFieldShown } from './visitEffect.ts';

/**
 * A source's label or axes at a visit, where the lens shows every relation they cross and every
 * column they read. Undefined when any layer hides one of them. A path that doesn't resolve isn't
 * hidden: the compile refuses it.
 */
export const shownLabelOrGroupBy = <T extends string | string[]>(
  policy: Policy,
  at: MapVisit,
  value: T | undefined,
): T | undefined => {
  if (value === undefined) return undefined;
  const paths: readonly string[] = typeof value === 'string' ? [value] : value;
  let hidden = false;
  for (const path of paths) {
    const segments = pathSegments(path);
    for (const { index, at: visit, field, entry, next } of walkMaps(
      policy.lens.maps,
      at,
      segments,
    )) {
      if (!entry || (!next && index < segments.length - 1)) continue;
      if (!isFieldShown(resolveVisit(policy, visit), field)) hidden = true;
    }
  }
  return hidden ? undefined : value;
};
