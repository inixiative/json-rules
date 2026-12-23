import type { MapVisit } from '../../fieldMap/walk.ts';
import type { Condition } from '../../types.ts';
import { type ValidationIssue, validateRule } from '../../validation';
import { clampIssue, type Policy } from '../policy';
import { checkConditionAtVisit } from '../validateRuleInLens.ts';

// A where filters incoming rows, so its refs must resolve on the parent surface at the visit it
// is anchored to — never against this layer's own picks/omits, and never against a re-anchored
// lens: the policy keeps its real root so a bare `path` ref (the root row) is gated at
// the lens anchor while `field` and `$.` refs are gated at the visit. In the first narrowing it
// may cross any relation; in a later layer only what the parent exposes.
export const validateWhere = (
  condition: Condition | undefined,
  above: Policy,
  visits: readonly MapVisit[],
  position: string,
  errors: ValidationIssue[],
): void => {
  if (condition === undefined) return;
  for (const { path, code, message } of validateRule(condition).errors)
    if (code === 'unknown_key')
      errors.push({ path: position, code, message: `'${path}' ${message}` });
  // Only the root's own where stands on the root row.
  const issue = clampIssue(condition, position === 'root.where');
  if (issue) {
    errors.push({ path: position, ...issue });
    return;
  }
  const seen = new Set<string>();
  for (const at of visits) {
    for (const v of checkConditionAtVisit(condition, above, at)) {
      // The gate's own code carries through: what is wrong, not only that something is.
      const message = v.message.startsWith(`'${v.path}'`) ? v.message : `'${v.path}' ${v.message}`;
      if (seen.has(message)) continue;
      seen.add(message);
      errors.push({ path: position, code: v.code, message });
    }
  }
};
