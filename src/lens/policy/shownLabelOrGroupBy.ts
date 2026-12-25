import { type MapVisit, walkMaps } from '../../fieldMap/walk.ts';
import { resolveVisit } from './resolveVisit.ts';
import type { InForce, Policy, VisitSurface } from './types.ts';
import { keeps } from './visitEffect.ts';

/**
 * A source's label or axes at a visit, where the lens shows what they read: only relations shown
 * there, and only columns every layer but the one that set them shows. That layer may source a
 * column it hides itself; any other that hides it, an ancestor or a layer after, drops them, so
 * re-declaring an ancestor's label never revives what a layer in between hid. A path that doesn't
 * resolve isn't hidden: the compile refuses it.
 */
export const shownLabelOrGroupBy = <T extends string | string[]>(
  policy: Policy,
  at: MapVisit,
  inForce: InForce<T> | undefined,
): T | undefined => {
  if (!inForce) return undefined;
  const { value, layerIndex } = inForce;
  const paths: readonly string[] = typeof value === 'string' ? [value] : value;
  for (const path of paths)
    for (const { at: visit, field, entry } of walkMaps(policy.lens.maps, at, path))
      if (entry && !isShownByOtherLayers(resolveVisit(policy, visit), field, layerIndex))
        return undefined;
  return value;
};

// Whether every layer but the one that set the label or axis shows a field. A later node that
// inherits that layer's own hiding can't name the field, so its `picks` without it hide nothing more.
// Its `omits` still do: the check refuses them, but a lens may be read unchecked.
const isShownByOtherLayers = (
  { declaredRelations, shownRelations, hiding }: VisitSurface,
  field: string,
  setterLayerIndex: number,
): boolean => {
  if (declaredRelations.has(field)) return shownRelations.has(field);
  const hidingField = hiding.filter((node) => !keeps(node, field));
  const setterHiding = hidingField.filter(({ layerIndex }) => layerIndex === setterLayerIndex);
  return hidingField.every(({ layerIndex, omits, depth }) => {
    if (layerIndex <= setterLayerIndex) return layerIndex === setterLayerIndex;
    return !omits?.includes(field) && setterHiding.some((above) => above.depth >= depth);
  });
};
