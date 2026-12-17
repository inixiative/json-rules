import { fieldOf } from '@inixiative/field-map';
import { factorCommonConjuncts, normalizeBooleanArms } from '../algebra';
import { engineGlobals, type PrismaProvider } from '../engineGlobals';
import type { LensFieldMap } from '../fieldMap/types';
import { canonicalKey } from '../traverse';
import {
  andWhere,
  foldNotWhere,
  isMatchAll,
  isMatchNothing,
  isPlainWhereGroup,
  matchAll,
  matchNothing,
  orWhere,
} from './logical';
import { foldAndScalars, foldOrScalars, pruneDeadScalarNulls } from './scalarFold';
import type { PrismaWhere } from './types';
import {
  absentPath,
  asToManyOp,
  asToOneFilter,
  conjunctsOf,
  isObject,
  requiredPaths,
  TO_MANY_FILTER_KEYS,
  type ToOneFilter,
  toOneTarget,
  wrapToOne,
} from './wherePredicates';

type FoldContext = {
  map: LensFieldMap;
  provider: PrismaProvider | undefined;
  keys: WeakMap<object, string | null>;
  /** Compound nodes already folded at `model` in this call — prevents O(N²) re-descent after factoring. */
  done: WeakMap<object, string>;
};

/**
 * Schema-aware Prisma `where` optimizer:
 * - Folds sibling positive to-one relation filters under `AND` and `OR` (one join per hop).
 * - Folds sibling to-many `some` under `OR` and `none` under `AND` (one subquery per relation).
 * - Prunes dead absent-relation (`is: null`) and null-scalar (`equals: null`) arms beside siblings
 *   requiring presence, collapses vacuous/impossible relation and `NOT` filters, deduplicates and
 *   absorbs boolean arms, tightens scalar/date bounds (via `scalarFold`), and factors common
 *   conjuncts out of `OR`.
 */
export const foldRelationFilters = (
  where: PrismaWhere,
  map: LensFieldMap | undefined,
  model: string | undefined,
  provider?: PrismaProvider,
): PrismaWhere => {
  if (!map || !model) return where;
  const resolvedProvider =
    provider ?? (engineGlobals.get('prismaOptions.datasource.provider') as PrismaProvider);
  const ctx: FoldContext = {
    map,
    provider: resolvedProvider,
    keys: new WeakMap(),
    done: new WeakMap(),
  };
  return foldAt(where, ctx, model);
};

const mapEntries = (
  where: PrismaWhere,
  fn: (key: string, value: unknown) => unknown,
): PrismaWhere => {
  let out: PrismaWhere | null = null;
  for (const [key, value] of Object.entries(where)) {
    const next = fn(key, value);
    if (next !== value && out === null) out = { ...where };
    if (out !== null) out[key] = next;
  }
  return out ?? where;
};

const foldList = (value: unknown[], ctx: FoldContext, model: string): unknown[] => {
  let changed = false;
  const next = value.map((arm) => {
    const folded = isObject(arm) ? foldAt(arm, ctx, model) : arm;
    if (folded !== arm) changed = true;
    return folded;
  });
  return changed ? next : value;
};

const foldChild = (key: string, value: unknown, ctx: FoldContext, model: string): unknown => {
  if (key === 'AND' || key === 'OR' || key === 'NOT') {
    if (Array.isArray(value)) return foldList(value, ctx, model);
    return isObject(value) ? foldAt(value, ctx, model) : value;
  }
  const entry = fieldOf(ctx.map, model, key);
  if (entry?.kind !== 'object' || !isObject(value)) return value;
  if (entry.isList)
    return mapEntries(value, (op, inner) =>
      TO_MANY_FILTER_KEYS.includes(op) && isObject(inner) ? foldAt(inner, ctx, entry.type) : inner,
    );
  const keys = Object.keys(value);
  if (keys.length === 0) return value;
  if (keys.length === 1 && (keys[0] === 'is' || keys[0] === 'isNot'))
    return mapEntries(value, (_, inner) =>
      isObject(inner) ? foldAt(inner, ctx, entry.type) : inner,
    );
  const folded = foldAt(value, ctx, entry.type);
  // Bare non-empty to-one filter required the relation to exist; guard `{}` with `{ is: {} }`.
  return isMatchAll(folded) ? { is: {} } : folded;
};

