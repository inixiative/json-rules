import { collectChain, getLensRoot, isLens } from '../chain.ts';
import type { Lens, LensNarrowing } from '../types.ts';
import type { Policy } from './types.ts';

type PolicyOptions = Partial<Pick<Policy, 'shapeOnly'>>;

const menuOf = (lens: Lens, { shapeOnly = false }: PolicyOptions): Policy => ({
  lens,
  layer: null,
  shapeOnly,
  visits: new Map(),
});

/** A narrowing read over the policy above it. */
export const layerOver = (above: Policy, narrowing: LensNarrowing): Policy => ({
  ...above,
  layer: {
    narrowing,
    above,
    index: above.layer ? above.layer.index + 1 : 0,
    trees: new Map(),
  },
  visits: new Map(),
});

/** What a narrowing reads: what its parent shows, or the menu for the first one. */
export const policyAbove = ({ parent }: LensNarrowing, options: PolicyOptions = {}): Policy =>
  isLens(parent) ? menuOf(parent, options) : resolvePolicy(parent, options);

/** What a reader of a lens sees: each layer over the one above, the first over the menu. A base
 *  lens alone reads as an empty narrowing of it: every column, no relation turned on. */
export const resolvePolicy = (
  lensOrNarrowing: Lens | LensNarrowing,
  options: PolicyOptions = {},
): Policy => {
  const layers = isLens(lensOrNarrowing)
    ? [{ parent: lensOrNarrowing }]
    : collectChain(lensOrNarrowing);
  return layers.reduce(layerOver, menuOf(getLensRoot(lensOrNarrowing), options));
};
