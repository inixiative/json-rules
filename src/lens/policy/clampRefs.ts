import type { MapVisit } from '../../fieldMap/walk.ts';
import { parseScopeRef } from '../../scope';
import { isLogicalNode, isRelationNode, valueRefs, visitCondition } from '../../traverse';
import type { Condition } from '../../types.ts';
import type { ValidationIssue } from '../../validation';
import { checkConditionAtVisit } from '../validateRuleInLens.ts';
import type { Policy } from './types.ts';

/**
 * What a later layer's clamp reads that its parent doesn't show, at the visit it applies to: the
 * one check validateNarrowing and every runtime posture make — the gate itself, over the parent's
 * surface (every hop and the column at its end).
 */
export const laterClampIssues = (
  condition: Condition,
  parent: Policy,
  at: MapVisit,
): ValidationIssue[] =>
  checkConditionAtVisit(condition, parent, at.mapName, at.modelName, at.relPath);

/** What a clamp reads past its own row: its first bare value ref (a root-row read), and its first
 *  scope ref — a field or a value ref — that climbs above its own row (`$$.` at its top, `$$$.`
 *  one array down, …); each null when there is none. */
export const clampRefs = (
  condition: Condition,
): { bare: string | null; escaping: string | null } => {
  let bare: string | null = null;
  let escaping: string | null = null;
  visitCondition<number>(
    condition,
    (node, depth) => {
      if (isLogicalNode(node)) return;
      const values = valueRefs(node);
      for (const ref of [...(typeof node.field === 'string' ? [node.field] : []), ...values]) {
        const scoped = parseScopeRef(ref);
        if (escaping === null && scoped && scoped.depth > depth) escaping = ref;
      }
      for (const ref of values) if (bare === null && !parseScopeRef(ref)) bare = ref;
      return isRelationNode(node) ? depth + 1 : undefined;
    },
    1,
  );
  return { bare, escaping };
};