const simplifySingleKey = (
  where: PrismaWhere,
  key: string,
  ctx: FoldContext,
  model: string,
): PrismaWhere => {
  if (key === 'NOT') return foldNotWhere(where.NOT, where);
  if (key === 'OR' && Array.isArray(where.OR)) return foldOr(where, ctx, model);
  const rel = asToOneFilter(where, ctx.map, model);
  if (rel && isMatchNothing(rel.inner)) return matchNothing();
  const some = asToManyOp(where, 'some', ctx.map, model);
  if (some && isMatchNothing(some.inner)) return matchNothing();
  const none = asToManyOp(where, 'none', ctx.map, model);
  if (none && isMatchNothing(none.inner)) return matchAll();
  return where;
};

const foldChildren = (where: PrismaWhere, ctx: FoldContext, model: string): PrismaWhere => {
  const next = mapEntries(where, (key, value) => foldChild(key, value, ctx, model));
  const keys = Object.keys(next);
  if (keys.length === 1) return simplifySingleKey(next, keys[0], ctx, model);
  let anyCollapsed = false;
  const parts: PrismaWhere[] = [];
  for (const key of keys) {
    const single = { [key]: next[key] };
    const simplified = simplifySingleKey(single, key, ctx, model);
    if (simplified !== single) anyCollapsed = true;
    if (isMatchNothing(simplified)) return matchNothing();
    if (!isMatchAll(simplified)) parts.push(simplified);
  }
  return anyCollapsed ? andWhere(parts) : next;
};

const pruneOrAbsentHops = (
  conjunct: PrismaWhere,
  present: Set<string>,
  map: LensFieldMap,
  model: string,
): PrismaWhere[] | null => {
  if (!isPlainWhereGroup(conjunct, 'OR')) return null;
  const kept = conjunct.OR.filter((arm) => {
    const path = absentPath(arm, map, model);
    return path === null || !present.has(path);
  });
  if (kept.length === conjunct.OR.length) return null;
  if (kept.length === 0) return [matchNothing()];
  return kept.length === 1 && isObject(kept[0]) ? conjunctsOf(kept[0]) : [orWhere(kept)];
};

/** Merge sibling to-one relations and to-many `some` filters inside an `OR`. */
const foldOrRelations = (
  arms: PrismaWhere[],
  ctx: FoldContext,
  model: string,
): { arms: PrismaWhere[]; changed: boolean } => {
  const { map } = ctx;
  const toOne = new Map<string, ToOneFilter[]>();
  const toManySome = new Map<string, { target: string; inners: PrismaWhere[] }>();
  for (const arm of arms) {
    const rel = asToOneFilter(arm, map, model);
    if (rel) {
      const list = toOne.get(rel.key) ?? [];
      list.push(rel);
      toOne.set(rel.key, list);
      continue;
    }
    const some = asToManyOp(arm, 'some', map, model);
    if (some) {
      const group = toManySome.get(some.key) ?? { target: some.target, inners: [] };
      group.inners.push(some.inner);
      toManySome.set(some.key, group);
    }
  }
  const hasMerge =
    [...toOne.values()].some((g) => g.length > 1) ||
    [...toManySome.values()].some((g) => g.inners.length > 1);
  if (!hasMerge) return { arms, changed: false };

  const emittedToOne = new Set<string>();
  const emittedSome = new Set<string>();
  const out: PrismaWhere[] = [];
  for (const arm of arms) {
    const rel = asToOneFilter(arm, map, model);
    const relGroup = rel ? toOne.get(rel.key) : undefined;
    if (rel && relGroup && relGroup.length > 1) {
      if (emittedToOne.has(rel.key)) continue;
      emittedToOne.add(rel.key);
      const target = toOneTarget(map, model, rel.key) as string;
      const inner = foldAt(orWhere(relGroup.map((m) => m.inner)), ctx, target);
      out.push(
        wrapToOne(
          rel.key,
          inner,
          relGroup.some((m) => m.hasIsWrapper),
        ),
      );
      continue;
    }
    const some = asToManyOp(arm, 'some', map, model);
    const someGroup = some ? toManySome.get(some.key) : undefined;
    if (some && someGroup && someGroup.inners.length > 1) {
      if (emittedSome.has(some.key)) continue;
      emittedSome.add(some.key);
      const inner = foldAt(orWhere(someGroup.inners), ctx, someGroup.target);
      out.push(isMatchNothing(inner) ? matchNothing() : { [some.key]: { some: inner } });
      continue;
    }
    out.push(arm);
  }
  return { arms: out, changed: true };
};

