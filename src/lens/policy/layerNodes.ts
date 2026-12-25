import { own } from '@inixiative/field-map';
import type { MapVisit } from '../../fieldMap/walk.ts';
import type { Lens, LensNarrowing, ModelNarrowing } from '../types.ts';
import { visitsOnPath } from './relationHops.ts';

/** A node a layer narrows a visit with, and where it was written: the model's own default, a
 *  relation object under a default of a model above it on the path, or the path under `root`. */
export type LayerNode = {
  node: ModelNarrowing;
  place: 'default' | 'defaultRelation' | 'path';
  /** How far down the path the model it is written under stands; -1 for a node written on the path.
   *  It inherits what the layers above wrote at its depth or deeper, so a default inherits nothing
   *  written on the path. */
  depth: number;
};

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
 *  only the model's own default is left. */
export const layerNodes = (lens: Lens, narrowing: LensNarrowing, at: MapVisit): LayerNode[] => {
  const nodes: LayerNode[] = [];
  const add = (
    place: LayerNode['place'],
    depth: number,
    node: ModelNarrowing | undefined,
  ): void => {
    if (node) nodes.push({ place, depth, node });
  };
  const onTheWay = visitsOnPath(lens, at.relPath).slice(0, -1);
  for (const [depth, visit] of onTheWay.entries())
    add(
      'defaultRelation',
      depth,
      nodeOnPath(modelDefault(narrowing, visit), at.relPath.slice(depth)),
    );
  add('default', onTheWay.length, modelDefault(narrowing, at));
  add('path', -1, nodeOnPath(narrowing.root, at.relPath));
  return nodes;
};
