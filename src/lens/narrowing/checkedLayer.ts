import { collectChain } from '../chain.ts';
import { policyAbove, policyBelow } from '../policy';
import type { LensNarrowing } from '../types.ts';
import type { CheckedLayer } from './types.ts';

/** A layer as its check starts: read against its parent, nothing reported yet. */
export const checkedLayer = (narrowing: LensNarrowing): CheckedLayer => {
  const ancestors = collectChain(narrowing).slice(0, -1);
  const above = policyAbove(narrowing);
  return {
    narrowing,
    ancestors,
    isFirst: ancestors.length === 0,
    above,
    composed: policyBelow(above, narrowing),
    errors: [],
    refusals: [],
  };
};
