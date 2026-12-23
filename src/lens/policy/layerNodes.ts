import { own } from '@inixiative/field-map';
import type { MapVisit } from '../../fieldMap/walk.ts';
import type { LensNarrowing, ModelNarrowing } from '../types.ts';
import { relationHops } from './relationHops.ts';
import type { Policy } from './types.ts';

/** The models a visit's relation path passes through from the lens anchor, the visit's own last;
 *  null when the path doesn't lead from the anchor to it (an off-path visit). */
export const visitTrail = (policy: Policy, at: MapVisit): MapVisit[] | null => {
  const anchor = { mapName: policy.lens.mapName, modelName: policy.lens.model, relPath: [] };
  const trail: MapVisit[] = [anchor];
  if (at.relPath.length > 0)
    for (const hop of relationHops(policy.lens.maps, anchor, at.relPath.join('.')).hops)
      trail.push({ mapName: hop.map, modelName: hop.model, relPath: hop.relPath });
  const end = trail[trail.length - 1];
  return trail.length === at.relPath.length + 1 &&
    end.mapName === at.mapName &&
    end.modelName === at.modelName
    ? trail
    : null;
};

export const follow = (
  node: ModelNarrowing | undefined,
  segments: readonly string[],
): ModelNarrowing | undefined => {
  let at = node;
  for (const seg of segments) at = own(at?.relations, seg);
  return at;
};

/**
 * The narrowing nodes one layer applies at a visit: each model default that reaches it — the
 * model's own, or a relation object of a model default above it on the path, outermost first —
 * and its path node under `root`.
 */
export const layerNodes = (
  narrowing: LensNarrowing,
  at: MapVisit,
  trail: readonly MapVisit[] | null,
): { defaults: ModelNarrowing[]; path: ModelNarrowing | undefined } => {
  const dflt = (visit: MapVisit) =>
    own(own(narrowing.mapDefaults, visit.mapName)?.models, visit.modelName);
  if (!trail) {
    const intrinsic = dflt(at);
    return { defaults: intrinsic ? [intrinsic] : [], path: undefined };
  }
  const defaults: ModelNarrowing[] = [];
  for (const [k, visit] of trail.entries()) {
    const node = follow(dflt(visit), at.relPath.slice(k));
    if (node) defaults.push(node);
  }
  return { defaults, path: follow(narrowing.root, at.relPath) };
};
