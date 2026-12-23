import { modelOf, own, separatedKey } from '@inixiative/field-map';
import { type MapVisit, visitBelow } from '../../fieldMap/walk.ts';
import type { Lens, LensNarrowing } from '../types.ts';
import { layerNodes, modelDefault, nodeOnPath } from './layerNodes.ts';
import { visitsOnPath } from './relationHops.ts';
import type { DefaultTree, PolicyLayer } from './types.ts';

/**
 * The relations the first narrowing turns on at a visit: those its path spells there, and those its
 * model defaults turn on. The defaults grow a tree under each spelled node (the anchor, or a path
 * spelled under `root`), breadth-first: each model at most once, at its nearest reach, ties to the
 * earlier parent and then the relation declared first, and never one already on the spelled path.
 * Off every path no tree grows: a model's own default turns on the relations it names.
 */
export const turnedOnRelations = (
  lens: Lens,
  { narrowing, trees }: PolicyLayer,
  at: MapVisit,
): readonly string[] => {
  const visits = visitsOnPath(lens, at.relPath);
  const isOffPath = visits.length <= at.relPath.length;
  if (isOffPath) return Object.keys(modelDefault(narrowing, at)?.relations ?? {});
  let depth = at.relPath.length;
  while (depth > 0 && !nodeOnPath(narrowing.root, at.relPath.slice(0, depth))) depth--;
  const treeKey = separatedKey(...at.relPath.slice(0, depth));
  const tree = trees.get(treeKey) ?? plantTree(visits.slice(0, depth + 1));
  trees.set(treeKey, tree);
  return [...spelledRelations(narrowing, at), ...treeRelations(lens, narrowing, tree, at)];
};

const spelledRelations = ({ root }: LensNarrowing, { relPath }: MapVisit): string[] =>
  Object.keys(nodeOnPath(root, relPath)?.relations ?? {});

const modelKey = ({ mapName, modelName }: MapVisit): string => separatedKey(mapName, modelName);

const plantTree = (spelledVisits: readonly MapVisit[]): DefaultTree => ({
  edges: new Map(),
  entered: new Set(spelledVisits.map(modelKey)),
  queue: spelledVisits.slice(-1),
});

// The relations a tree crosses at a visit, grown no deeper than it.
const treeRelations = (
  lens: Lens,
  narrowing: LensNarrowing,
  tree: DefaultTree,
  at: MapVisit,
): readonly string[] => {
  const visitKey = separatedKey(...at.relPath);
  while (!tree.edges.has(visitKey) && tree.queue[0]?.relPath.length <= at.relPath.length)
    growTree(lens, narrowing, tree);
  return tree.edges.get(visitKey) ?? [];
};

// Reads the next visit of a tree: the relations its model defaults turn on, less those the layer
// omits there, those a path spells (the spelled path follows them) and those to a model already in.
const growTree = (lens: Lens, narrowing: LensNarrowing, tree: DefaultTree): void => {
  const at = tree.queue.shift() as MapVisit;
  const nodes = layerNodes(lens, narrowing, at);
  const defaults = nodes.filter(({ place }) => place !== 'path');
  const turnedOn = new Set(defaults.flatMap(({ node }) => Object.keys(node.relations ?? {})));
  const omitted = nodes.flatMap(({ node }) => node.omits ?? []);
  const notCrossed = new Set([...spelledRelations(narrowing, at), ...omitted]);
  const crossed: string[] = [];
  const fields = modelOf(own(lens.maps, at.mapName), at.modelName)?.fields ?? {};
  for (const [relation, entry] of Object.entries(fields)) {
    if (!turnedOn.has(relation) || notCrossed.has(relation)) continue;
    const next = visitBelow(at, relation, entry);
    if (!next || !modelOf(own(lens.maps, next.mapName), next.modelName)) continue;
    if (tree.entered.has(modelKey(next))) continue;
    tree.entered.add(modelKey(next));
    tree.queue.push(next);
    crossed.push(relation);
  }
  tree.edges.set(separatedKey(...at.relPath), crossed);
};
