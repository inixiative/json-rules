import { own } from '@inixiative/field-map';
import type { MapVisit } from '../../fieldMap/walk.ts';
import type { Lens, LensNarrowing, ModelNarrowing } from '../types.ts';
import { isOffPathVisit } from './offPath.ts';
import { visitsOnPath } from './relationHops.ts';
import { isRelPathAtOrBelow } from './subLensAnchor.ts';

/** A node a layer narrows a visit with, and where it was written: the model's own default, a
 *  relation object under a default of a model above it on the path, or the path under `root`. */
export type LayerNode = { node: ModelNarrowing; place: 'default' | 'defaultRelation' | 'path' };

export const modelDefault = (
  narrowing: LensNarrowing,
  { mapName, modelName }: Omit<MapVisit, 'relPath'>,
): ModelNarrowing | undefined => own(own(narrowing.mapDefaults, mapName)?.models, modelName);

/** The node at the end of a relation path from another, down their `relations`. */
export const nodeOnPath = (
  node: ModelNarrowing | undefined,
  relPath: readonly string[],
): ModelNarrowing | undefined =>
  relPath.reduce<ModelNarrowing | undefined>(
    (reached, relation) => own(reached?.relations, relation),
    node,
  );

/** The nodes one layer narrows a visit with: relation objects under the defaults of the models on
 *  the way, outermost first, then the model's own default, then the path's node. Off every path
 *  only the model's own default is left. For a layer below a `subLens`, paths are read relative to
 *  `anchorRelPath`. */
export const layerNodes = (
  lens: Lens,
  narrowing: LensNarrowing,
  at: MapVisit,
  anchorRelPath: readonly string[] = [],
): LayerNode[] => {
  if (narrowing.at !== undefined) return [];
  if (isOffPathVisit(at)) {
    const def = modelDefault(narrowing, at);
    return def ? [{ place: 'default', node: def }] : [];
  }
  if (!isRelPathAtOrBelow(at.relPath, anchorRelPath)) return [];
  const localRelPath = at.relPath.slice(anchorRelPath.length);
  const nodes: LayerNode[] = [];
  const add = (place: LayerNode['place'], node: ModelNarrowing | undefined): void => {
    if (node) nodes.push({ place, node });
  };
  const onTheWay = visitsOnPath(lens, at.relPath).slice(anchorRelPath.length, -1);
  for (const [depth, visit] of onTheWay.entries())
    add('defaultRelation', nodeOnPath(modelDefault(narrowing, visit), localRelPath.slice(depth)));
  add('default', modelDefault(narrowing, at));
  add('path', nodeOnPath(narrowing.root, localRelPath));
  return nodes;
};
