import { type MapVisit, walkMaps } from '../../fieldMap/walk.ts';
import { resolveVisit } from './resolveVisit.ts';
import type { InForce, Policy } from './types.ts';
import { isFieldShown } from './visitEffect.ts';

/**
 * A source's label or axes at a visit, where the lens shows what they read: only relations shown
 * there, and only columns every layer but the one that set them shows. That layer may source a
 * column it hides itself; any other that hides it, an ancestor or a layer after, drops them, so
 * re-declaring an ancestor's label never revives what a layer in between hid.
 */
export const shownLabelOrGroupBy = <T extends string | string[]>(
  policy: Policy,
  at: MapVisit,
  inForce: InForce<T> | undefined,
): T | undefined => {
  if (!inForce) return undefined;
  const { value, layerIndex } = inForce;
  const paths: readonly string[] = typeof value === 'string' ? [value] : value;
  return paths.some((path) => readsHidden(policy, at, path, layerIndex)) ? undefined : value;
};

// Whether a path reads something hidden: a relation not shown, or a column a layer other than
// `exceptLayerIndex` hides. One that doesn't resolve isn't hidden: the compile refuses it.
const readsHidden = (
  policy: Policy,
  from: MapVisit,
  path: string,
  exceptLayerIndex: number,
): boolean => {
  for (const { at, field, entry } of walkMaps(policy.lens.maps, from, path))
    if (entry && !isFieldShown(resolveVisit(policy, at), field, exceptLayerIndex)) return true;
  return false;
};
