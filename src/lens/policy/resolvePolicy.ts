import { collectChain, getLensRoot, isLens } from '../chain.ts';
import type { Lens, LensNarrowing } from '../types.ts';
import type { Policy } from './types.ts';

const menuOf = (lens: Lens): Policy => ({ lens, layer: null, visits: new Map() });

/** A narrowing read over the policy above it; `shapeOnly`: for what it shows alone. */
export const layerOver = (
  above: Policy,
  narrowing: LensNarrowing,
  { shapeOnly = false } = {},
): Policy => ({
  lens: above.lens,
  layer: {
    narrowing,
    above,
    index: above.layer ? above.layer.index + 1 : 0,
    shapeOnly,
    trees: new Map(),
  },
  visits: new Map(),
});

/** What a narrowing reads: what its parent shows, or the menu for the first one. */
export const policyAbove = ({ parent }: LensNarrowing): Policy =>
  isLens(parent) ? menuOf(parent) : resolvePolicy(parent);

/** What a reader of a lens sees: each layer over the one above, the first over the menu. A base
 *  lens alone reads as an empty narrowing of it: every column, no relation turned on. */
export const resolvePolicy = (lensOrNarrowing: Lens | LensNarrowing): Policy => {
  const layers = isLens(lensOrNarrowing)
    ? [{ parent: lensOrNarrowing }]
    : collectChain(lensOrNarrowing);
  return layers.reduce<Policy>(
    (above, narrowing) => layerOver(above, narrowing),
    menuOf(getLensRoot(lensOrNarrowing)),
  );
};
