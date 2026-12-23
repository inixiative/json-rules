import { parseScopeRef } from '../../scope';
import { isLogicalNode, isRelationNode, valueRefs, visitCondition } from '../../traverse';
import type { Condition } from '../../types.ts';
import { escapingClampRef, type LensRefusal, misanchoredPath } from './refusals.ts';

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

/** Why a clamp can't stand where it is written: it reads a row other than its own. Only the root's
 *  `where` (`onRootRow`) stands on the root row, so only it may compare with a bare path. */
export const clampRefusal = (condition: Condition, onRootRow: boolean): LensRefusal | null => {
  const { bare, escaping } = clampRefs(condition);
  if (bare !== null && !onRootRow) return misanchoredPath(bare);
  return escaping === null ? null : escapingClampRef(escaping);
};
