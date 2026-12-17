/** Shared algebraic utilities used by `simplifyCondition` and `foldRelationFilters`. */

export type ScalarMembershipKind = 'string' | 'number';
export type ScalarMembershipLiteral = string | number;

/** Classify a primitive value eligible for `equals`/`in` membership merging (strings and finite
 *  numbers — booleans are excluded because Prisma's `BoolFilter` has no `in`/`notIn`). */
export const scalarMembershipKind = (value: unknown): ScalarMembershipKind | null => {
  if (typeof value === 'string') return 'string';
  if (typeof value === 'number' && Number.isFinite(value)) return 'number';
  return null;
};

export const normalizeScalarValue = (value: ScalarMembershipLiteral): ScalarMembershipLiteral =>
  typeof value === 'number' && Object.is(value, -0) ? 0 : value;

/** Deduplicate and union scalar values in first-seen order (case-insensitively when requested). */
export const unionScalarValues = (
  groups: readonly (readonly ScalarMembershipLiteral[])[],
  caseInsensitive: boolean,
): ScalarMembershipLiteral[] => {
  const seen = new Set<ScalarMembershipLiteral>();
  const merged: ScalarMembershipLiteral[] = [];
  for (const values of groups) {
    for (const v of values) {
      const k = caseInsensitive && typeof v === 'string' ? v.toLowerCase() : v;
      if (!seen.has(k)) {
        seen.add(k);
        merged.push(v);
      }
    }
  }
  return merged;
};

/**
 * Extract the most frequent common conjunct across disjunction arms:
 * `(X ∧ A) ∨ (X ∧ B) → X ∧ (A ∨ B)`.
 * Returns the updated arm list (strictly shorter than `arms`) or `null` when no conjunct repeats.
 */
export const factorCommonConjuncts = <T>(
  arms: readonly T[],
  ops: {
    conjunctsOf: (arm: T) => readonly T[];
    keyOf: (node: T) => string | null;
    combine: (factor: T, residuals: T[]) => T;
    allOf: (conjuncts: T[]) => T;
    identity: () => T;
  },
): T[] | null => {
  type ArmEntry = {
    arm: T;
    conjuncts: { node: T; key: string | null }[];
    keySet: Set<string>;
  };

  const entries: ArmEntry[] = arms.map((arm) => {
    const list = ops.conjunctsOf(arm);
    const keySet = new Set<string>();
    const conjuncts = list.map((node) => {
      const key = ops.keyOf(node);
      if (key !== null) keySet.add(key);
      return { node, key };
    });
    return { arm, conjuncts, keySet };
  });

  const counts = new Map<string, { node: T; count: number }>();
  for (const entry of entries) {
    const countedInArm = new Set<string>();
    for (const { node, key } of entry.conjuncts) {
      if (key === null || countedInArm.has(key)) continue;
      countedInArm.add(key);
      const existing = counts.get(key);
      if (existing) existing.count += 1;
      else counts.set(key, { node, count: 1 });
    }
  }

  let bestKey: string | null = null;
  let bestCount = 1;
  let bestNode: T | undefined;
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

  const residuals: T[] = [];
  const rest: T[] = [];
  let firstIndex = -1;
  for (const entry of entries) {
    if (entry.keySet.has(bestKey)) {
      if (firstIndex === -1) firstIndex = rest.length;
      const remaining = entry.conjuncts.filter((c) => c.key !== bestKey).map((c) => c.node);
      residuals.push(remaining.length === 0 ? ops.identity() : ops.allOf(remaining));
    } else {
      rest.push(entry.arm);
    }
  }

  const combined = ops.combine(bestNode, residuals);
  rest.splice(firstIndex, 0, combined);
  return rest;
};
