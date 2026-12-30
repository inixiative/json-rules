import type { MapVisit } from '../../fieldMap/walk.ts';
import { keptForVisit } from './keptForVisit.ts';
import { layerNodes } from './layerNodes.ts';
import { layerSource } from './layerSource.ts';
import { readOrderBy } from './orderBy.ts';
import { readClamp } from './readClamp.ts';
import type { Policy, VisitDataNarrowing, VisitEffect, VisitSurface } from './types.ts';
import { isFieldShown } from './visitEffect.ts';
import { visitSurface } from './visitSurface.ts';

/** What a policy shows of a visit, and what it says of its rows. An order that can't stand, a
 *  later layer's clamp that reads what its parent hides and a clamp that reads another row are
 *  refused here as validateNarrowing refuses them, never applied. */
export const resolveVisit = (policy: Policy, at: MapVisit): VisitEffect =>
  keptForVisit(policy, policy.effects, at, () => {
    const surface = visitSurface(policy, at);
    return { ...surface, ...visitDataNarrowing(policy, at, surface) };
  });

// What the policy above says of a visit's rows, and then the layer's nodes there, each read through
// the layers above.
const visitDataNarrowing = (
  { lens, layer }: Policy,
  at: MapVisit,
  surface: VisitSurface,
): VisitDataNarrowing => {
  if (!layer) return { clamps: [], sources: new Map(), orderBy: null };
  const above = resolveVisit(layer.above, at);
  if (layer.narrowing.at !== undefined)
    return { clamps: above.clamps, sources: above.sources, orderBy: above.orderBy };
  const clamps = [...above.clamps];
  const sources = new Map(above.sources);
  let { orderBy } = above;
  const anchorDepth = layer.above.anchor.relPath.length;
  for (const { node, place } of layerNodes(lens, layer.narrowing, at, layer.above.anchor.relPath)) {
    orderBy = readOrderBy(node.orderBy, layer, at) ?? orderBy;
    if (node.where !== undefined) {
      const onRootRow = place === 'path' && at.relPath.length === anchorDepth;
      const clamp = readClamp(node.where, layer, at, onRootRow);
      clamps.push({ ...clamp, isModelDefault: place === 'default' });
    }
    for (const [field, entry] of Object.entries(node.sources ?? {}))
      sources.set(field, layerSource(sources.get(field), entry, layer, at));
  }
  for (const [field, source] of sources) {
    if (
      source.label !== undefined &&
      isFieldShown(surface, field) &&
      !source.blockedLabels.includes(source.label)
    ) {
      sources.set(field, {
        ...source,
        blockedLabels: [...source.blockedLabels, source.label],
      });
    }
  }
  return { clamps, sources, orderBy };
};
