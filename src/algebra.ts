/** Shared AST-agnostic algebraic utilities used by `traverse`, `simplifyCondition`, and `toPrisma`. */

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

/** Intersect scalar/boolean value sets in first-seen order (`[]` signals contradiction). */
export const intersectScalarValues = <T extends ScalarMembershipLiteral | boolean>(
  groups: readonly (readonly T[])[],
  caseInsensitive: boolean,
): T[] => {
  if (groups.length === 0) return [];
  const membershipKey = (v: T): T =>
    caseInsensitive && typeof v === 'string' ? (v.toLowerCase() as T) : v;
  let common = new Map<T, T>();
  for (const v of groups[0]) {
    const k = membershipKey(v);
    if (!common.has(k)) common.set(k, v);
  }
  for (let i = 1; i < groups.length; i++) {
    const allowed = new Set(groups[i].map(membershipKey));
    const next = new Map<T, T>();
    for (const [k, v] of common) if (allowed.has(k)) next.set(k, v);
    common = next;
    if (common.size === 0) return [];
  }
  return [...common.values()];
};

/** True when string value sets have no overlap even after lowercasing (safe on CI collations). */
export const disjointCaseInsensitive = (groups: readonly (readonly string[])[]): boolean =>
  intersectScalarValues(groups, true).length === 0;

/**
 * Flatten same-kind groups, fold constants (identity / absorber), deduplicate structurally
 * identical arms in first-seen order, and optionally apply boolean absorption
 * (`A ∧ (A ∨ B) → A`, `A ∨ (A ∧ B) → A`).
 * Returns `'absorbed'` when any arm is the group's absorber, or `{ arms, changed }`.
 */
export const normalizeBooleanArms = <T>(
  rawArms: readonly T[],
  ops: {
    isAbsorber: (arm: T) => boolean;
    isIdentity: (arm: T) => boolean;
    sameKindChildren: (arm: T) => readonly T[] | null;
    oppositeChildren?: (arm: T) => readonly T[] | null;
    keyOf: (arm: T) => string | null;
  },
): 'absorbed' | { arms: T[]; changed: boolean } => {
  const flat: T[] = [];
  const seen = new Set<string>();
  let changed = false;

  const push = (arm: T): boolean => {
    if (ops.isAbsorber(arm)) return true;
    if (ops.isIdentity(arm)) {
      changed = true;
      return false;
    }
    const same = ops.sameKindChildren(arm);
    if (same !== null) {
      changed = true;
      for (const child of same) if (push(child)) return true;
      return false;
    }
    const key = ops.keyOf(arm);
    if (key === null) {
      flat.push(arm);
      return false;
    }
    if (seen.has(key)) {
      changed = true;
      return false;
    }
    seen.add(key);
    flat.push(arm);
    return false;
  };

  for (const arm of rawArms) if (push(arm)) return 'absorbed';
  if (flat.length <= 1 || !ops.oppositeChildren || seen.size === 0) return { arms: flat, changed };

  const kept: T[] = [];
  for (const arm of flat) {
    const opp = ops.oppositeChildren(arm);
    if (
      opp?.some((child) => {
        const k = ops.keyOf(child);
        return k !== null && seen.has(k);
      })
    ) {
      changed = true;
      continue;
    }
    kept.push(arm);
  }
  return { arms: kept, changed };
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
