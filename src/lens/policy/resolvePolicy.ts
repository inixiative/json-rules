import { collectChain, getLensRoot, isLens } from '../chain.ts';
import type { Lens, LensNarrowing } from '../types.ts';
import type { Policy } from './types.ts';

export const resolvePolicy = (lensOrNarrowing: Lens | LensNarrowing): Policy => {
  const lens = getLensRoot(lensOrNarrowing);
  const chain = isLens(lensOrNarrowing) ? [] : collectChain(lensOrNarrowing);
  return {
    lens,
    chain,
    origin: chain[0],
    memo: {
      trees: new Map(),
      vetted: new Set(),
      effects: new Map(),
      places: new Map(),
      models: new Map(),
      refs: new Map(),
      compiles: new Map(),
    },
  };
};
