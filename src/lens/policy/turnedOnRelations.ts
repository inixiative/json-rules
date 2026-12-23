import { modelOf, own, separatedKey } from '@inixiative/field-map';
import { type MapVisit, relationTargetOf } from '../../fieldMap/walk.ts';
import type { Lens, LensNarrowing } from '../types.ts';
import { isOffPath, layerNodes, modelDefault, nodeBelow } from './layerNodes.ts';
import { visitsOnPath } from './relationHops.ts';
import type { DefaultTree, PolicyLayer } from './types.ts';

const modelKey = ({ mapName, modelName }: Omit<MapVisit, 'relPath'>): string =>
  separatedKey(mapName, modelName);

const plantTree = (lens: Lens, spelledPath: readonly string[]): DefaultTree => {
  const spelled = visitsOnPath(lens, spelledPath);
  return {
    edges: new Map(),
    entered: new Set(spelled.map(modelKey)),
    queue: spelled.slice(-1),
  };
};

// Reads the next visit of a tree: the relations its model defaults turn on, less those the layer
// omits there, those a path spells (the spelled path follows them) and those to a model already in.
const growTree = (lens: Lens, narrowing: LensNarrowing, tree: DefaultTree): void => {
  const at = tree.queue.shift() as MapVisit;
  const nodes = layerNodes(lens, narrowing, at);
  const relationsIn = (path: boolean) =>
    new Set(
      nodes
        .filter(({ place }) => (place === 'path') === path)
        .flatMap(({ node }) => Object.keys(node.relations ?? {})),
    );
  const turnedOn = relationsIn(false);
  const spelled = relationsIn(true);
  const omitted = new Set(nodes.flatMap(({ node }) => node.omits ?? []));
  const crossed: string[] = [];
  const fields = modelOf(own(lens.maps, at.mapName), at.modelName)?.fields ?? {};
  for (const [relation, entry] of Object.entries(fields)) {
    if (!turnedOn.has(relation) || spelled.has(relation) || omitted.has(relation)) continue;
    const target = relationTargetOf(entry, at.mapName);
    if (!target || !modelOf(own(lens.maps, target.mapName), target.modelName)) continue;
    if (tree.entered.has(modelKey(target))) continue;
    tree.entered.add(modelKey(target));
    tree.queue.push({ ...target, relPath: [...at.relPath, relation] });
    crossed.push(relation);
  }
  tree.edges.set(separatedKey(...at.relPath), crossed);
};

/**
 * The relations model defaults turn on at a visit below a spelled node (the anchor, or a path
 * spelled under `root`). They grow a tree under each, breadth-first: each model at most once — at
 * its nearest reach, ties to the earlier parent and then the relation declared first — and never
 * one already on the spelled path. It grows no deeper than the visit asked for.
 */
const treeRelations = (
  lens: Lens,
  { narrowing, trees }: PolicyLayer,
  spelledPath: readonly string[],
  at: MapVisit,
): readonly string[] => {
  const treeKey = separatedKey(...spelledPath);
  const tree = trees.get(treeKey) ?? plantTree(lens, spelledPath);
  trees.set(treeKey, tree);
  const visitKey = separatedKey(...at.relPath);
  while (!tree.edges.has(visitKey) && tree.queue[0]?.relPath.length <= at.relPath.length)
    growTree(lens, narrowing, tree);
  return tree.edges.get(visitKey) ?? [];
};

/** The relations the first narrowing turns on at a visit: those its path spells there, and those
 *  its model defaults turn on below the nearest spelled node. Off every path no tree grows: a
 *  model's own default turns on the relations it names. */
export const turnedOnRelations = (
  lens: Lens,
  layer: PolicyLayer,
  at: MapVisit,
): readonly string[] => {
  if (isOffPath(at)) return Object.keys(modelDefault(layer.narrowing, at)?.relations ?? {});
  const { root } = layer.narrowing;
  let depth = at.relPath.length;
  while (depth > 0 && !nodeBelow(root, at.relPath.slice(0, depth))) depth--;
  const spelledHere = depth === at.relPath.length ? nodeBelow(root, at.relPath)?.relations : {};
  return [
    ...Object.keys(spelledHere ?? {}),
    ...treeRelations(lens, layer, at.relPath.slice(0, depth), at),
  ];
};
