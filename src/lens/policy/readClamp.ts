import type { MapVisit } from '../../fieldMap/walk.ts';
import type { Condition } from '../../types.ts';
import { narrowAt } from '../narrowRule.ts';
import { checkConditionAtVisit } from '../validateRuleInLens.ts';
import { clampIssue } from './clampRefs.ts';
import { LensRefusal } from './lensRefusal.ts';
import type { LayeredWhere, PolicyLayer } from './types.ts';

/**
 * A layer's own condition as it reads at a visit: through the layers above, so every relation it
 * crosses carries their clamps, as a rule's do. One that reads what they don't show, or a row other
 * than its own, is refused. The first narrowing's may read all the maps declare, clamped by nothing.
 */
export const readClamp = (
  where: Condition,
  { above, index }: PolicyLayer,
  at: MapVisit,
  onRootRow = false,
): LayeredWhere => {
  const issue = clampIssue(where, onRootRow);
  if (issue) throw new LensRefusal(issue.message, issue.code);
  if (index === 0) return { where, narrowed: where, layerIndex: index };
  const [unshown] = checkConditionAtVisit(where, above, at);
  if (unshown)
    throw new LensRefusal(
      `a later layer's clamp reads what its parent does not show: '${unshown.path}' ${unshown.message}`,
      unshown.code,
    );
  return { where, narrowed: narrowAt(where, above, at), layerIndex: index };
};
