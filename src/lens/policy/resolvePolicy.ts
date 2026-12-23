import { collectChain, getLensRoot, isLens } from '../chain.ts';
import type { Lens, LensNarrowing } from '../types.ts';
import type { Policy, PolicyLayer } from './types.ts';

const policyOf = (lens: Lens, layer: PolicyLayer | null): Policy => ({
  lens,
  layer,
  surfaces: new Map(),
  effects: new Map(),
});

const menuOf = (lens: Lens): Policy => policyOf(lens, null);

/** The policy one more layer down: a narrowing, reading what the policy above it shows. */
export const policyBelow = (above: Policy, narrowing: LensNarrowing): Policy =>
  policyOf(above.lens, {
    narrowing,
    above,
    index: above.layer ? above.layer.index + 1 : 0,
    trees: new Map(),
  });

/** What a narrowing reads: what its parent shows, or the menu for the first one. */
export const policyAbove = ({ parent }: LensNarrowing): Policy =>
  isLens(parent) ? menuOf(parent) : resolvePolicy(parent);

/** What a reader of a lens sees: the menu, then each layer below the one above it. A base lens
 *  alone reads as an empty narrowing of it: every column, no relation turned on. */
export const resolvePolicy = (lensOrNarrowing: Lens | LensNarrowing): Policy => {
  const layers = isLens(lensOrNarrowing)
    ? [{ parent: lensOrNarrowing }]
    : collectChain(lensOrNarrowing);
  return layers.reduce(policyBelow, menuOf(getLensRoot(lensOrNarrowing)));
};
