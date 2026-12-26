import type { Condition } from '../../types.ts';
import { validateRule } from '../../validation';
import { clampIssue } from '../policy';
import { checkConditionAtVisit } from '../validateRuleInLens.ts';
import { reportIssue } from './reportIssue.ts';
import type { CheckedLayer, CheckedNode } from './types.ts';
import { visitsToCheck } from './visitsToCheck.ts';

// A where filters incoming rows, so its refs must resolve on the parent surface at the visit it
// is anchored to — never against this layer's own picks/omits, and never against a re-anchored
// lens: the policy keeps its real root so a bare `path` ref (the root row) is gated at
// the lens anchor while `field` and `$.` refs are gated at the visit. In the first narrowing it
// may cross any relation; in a later layer only what the parent exposes.
export const validateWhere = (
  layer: CheckedLayer,
  checkedNode: CheckedNode,
  condition: Condition | undefined,
  path: string,
  onRootRow = false,
): void => {
  if (condition === undefined) return;
  for (const { path: key, code, message } of validateRule(condition).errors)
    if (code === 'unknown_key') reportIssue(layer, path, { code, message: `'${key}' ${message}` });
  const issue = clampIssue(condition, onRootRow);
  reportIssue(layer, path, issue);
  if (issue) return;
  // why: lens and source where clamps define the surface, not user rules.
  for (const at of visitsToCheck(layer, checkedNode))
    for (const { path: read, code, message } of checkConditionAtVisit(
      condition,
      layer.above,
      at,
      false,
    )) {
      // The gate's own code carries through: what is wrong, not only that something is.
      const named = message.startsWith(`'${read}'`) ? message : `'${read}' ${message}`;
      reportIssue(layer, path, { code, message: named });
    }
};
