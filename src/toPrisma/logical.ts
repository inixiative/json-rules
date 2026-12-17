import type { LensFieldMap } from '../fieldMap/types';
import { conditionTouchesBridge } from '../fieldMap/walk';
import { negate } from '../negate';
import type { All, Any, Condition, IfThenElse } from '../types';
import { buildCondition } from './recurse';
import type { PrismaBuildState, PrismaWhere, ToPrismaOptions } from './types';
import { settleLeaf } from './valueSource';

/**
 * The two boolean constants and how Prisma reads them.
 *
 * `{}` is match-all only where Prisma treats an empty filter as "no constraint": the top
 * level, an AND arm, a relation filter (`some: {}`). Inside an OR Prisma DROPS it — `OR: [x, {}]`
 * is just `x` — and `NOT: {}` is not the negation of true. `{ OR: [] }` is the documented
 * match-nothing, and it holds at the top level, as an OR arm, under NOT and inside a relation
 * filter — but NOT as an arm of an AND list: Prisma drops it there and `AND: [x, { OR: [] }]`
 * is just `x` (measured on Prisma 7 + Postgres and Prisma 6 + MySQL).
 *
 * So the logical builders never nest a constant under OR or NOT; they fold it instead:
 * a `true` arm absorbs an OR, a `false` arm absorbs an AND, either drops out of the other,
 * and NOT of a constant is the other constant. The fold runs on compiled output, so it also
 * covers constants that arrive indirectly — `all: []`, `any: []`, `atLeast 0`, and the bridge
 * over-fetch sentinel (a bridge under `any` now over-fetches the disjunction instead of being
 * dropped by Prisma and under-fetching).
 *
 * Every arm is compiled in order before folding so validation and refusal errors still surface.
 * If an arm with a count or aggregate operator later folds away, `pruneUnreferencedSteps` drops
 * its unreachable `groupBy` step and compacts the remaining `{ __step }` indices.
 */
/** A consumer composing a compiled where with its own filters (a scope, a floor, a clamp) goes
 *  through andWhere / orWhere, never a hand-written `AND: [...]` — the same fold, so a compiled
 *  `false` still matches nothing. */
export const matchAll = (): PrismaWhere => ({});
/** Unknown here — a condition across a bridge: over-fetch, and let check() decide. Prisma reads
 *  it as match-all, and so does every fold. */
export const overFetch = matchAll;
export const matchNothing = (): PrismaWhere => ({ OR: [] });
export const isMatchAll = (where: PrismaWhere): boolean => Object.keys(where).length === 0;
export const isMatchNothing = (where: PrismaWhere): boolean => {
  const keys = Object.keys(where);
  return keys.length === 1 && keys[0] === 'OR' && Array.isArray(where.OR) && where.OR.length === 0;
};

export const isPlainWhereGroup = (
  where: PrismaWhere,
  key: 'AND' | 'OR',
): where is Record<'AND' | 'OR', PrismaWhere[]> => {
  const keys = Object.keys(where);
  return keys.length === 1 && keys[0] === key && Array.isArray(where[key]);
};

/** AND of arms: match-nothing absorbs, match-all drops, plain nested ANDs flatten, one arm stands alone. */
export const andWhere = (arms: PrismaWhere[]): PrismaWhere => {
  const rest: PrismaWhere[] = [];
  const push = (arm: PrismaWhere): boolean => {
    if (isMatchNothing(arm)) return true;
    if (isMatchAll(arm)) return false;
    if (isPlainWhereGroup(arm, 'AND')) {
      for (const child of arm.AND) {
        if (push(child)) return true;
      }
      return false;
    }
    rest.push(arm);
    return false;
  };
  for (const arm of arms) if (push(arm)) return matchNothing();
  if (rest.length === 0) return matchAll();
  return rest.length === 1 ? rest[0] : { AND: rest };
};

