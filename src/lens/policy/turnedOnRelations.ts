import { KEY_SEPARATOR, modelOf, own, separatedKey } from '@inixiative/field-map';
import { type MapVisit, relationTargetOf } from '../../fieldMap/walk.ts';
import type { Lens, LensNarrowing } from '../types.ts';
import { follow, layerNodes, visitTrail } from './layerNodes.ts';
import type { DefaultTree, Policy } from './types.ts';

/**
 * The tree the first narrowing's model defaults grow under a spelled node: breadth-first, each
 * model at most once — at its nearest reach, ties to the earlier parent and then the relation
 * declared first — never one already on the spelled path. Its own `omits` cut an edge; a relation
 * the spelled node spells is not a tree edge (the spelled path follows it). Computed once per
 * spelled node and API call.
 */
const defaultTree = (
  lens: Lens,
  origin: LensNarrowing,
  spelled: MapVisit,
  byNode: Map<string, DefaultTree>,
): DefaultTree => {
  const node = follow(origin.root, spelled.relPath);
  const key = [
    separatedKey(...spelled.relPath),
    separatedKey(...Object.keys(node?.relations ?? {})),
    separatedKey(...(node?.omits ?? [])),
  ].join(`${KEY_SEPARATOR}${KEY_SEPARATOR}`);
  const cached = byNode.get(key);
  if (cached) return cached;
  const tree: DefaultTree = new Map();
  const policy: Policy = { lens, chain: [origin], origin };
  const trail = visitTrail(policy, spelled) ?? [spelled];
  const seen = new Set(trail.map((visit) => `${visit.mapName}:${visit.modelName}`));
  const queue: { at: MapVisit; below: string[] }[] = [{ at: spelled, below: [] }];
  while (queue.length > 0) {
    const { at, below } = queue.shift() as (typeof queue)[number];
    const fields = modelOf(own(lens.maps, at.mapName), at.modelName)?.fields ?? {};
    const { defaults, path } = layerNodes(origin, at, visitTrail(policy, at));
    const turnedOn = new Set(defaults.flatMap((node) => Object.keys(node.relations ?? {})));
    const omitted = new Set(
      [...defaults, ...(path ? [path] : [])].flatMap((node) => node.omits ?? []),
    );
    const crossed: string[] = [];
    for (const [relation, entry] of Object.entries(fields)) {
      if (!turnedOn.has(relation) || omitted.has(relation)) continue;
      if (path?.relations !== undefined && Object.hasOwn(path.relations, relation)) continue;
      const target = relationTargetOf(entry, at.mapName);
      if (!target || !modelOf(own(lens.maps, target.mapName), target.modelName)) continue;
      const model = `${target.mapName}:${target.modelName}`;
      if (seen.has(model)) continue;
      seen.add(model);
      crossed.push(relation);
      queue.push({
        at: { ...target, relPath: [...at.relPath, relation] },
        below: [...below, relation],
      });
    }
    tree.set(below.join('.'), crossed);
  }
  byNode.set(key, tree);
  return tree;
};

/** The relations the first narrowing turns on at a visit: those its path spells there, and the
 *  default-tree edges below the nearest spelled node. */
export const turnedOnAt = (
  policy: Policy,
  origin: LensNarrowing,
  at: MapVisit,
  trail: readonly MapVisit[] | null,
): string[] => {
  // Off the anchor's paths (a model's own visit), its defaults' relations — no tree applies.
  if (!trail)
    return layerNodes(origin, at, null).defaults.flatMap((node) =>
      Object.keys(node.relations ?? {}),
    );
  let spelledDepth = at.relPath.length;
  while (spelledDepth > 0 && follow(origin.root, at.relPath.slice(0, spelledDepth)) === undefined)
    spelledDepth--;
  const spelledAt = { ...trail[spelledDepth], relPath: at.relPath.slice(0, spelledDepth) };
  const tree = defaultTree(policy.lens, origin, spelledAt, policy.memo?.trees ?? new Map());
  const below = tree.get(at.relPath.slice(spelledDepth).join('.')) ?? [];
  const spelled =
    spelledDepth === at.relPath.length
      ? Object.keys(follow(origin.root, at.relPath)?.relations ?? {})
      : [];
  return [...spelled, ...below];
};
