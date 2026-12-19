import { canonicalKey, isPlainGroup } from '../traverse';
import type { Condition } from '../types';
import type { SimplifyContext } from './edits';

/** Factor the highest-frequency shared conjunct out of an `any`: `(X ∧ A) ∨ (X ∧ B) → X ∧ (A ∨ B)`. */
export const factorAnyConjuncts = (arms: Condition[], ctx: SimplifyContext): Condition[] | null => {
  const counts = new Map<string, { node: Condition; count: number }>();
  const entries = arms.map((arm) => {
    const armConjuncts = isPlainGroup(arm, 'all') ? arm.all : [arm];
    const keySet = new Set<string>();
    const conjuncts = armConjuncts.map((node) => {
      const key = canonicalKey(node, ctx.keyCache);
      if (key !== null && !keySet.has(key)) {
        keySet.add(key);
        const current = counts.get(key);
        if (current) current.count += 1;
        else counts.set(key, { node, count: 1 });
      }
      return { node, key };
    });
    return { arm, conjuncts, keySet };
  });

  let bestKey: string | null = null;
  let bestCount = 1;
  let bestNode: Condition | undefined;
  for (const [key, { node, count }] of counts) {
    if (
      count > bestCount ||
      (count === bestCount && bestKey !== null && key.length > bestKey.length)
    ) {
      bestKey = key;
      bestCount = count;
      bestNode = node;
    }
  }
  if (bestKey === null || bestNode === undefined) return null;

  const residuals: Condition[] = [];
  const rest: Condition[] = [];
  let insertAt = -1;
  for (const entry of entries) {
    if (entry.keySet.has(bestKey)) {
      if (insertAt === -1) insertAt = rest.length;
      const remaining = entry.conjuncts
        .filter((child) => child.key !== bestKey)
        .map((child) => child.node);
      residuals.push(remaining.length === 0 ? true : ctx.all(remaining));
    } else {
      rest.push(entry.arm);
    }
  }
  rest.splice(insertAt, 0, ctx.all([bestNode, ctx.any(residuals)]));
  return rest;
};