/** OR of arms: match-all absorbs, match-nothing drops, plain nested ORs flatten, one arm stands alone. */
export const orWhere = (arms: PrismaWhere[]): PrismaWhere => {
  const rest: PrismaWhere[] = [];
  const push = (arm: PrismaWhere): boolean => {
    if (isMatchAll(arm)) return true;
    if (isMatchNothing(arm)) return false;
    if (isPlainWhereGroup(arm, 'OR')) {
      for (const child of arm.OR) {
        if (push(child)) return true;
      }
      return false;
    }
    rest.push(arm);
    return false;
  };
  for (const arm of arms) if (push(arm)) return matchAll();
  if (rest.length === 0) return matchNothing();
  return rest.length === 1 ? rest[0] : { OR: rest };
};

/** A leaf filter's complement. A bridged leaf compiles to the over-fetch sentinel `{}` —
 *  unknown, not true — and its complement stays unknown; Prisma reads `NOT: {}` as match-all too. */
export const notLeaf = (where: PrismaWhere): PrismaWhere =>
  isMatchAll(where) ? where : { NOT: where };

/** Fold a `NOT` filter whose child(ren) already simplified to a constant (`matchAll` ↔ `matchNothing`). */
export const foldNotWhere = (inner: unknown, original: PrismaWhere): PrismaWhere => {
  if (typeof inner === 'object' && inner !== null && !Array.isArray(inner)) {
    const w = inner as PrismaWhere;
    if (isMatchAll(w)) return matchNothing();
    if (isMatchNothing(w)) return matchAll();
  } else if (Array.isArray(inner)) {
    const isObj = (v: unknown): v is PrismaWhere =>
      typeof v === 'object' && v !== null && !Array.isArray(v);
    if (inner.some((arm) => isObj(arm) && isMatchNothing(arm))) return matchAll();
    const kept = inner.filter((arm) => !(isObj(arm) && isMatchAll(arm)));
    if (kept.length === 0) return matchNothing();
    if (kept.length !== inner.length) return { NOT: kept };
  }
  return original;
};

export const buildAll = (
  all: All,
  options?: ToPrismaOptions,
  state?: PrismaBuildState,
): PrismaWhere => andWhere(all.all.map((c) => buildCondition(c, options, state)));

export const buildAny = (
  any: Any,
  options?: ToPrismaOptions,
  state?: PrismaBuildState,
): PrismaWhere => orWhere(any.any.map((c) => buildCondition(c, options, state)));

export const buildIfThenElse = (
  cond: IfThenElse,
  options?: ToPrismaOptions,
  state?: PrismaBuildState,
): PrismaWhere => {
  // if → then is: (complement of if) OR then
  // With else: (NOT(if) OR then) AND (if OR else)
  //
  // When any sub-clause hits a bridge, the precise compilation breaks. The sentinel `{}`
  // means "unknown here" for a bridge, and neither Prisma nor the constant fold can carry
  // that through a negation: Prisma ignores `NOT: {}` (measured: it matches everything),
  // and the fold would read it as NOT(true) = match-nothing. Either way an `if` bridge
  // collapses the implication to `then` alone, and a bridge in `then`/`else` with the
  // other branch present drops that branch. Over-fetch the whole expression and let the
  // caller's check() filter against hydrated cross-source data.
  if (
    conditionTouchesBridge(
      cond as Condition,
      options?.map as LensFieldMap | undefined,
      options?.model,
    )
  ) {
    return overFetch();
  }

  // Boolean branches (`then: true`, `else: false`, …) are compiled like any other condition and
  // folded by orWhere/andWhere so no constant lands under OR/NOT. Prisma's NOT drops a row whose
  // `if` is NULL (a NULL field) that check() reads as false, so the implication compiles the
  // complement of `if` instead of negating it.
  const notIf = buildCondition(negate(cond.if, settleLeaf(options)), options, state);
  const thenClause = buildCondition(cond.then, options, state);
  const implication = orWhere([notIf, thenClause]);

  // !== undefined so `else: false` (deny branch) is emitted rather than skipped.
  if (cond.else !== undefined) {
    const ifClause = buildCondition(cond.if, options, state);
    const elseClause = buildCondition(cond.else, options, state);
    return andWhere([implication, orWhere([ifClause, elseClause])]);
  }

  return implication;
};
