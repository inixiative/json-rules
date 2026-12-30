import {
  anchorScope,
  type LensPathHop,
  type LensPathResolution,
  localRelPath,
  resolvePolicy,
  resolvePolicyPath,
} from './policy';
import type { Lens, LensNarrowing } from './types.ts';

export type { LensPathHop, LensPathResolution } from './policy';

const localizeHop = (anchorRelPath: readonly string[], hop: LensPathHop): LensPathHop => ({
  ...hop,
  relPath: [...localRelPath(anchorRelPath, hop.relPath)],
});

/**
 * Resolve one dotted path through a lens, hop by hop, verifying as it walks: every hop is checked
 * against the narrowing at that visit, so a field the narrowing hides is `hidden`, a field the
 * model lacks is `missing`, and a segment past a scalar is `pastScalar`. This is the walk
 * `validateRuleInLens` gates a rule's field with, exposed for consumers that resolve paths of their
 * own (template tokens, loop bindings, presence guards).
 */
export const walkLensPath = (
  lensOrNarrowing: Lens | LensNarrowing,
  path: string,
): LensPathResolution => {
  const policy = resolvePolicy(lensOrNarrowing);
  const { resolution } = resolvePolicyPath(policy, anchorScope(policy), path);
  const anchor = policy.anchor.relPath;
  if (anchor.length === 0) return resolution;
  const hops = resolution.hops.map((hop) => localizeHop(anchor, hop));
  return resolution.outcome === 'resolved'
    ? { ...resolution, hops, terminal: hops[hops.length - 1] }
    : { ...resolution, hops };
};