const foldOr = (where: PrismaWhere, ctx: FoldContext, model: string): PrismaWhere => {
  if (ctx.done.get(where) === model) return where;
  const raw = where.OR as unknown[];
  if (raw.length === 0 || raw.some((arm) => !isObject(arm))) {
    ctx.done.set(where, model);
    return where;
  }

  const finish = (result: PrismaWhere): PrismaWhere => {
    ctx.done.set(result, model);
    return result;
  };

  let changed = false;
  const prefolded = (raw as PrismaWhere[]).map((arm) => {
    const next = foldAt(arm, ctx, model);
    if (next !== arm) changed = true;
    return next;
  });

  const normalized = normalizeBooleanArms(prefolded, {
    isAbsorber: isMatchAll,
    isIdentity: isMatchNothing,
    sameKindChildren: (arm) => (isPlainWhereGroup(arm, 'OR') ? arm.OR : null),
    oppositeChildren: (arm) => {
      const c = conjunctsOf(arm);
      return c.length > 1 ? c : null;
    },
    keyOf: (arm) => canonicalKey(arm, ctx.keys),
  });
  if (normalized === 'absorbed') return finish(matchAll());
  if (normalized.changed) changed = true;
  let arms = normalized.arms;
  if (arms.length === 0) return finish(matchNothing());
  if (arms.length === 1) return finish(arms[0]);

  const relMerged = foldOrRelations(arms, ctx, model);
  if (relMerged.changed) {
    changed = true;
    arms = relMerged.arms;
    if (arms.length === 1) return finish(arms[0]);
  }

  const scalarMerged = foldOrScalars(arms, ctx.map, model);
  if (scalarMerged.changed) {
    changed = true;
    arms = scalarMerged.arms;
    if (arms.length === 0) return finish(matchNothing());
    if (arms.length === 1) return finish(arms[0]);
  }

  const factored = factorCommonConjuncts(arms, {
    conjunctsOf,
    keyOf: (node) => canonicalKey(node, ctx.keys),
    combine: (factor, residuals) =>
      foldAt(andWhere([factor, foldAt(orWhere(residuals), ctx, model)]), ctx, model),
    allOf: andWhere,
    identity: matchAll,
  });
  if (factored !== null) return finish(foldAt(orWhere(factored), ctx, model));

  return finish(changed ? orWhere(arms) : where);
};

/** Fold OR conjuncts up-front so inner folds surface required paths & scalar bounds. */
const foldOrConjuncts = (
  conjuncts: PrismaWhere[],
  ctx: FoldContext,
  model: string,
): 'contradiction' | { conjuncts: PrismaWhere[]; changed: boolean } => {
  const out: PrismaWhere[] = [];
  let changed = false;
  for (const c of conjuncts) {
    if (!isPlainWhereGroup(c, 'OR')) {
      out.push(c);
      continue;
    }
    const folded = foldOr(c, ctx, model);
    if (folded === c) {
      out.push(c);
      continue;
    }
    changed = true;
    if (isMatchNothing(folded)) return 'contradiction';
    if (!isMatchAll(folded)) {
      for (const part of conjunctsOf(folded)) out.push(part);
    }
  }
  return { conjuncts: changed ? out : conjuncts, changed };
};

/** Fixpoint pruning of dead absent-hop (`is: null`) and dead scalar-null (`equals: null`) arms. */
const pruneAbsentAndNulls = (
  rawConjuncts: PrismaWhere[],
  map: LensFieldMap,
  model: string,
): 'contradiction' | { conjuncts: PrismaWhere[]; changed: boolean } => {
  if (rawConjuncts.length <= 1) return { conjuncts: rawConjuncts, changed: false };
  let conjuncts = rawConjuncts;
  let changed = false;
  for (let again = true; again; ) {
    again = false;
    const present = new Set<string>();
    for (const c of conjuncts) {
      for (const p of requiredPaths(c, map, model)) present.add(p);
    }
    if (present.size > 0) {
      const next: PrismaWhere[] = [];
      for (const c of conjuncts) {
        const directAbsent = absentPath(c, map, model);
        if (directAbsent !== null && present.has(directAbsent)) return 'contradiction';
        const kept = pruneOrAbsentHops(c, present, map, model);
        if (!kept) {
          next.push(c);
          continue;
        }
        if (kept.some(isMatchNothing)) return 'contradiction';
        again = changed = true;
        for (const k of kept) next.push(k);
      }
      conjuncts = next;
    }
    const scalarNulls = pruneDeadScalarNulls(conjuncts, map, model);
    if (scalarNulls === 'contradiction') return 'contradiction';
    if (scalarNulls.changed) {
      conjuncts = scalarNulls.conjuncts;
      again = changed = true;
    }
  }
  return { conjuncts, changed };
};

