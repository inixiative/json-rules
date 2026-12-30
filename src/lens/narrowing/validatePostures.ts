import { walkMaps } from '../../fieldMap/walk.ts';
import { ArrayOperator, Operator } from '../../operator';
import { formatPathSegments } from '../../scope';
import type { Condition } from '../../types.ts';
import { toLensSelectWith } from '../lensRows.ts';
import { narrowAt, narrowRuleWithPolicy } from '../narrowRule.ts';
import { isSubLens, type Policy, resolvedVisits, visitsOnSurface } from '../policy';
import { projectModelsWith } from '../projectModels.ts';
import { lensVisitWith } from '../projectPaths.ts';
import { type SourcePlan, sourcePlansWith } from '../sourceOptions.ts';
import { collectRefusals } from './collectRefusals.ts';
import type { CheckedLayer } from './types.ts';

/** The postures, run as the runtime runs them, for what they refuse: the projection by path and by
 *  model, the source plans, the fetch select, and a rule reaching each shown visit. Nothing
 *  compiles, so no binding, clock or literal is read. */
export const validatePostures = (layer: CheckedLayer): void => {
  const { composed } = layer;
  const sub = isSubLens(composed);
  // An ancestor's clamp is refused even at a visit this layer hides.
  collectRefusals(layer, () => resolvedVisits(layer.above));
  let plans: SourcePlan[] = [];
  if (!sub)
    collectRefusals(layer, () => {
      plans = sourcePlansWith(composed);
    });
  collectRefusals(layer, () => projectModelsWith(composed));
  // Planned once: the fetch select reads what the plans read.
  if (!sub) collectRefusals(layer, () => toLensSelectWith(composed, () => undefined, plans));
  else collectRefusals(layer, () => narrowRuleWithPolicy(true, composed));
  const anchorDepth = composed.anchor.relPath.length;
  for (const at of visitsOnSurface(composed)) {
    const localRelPath = at.relPath.slice(anchorDepth);
    collectRefusals(layer, () => lensVisitWith(composed, formatPathSegments(localRelPath)));
    collectRefusals(layer, () => narrowRuleReaching(composed, localRelPath));
  }
};

// A rule reaching a visit from the relation before it: the visit's clamps injected as a rule's are,
// re-rooted across a to-one relation, into the array condition across a to-many one.
const narrowRuleReaching = (composed: Policy, localRelPath: readonly string[]): void => {
  const { lens, anchor } = composed;
  const last = [...walkMaps(lens.maps, anchor, localRelPath)].at(-1);
  if (!last) return;
  const field = formatPathSegments([last.field]);
  const reach: Condition = last.entry?.isList
    ? { field, arrayOperator: ArrayOperator.any, condition: true }
    : { field, operator: Operator.exists };
  narrowAt(reach, composed, last.at);
};
