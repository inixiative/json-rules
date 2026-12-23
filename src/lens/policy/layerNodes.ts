import { own } from '@inixiative/field-map';
import type { MapVisit } from '../../fieldMap/walk.ts';
import type { Lens, LensNarrowing, ModelNarrowing } from '../types.ts';
import { visitsOnPath } from './relationHops.ts';

/** The path of a model read on its own, off every path from the anchor: only its own defaults
 *  narrow it there. */
export const OFF_PATH: readonly string[] = ['__offpath__'];

/** Whether a visit is off every path: a model read on its own, or one reached from it. */
export const isOffPath = ({ relPath }: MapVisit): boolean => relPath[0] === OFF_PATH[0];

/** A node a layer narrows a visit with, and where it was written: the model's own default, a
 *  relation object under a default of a model above it on the path, or the path under `root`. */
export type LayerNode = { node: ModelNarrowing; place: 'default' | 'defaultRelation' | 'path' };

export const modelDefault = (
  narrowing: LensNarrowing,
  { mapName, modelName }: Omit<MapVisit, 'relPath'>,
): ModelNarrowing | undefined => own(own(narrowing.mapDefaults, mapName)?.models, modelName);

/** The node a relation path leads to from another, down their `relations`. */
export const nodeBelow = (
  node: ModelNarrowing | undefined,
  relPath: readonly string[],
): ModelNarrowing | undefined =>
  relPath.reduce<ModelNarrowing | undefined>((at, relation) => own(at?.relations, relation), node);

/** The nodes one layer applies at a visit, the most general first. */
export const layerNodes = (lens: Lens, narrowing: LensNarrowing, at: MapVisit): LayerNode[] => {
  const nodes: LayerNode[] = [];
  const add = (place: LayerNode['place'], node: ModelNarrowing | undefined): void => {
    if (node) nodes.push({ place, node });
  };
  if (isOffPath(at)) {
    add('default', modelDefault(narrowing, at));
    return nodes;
  }
  const above = visitsOnPath(lens, at.relPath).slice(0, -1);
  for (const [depth, visit] of above.entries())
    add('defaultRelation', nodeBelow(modelDefault(narrowing, visit), at.relPath.slice(depth)));
  add('default', modelDefault(narrowing, at));
  add('path', nodeBelow(narrowing.root, at.relPath));
  return nodes;
};
