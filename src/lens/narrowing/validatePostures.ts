import { type MapVisit, walkMaps } from '../../fieldMap/walk.ts';
import { ArrayOperator, Operator } from '../../operator';
import { formatPathSegments } from '../../scope';
import type { Condition } from '../../types.ts';
import { toLensSelectWith } from '../lensRows.ts';
import { narrowAt } from '../narrowRule.ts';
import { anchorVisit, type Policy, resolvedVisits, visitsOnSurface } from '../policy';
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
  // An ancestor's clamp is refused even at a visit this layer hides.
  collectRefusals(layer, () => resolvedVisits(layer.above));
  let plans: SourcePlan[] = [];
  collectRefusals(layer, () => {
    plans = sourcePlansWith(composed);
  });
  collectRefusals(layer, () => projectModelsWith(composed));
  // Planned once: the fetch select reads what the plans read.
  collectRefusals(layer, () => toLensSelectWith(composed, () => undefined, plans));
  for (const at of visitsOnSurface(composed)) {
    collectRefusals(layer, () => lensVisitWith(composed, formatPathSegments(at.relPath)));
    collectRefusals(layer, () => narrowRuleReaching(composed, at));
  }
};

// A rule reaching a visit from the relation before it: the visit's clamps injected as a rule's are,
// re-rooted across a to-one relation, into the array condition across a to-many one.
const narrowRuleReaching = (composed: Policy, { relPath }: MapVisit): void => {
  const { lens } = composed;
  const last = [...walkMaps(lens.maps, anchorVisit(lens), relPath)].at(-1);
  if (!last) return;
  const field = formatPathSegments([last.field]);
  const reach: Condition = last.entry?.isList
    ? { field, arrayOperator: ArrayOperator.any, condition: true }
    : { field, operator: Operator.exists };
  narrowAt(reach, composed, last.at);
};
