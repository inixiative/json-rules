import { parseScopeRef } from '../../scope';
import { isLogicalNode, isRelationNode, valueRefs, visitCondition } from '../../traverse';
import type { Condition } from '../../types.ts';
import { LensRefusal } from './lensRefusal.ts';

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
      const refs = typeof node.field === 'string' ? [node.field, ...values] : values;
      escaping ??= refs.find((ref) => (parseScopeRef(ref)?.depth ?? 0) > depth) ?? null;
      bare ??= values.find((ref) => !parseScopeRef(ref)) ?? null;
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
  if (bare !== null && !onRootRow)
    return new LensRefusal(
      `a bare path ('${bare}') reads the root row, which a clamp at a relation visit or a model default doesn't stand on: use a literal, a bind, or a \`$\` scope ref`,
      'invalid_value_source',
    );
  if (escaping !== null)
    return new LensRefusal(
      `the scope ref '${escaping}' climbs out of the clamp: a clamp reads its own row ('$.'), literals and binds`,
      'scope_out_of_bounds',
    );
  return null;
};
