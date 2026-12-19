/**
 * Shared boolean-group normalizer used by `traverse`, `simplify`, `toPrisma/logical`,
 * `toPrisma/foldRelations`, and `toSql/logical` (including `toSql/whereSql`). Flattens same-kind
 * groups, folds constants (identity / absorber), and optionally deduplicates structurally
 * identical arms and applies absorption (`A ∧ (A ∨ B) → A`).
 */
export const normalizeBooleanArms = <T>(
  rawArms: readonly T[],
  hooks: {
    isAbsorber: (arm: T) => boolean;
    isIdentity: (arm: T) => boolean;
    sameKindChildren: (arm: T) => readonly T[] | null;
    oppositeChildren?: (arm: T) => readonly T[] | null;
    keyOf?: (arm: T) => string | null;
  },
): 'absorbed' | { arms: T[]; changed: boolean } => {
  const flat: T[] = [];
  const seen = hooks.keyOf ? new Set<string>() : null;
  let changed = false;

  const push = (arm: T): boolean => {
    if (hooks.isAbsorber(arm)) return true;
    if (hooks.isIdentity(arm)) {
      changed = true;
      return false;
    }
    const same = hooks.sameKindChildren(arm);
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
};
