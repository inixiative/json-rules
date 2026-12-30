import type { MapVisit } from '../../fieldMap/walk.ts';
import { collectChain, getLensRoot, isLens } from '../chain.ts';
import type { Lens, LensNarrowing } from '../types.ts';
import { LensRefusal } from './lensRefusal.ts';
import { anchorVisit } from './relationHops.ts';
import { resolveSubLensLayer } from './subLensAnchor.ts';
import type { Policy, PolicyLayer } from './types.ts';

const policyOf = (lens: Lens, anchor: MapVisit, layer: PolicyLayer | null): Policy => ({
  lens,
  anchor,
  layer,
  surfaces: new Map(),
  effects: new Map(),
});

const menuOf = (lens: Lens): Policy => policyOf(lens, anchorVisit(lens), null);

/** The policy one more layer down: a narrowing, reading what the policy above it shows. */
export const policyBelow = (above: Policy, narrowing: LensNarrowing): Policy => {
  if (narrowing.at !== undefined) {
    // A sub-lens directly over a base lens reads what the base lens shows (no relations on), never
    // the raw menu — matching `resolvePolicy(base)` and `subLens(base, ...)`.
    const parent = above.layer === null ? policyBelow(above, { parent: above.lens }) : above;
    const resolved = resolveSubLensLayer(parent, narrowing);
    if ('issue' in resolved) throw new LensRefusal(resolved.issue.message, resolved.issue.code);
    return policyOf(parent.lens, resolved.anchor, {
      narrowing,
      above: parent,
      index: parent.layer ? parent.layer.index + 1 : 0,
      trees: new Map(),
    });
  }
  return policyOf(above.lens, above.anchor, {
    narrowing,
    above,
    index: above.layer ? above.layer.index + 1 : 0,
    trees: new Map(),
  });
};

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
