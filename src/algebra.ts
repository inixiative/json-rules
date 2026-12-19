type NormalizeHooks<T> = {
  isAbsorber?: (arm: T) => boolean;
  isIdentity?: (arm: T) => boolean;
  sameKindChildren?: (arm: T) => readonly T[] | null;
  oppositeChildren?: (arm: T) => readonly T[] | null;
  keyOf?: (arm: T) => string | null;
};

/**
 * Shared boolean-group normalizer used by `traverse`, `simplify`, `toPrisma/logical`,
 * `toPrisma/foldRelations`, and `toSql/logical` (including `toSql/whereSql`). Flattens same-kind
 * groups, folds constants (identity / absorber), and optionally deduplicates structurally
 * identical arms and applies absorption (`A ∧ (A ∨ B) → A`).
 */
export function normalizeBooleanArms<T>(
  rawArms: readonly T[],
  hooks: NormalizeHooks<T> & { isAbsorber: (arm: T) => boolean },
): 'absorbed' | { arms: T[]; changed: boolean };
export function normalizeBooleanArms<T>(
  rawArms: readonly T[],
  hooks: Omit<NormalizeHooks<T>, 'isAbsorber'>,
): { arms: T[]; changed: boolean };
export function normalizeBooleanArms<T>(
  rawArms: readonly T[],
  hooks: NormalizeHooks<T>,
): 'absorbed' | { arms: T[]; changed: boolean } {
  const flat: T[] = [];
  const seen = hooks.keyOf ? new Set<string>() : null;
  let changed = false;

  const push = (arm: T): boolean => {
    if (hooks.isAbsorber?.(arm)) return true;
    if (hooks.isIdentity?.(arm)) {
      changed = true;
      return false;
    }
    const same = hooks.sameKindChildren?.(arm) ?? null;
    if (same !== null) {
      changed = true;
      for (const child of same) if (push(child)) return true;
      return false;
    }
    if (seen && hooks.keyOf) {
      const key = hooks.keyOf(arm);
      if (key !== null) {
        if (seen.has(key)) {
          changed = true;
          return false;
        }
        seen.add(key);
      }
    }
    flat.push(arm);
    return false;
  };

  for (const arm of rawArms) if (push(arm)) return 'absorbed';
  if (flat.length <= 1 || !hooks.oppositeChildren || !hooks.keyOf || !seen || seen.size === 0) {
    return { arms: flat, changed };
  }

  const kept = flat.filter((arm) => {
    const opposite = hooks.oppositeChildren?.(arm);
    const absorbed = opposite?.some((child) => {
      const childKey = hooks.keyOf?.(child) ?? null;
      return childKey !== null && seen.has(childKey);
    });
    if (absorbed) changed = true;
    return !absorbed;
  });
  return { arms: kept, changed };
}

/**
 * Fixed-point pruning of arms that test absence of a path guaranteed present by a sibling arm
 * under a conjunction:
 * - A direct absent arm beside a guaranteed-present sibling yields `'contradiction'`.
 * - Absent sub-arms inside plain disjunction (`OR` / `any`) arms drop out; if none remain, yields
 *   `'contradiction'`; otherwise rebuilds/flattens the surviving disjunction and repeats.
 */
export const pruneAbsentArms = <T>(
  initialArms: T[],
  hooks: {
    presentPathsOf: (arm: T) => Iterable<string>;
    absentPathOf: (arm: T) => string | null;
    disjunctsOf: (arm: T) => readonly T[] | null;
    conjunctsOf: (arm: T) => readonly T[];
    rebuildDisjunction: (arms: T[]) => T;
    rewriteArm?: (arm: T, presentPathCounts: ReadonlyMap<string, number>) => T | null;
  },
): { arms: T[]; changed: boolean; presentPathCounts: Map<string, number> } | 'contradiction' => {
  let arms = initialArms;
  let changed = false;
  let presentPathCounts = new Map<string, number>();
  for (let again = true; again; ) {
    again = false;
    presentPathCounts = new Map<string, number>();
    for (const arm of arms) {
      for (const path of hooks.presentPathsOf(arm)) {
        presentPathCounts.set(path, (presentPathCounts.get(path) ?? 0) + 1);
      }
    }
    if (presentPathCounts.size === 0) break;

    const next: T[] = [];
    for (const arm of arms) {
      const directAbsent = hooks.absentPathOf(arm);
      if (directAbsent !== null && presentPathCounts.has(directAbsent)) return 'contradiction';

      const rewritten = hooks.rewriteArm?.(arm, presentPathCounts) ?? null;
      if (rewritten !== null) {
        again = changed = true;
        next.push(rewritten);
        continue;
      }

      const disjuncts = hooks.disjunctsOf(arm);
      if (disjuncts !== null) {
        const kept = disjuncts.filter((sub) => {
          const path = hooks.absentPathOf(sub);
          return path === null || !presentPathCounts.has(path);
        });
        if (kept.length !== disjuncts.length) {
          if (kept.length === 0) return 'contradiction';
          again = changed = true;
          const rebuilt = hooks.rebuildDisjunction(kept);
          for (const child of hooks.conjunctsOf(rebuilt)) next.push(child);
          continue;
        }
      }
      next.push(arm);
    }
    arms = next;
  }
  return { arms, changed, presentPathCounts };
};