const foldAt = (where: PrismaWhere, ctx: FoldContext, model: string): PrismaWhere => {
  if (ctx.done.get(where) === model) return where;
  const { map } = ctx;
  const keys = Object.keys(where);
  if (keys.length === 0) return where;
  if (keys.length === 1) {
    const key = keys[0];
    if (key === 'OR' && Array.isArray(where.OR)) return foldOr(where, ctx, model);
    if (key !== 'AND' && key !== 'NOT') {
      const entry = fieldOf(map, model, key);
      if (entry?.kind !== 'object') return where;
      const res = foldChildren(where, ctx, model);
      ctx.done.set(res, model);
      return res;
    }
  }

  let conjuncts = conjunctsOf(where);
  let mutated = false;

  const orFolded = foldOrConjuncts(conjuncts, ctx, model);
  if (orFolded === 'contradiction') return matchNothing();
  if (orFolded.changed) {
    conjuncts = orFolded.conjuncts;
    mutated = true;
  }

  const pruned = pruneAbsentAndNulls(conjuncts, map, model);
  if (pruned === 'contradiction') return matchNothing();
  if (pruned.changed) {
    conjuncts = pruned.conjuncts;
    mutated = true;
  }

  const normalized = normalizeBooleanArms(conjuncts, {
    isAbsorber: isMatchNothing,
    isIdentity: isMatchAll,
    sameKindChildren: (arm) => (isPlainWhereGroup(arm, 'AND') ? arm.AND : null),
    oppositeChildren: (arm) => (isPlainWhereGroup(arm, 'OR') ? arm.OR : null),
    keyOf: (arm) => canonicalKey(arm, ctx.keys),
  });
  if (normalized === 'absorbed') return matchNothing();
  if (normalized.changed) mutated = true;
  conjuncts = normalized.arms;

  if (conjuncts.length > 0) {
    const scalarFolded = foldAndScalars(conjuncts, map, model, ctx.provider);
    if (scalarFolded === 'contradiction') return matchNothing();
    if (scalarFolded.changed) {
      mutated = true;
      conjuncts = scalarFolded.conjuncts;
    }
  }

  const toOneGroups = new Map<string, ToOneFilter[]>();
  const noneGroups = new Map<string, { target: string; inners: PrismaWhere[] }>();
  for (const conjunct of conjuncts) {
    const relation = asToOneFilter(conjunct, map, model);
    if (relation) {
      const list = toOneGroups.get(relation.key) ?? [];
      list.push(relation);
      toOneGroups.set(relation.key, list);
      continue;
    }
    const none = asToManyOp(conjunct, 'none', map, model);
    if (none) {
      const group = noneGroups.get(none.key) ?? { target: none.target, inners: [] };
      group.inners.push(none.inner);
      noneGroups.set(none.key, group);
    }
  }

  const hasRelationFold =
    [...toOneGroups.values()].some((g) => g.length > 1) ||
    [...noneGroups.values()].some((g) => g.inners.length > 1);

  if (!mutated && !hasRelationFold) {
    const childFolded = foldChildren(where, ctx, model);
    if (childFolded === where) {
      ctx.done.set(where, model);
      return where;
    }
    const res =
      isMatchNothing(childFolded) || isMatchAll(childFolded)
        ? childFolded
        : foldAt(childFolded, ctx, model);
    ctx.done.set(res, model);
    return res;
  }

  const foldedToOne = new Set<string>();
  const foldedNone = new Set<string>();
  const out: PrismaWhere[] = [];
  for (const conjunct of conjuncts) {
    const relation = asToOneFilter(conjunct, map, model);
    const group = relation ? toOneGroups.get(relation.key) : undefined;
    if (relation && group && group.length >= 2) {
      if (foldedToOne.has(relation.key)) continue;
      foldedToOne.add(relation.key);
      const target = toOneTarget(map, model, relation.key) as string;
      const inner = foldAt(andWhere(group.map((m) => m.inner)), ctx, target);
      out.push(
        wrapToOne(
          relation.key,
          inner,
          group.some((m) => m.hasIsWrapper),
        ),
      );
      continue;
    }
    const none = asToManyOp(conjunct, 'none', map, model);
    const nGroup = none ? noneGroups.get(none.key) : undefined;
    if (none && nGroup && nGroup.inners.length >= 2) {
      if (foldedNone.has(none.key)) continue;
      foldedNone.add(none.key);
      const inner = foldAt(orWhere(nGroup.inners), ctx, nGroup.target);
      out.push(isMatchNothing(inner) ? matchAll() : { [none.key]: { none: inner } });
      continue;
    }
    out.push(foldChildren(conjunct, ctx, model));
  }

  const result = andWhere(out);
  ctx.done.set(result, model);
  return result;
};
