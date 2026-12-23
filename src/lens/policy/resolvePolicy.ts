import { collectChain, getLensRoot, isLens } from '../chain.ts';
import type { Lens, LensNarrowing } from '../types.ts';
import { idOf } from './objectId.ts';
import type { DefaultTree, Policy } from './types.ts';

// Trees are kept on the first narrowing under a fingerprint of the base lens it stands on and its
// model defaults (and, per tree, of its spelled node's own turn-ons and omits): a narrowing edited
// or re-parented in place grows fresh trees. A field map edited in place is not seen.
const TREES = new WeakMap<
  LensNarrowing,
  { fingerprint: string; trees: Map<string, DefaultTree> }
>();
const treesFor = (lens: Lens, origin: LensNarrowing | undefined): Map<string, DefaultTree> => {
  if (!origin) return new Map();
  const fingerprint = JSON.stringify([
    idOf(origin.parent),
    idOf(lens.maps),
    lens.mapName,
    lens.model,
    origin.mapDefaults ?? null,
  ]);
  const kept = TREES.get(origin);
  if (kept?.fingerprint === fingerprint) return kept.trees;
  const trees = new Map<string, DefaultTree>();
  TREES.set(origin, { fingerprint, trees });
  return trees;
};

export const resolvePolicy = (lensOrNarrowing: Lens | LensNarrowing): Policy => {
  const lens = getLensRoot(lensOrNarrowing);
  const chain = isLens(lensOrNarrowing) ? [] : collectChain(lensOrNarrowing);
  return {
    lens,
    chain,
    origin: chain[0],
    memo: {
      trees: treesFor(lens, chain[0]),
      vetted: new Set(),
      effects: new Map(),
      places: new Map(),
      models: new Map(),
      refs: new Map(),
      compiles: new Map(),
    },
  };
};
