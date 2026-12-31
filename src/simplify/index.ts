import { isPlainObject } from 'es-toolkit';
import { normalizeBooleanArms } from '../algebra';
import {
  allOf,
  anyOf,
  canonicalKey,
  conditionShape,
  isPlainGroup,
  mapCondition,
} from '../traverse';
import type { Condition, IfThenElse } from '../types';
import { simplifyAllArrays, simplifyAnyArrays } from './arrays';
import type { SimplifyContext } from './edits';
import { factorAnyConjuncts } from './factor';
import { simplifyAllIntervals } from './intervals';
import { isEmptyInRule } from './leaves';
import { simplifyAllMembership, simplifyAnyMembership } from './membership';
import { mirroredKey } from './mirror';
import { simplifyAllPresence } from './presence';

const ALL_PASSES: ReadonlyArray<(arms: Condition[], ctx: SimplifyContext) => Condition[] | false> =
  [simplifyAllPresence, simplifyAllMembership, simplifyAllIntervals, simplifyAllArrays];

const simplifyAll = (rawArms: Condition[], ctx: SimplifyContext): Condition => {
  const normalized = normalizeBooleanArms(rawArms, {
    isAbsorber: (arm) => arm === false,
    isIdentity: (arm) => arm === true,
    sameKindChildren: (arm) => (isPlainGroup(arm, 'all') ? arm.all : null),
    oppositeChildren: (arm) => (isPlainGroup(arm, 'any') ? arm.any : null),
    keyOf: (arm) => canonicalKey(arm, ctx.keyCache),
  });
  if (normalized === 'absorbed') return false;
  let arms = normalized.arms;
  for (const pass of ALL_PASSES) {
    if (arms.length <= 1) return allOf(arms);
    const next = pass(arms, ctx);
    if (next === false) return false;
    arms = next;
  }
  return allOf(arms);
};

const simplifyAny = (rawArms: Condition[], ctx: SimplifyContext): Condition => {
  const normalized = normalizeBooleanArms(rawArms, {
    isAbsorber: (arm) => arm === true,
    isIdentity: (arm) => arm === false,
    sameKindChildren: (arm) => (isPlainGroup(arm, 'any') ? arm.any : null),
    oppositeChildren: (arm) => (isPlainGroup(arm, 'all') ? arm.all : null),
    keyOf: (arm) => canonicalKey(arm, ctx.keyCache),
  });
  if (normalized === 'absorbed') return true;
  let arms = normalized.arms;
  if (arms.length <= 1) return anyOf(arms);

  arms = simplifyAnyMembership(arms);
  if (arms.length <= 1) return anyOf(arms);

  arms = simplifyAnyArrays(arms, ctx);
  if (arms.length <= 1) return anyOf(arms);

  const factored = factorAnyConjuncts(arms, ctx);
  return factored ? simplifyAny(factored, ctx) : anyOf(arms);
};

const isConditionBranch = (branch: unknown): boolean =>
  typeof branch === 'boolean' || isPlainObject(branch);

const simplifyIf = (node: IfThenElse, ctx: SimplifyContext): Condition => {
  if (
    node.error !== undefined ||
    !isConditionBranch(node.if) ||
    !isConditionBranch(node.then) ||
    (node.else !== undefined && !isConditionBranch(node.else))
  ) {
    return node;
  }
  if (node.if === true) return node.then;
  if (node.if === false) return node.else !== undefined ? node.else : true;
  if (node.then === true) {
    return node.else === undefined ? true : ctx.any([node.if, node.else]);
  }
  if (node.then === false && node.else === false) return false;
  if (node.else !== undefined) {
    const thenKey = canonicalKey(node.then, ctx.keyCache);
    const elseKey = canonicalKey(node.else, ctx.keyCache);
    if (thenKey !== null && thenKey === elseKey) return node.then;
  }
  return node;
};

/**
 * Algebraically simplify a condition for evaluation or compilation (`check`, `toSql`, `toPrisma`).
 * Target-agnostic and never mutates the input — keep the raw condition for authoring/editing UIs.
 */
export const simplifyCondition = (condition: Condition): Condition => {
  if (!isPlainObject(condition)) return condition;
  const ctx: SimplifyContext = {
    keyCache: new WeakMap(),
    all: (arms) => simplifyAll(arms, ctx),
    any: (arms) => simplifyAny(arms, ctx),
  };
  const opts: Parameters<typeof mapCondition<number>>[1] = {
    // Every pass compares arms by their key, so a comparison and its mirror are one arm to each.
    rewrite: (node, nesting, original) => {
      const key = mirroredKey(node, nesting);
      if (key !== null) ctx.keyCache.set(original, key);
      return node;
    },
    below: (_, nesting) => nesting + 1,
    after: (node) => {
      const mapped = node as Condition;
      const shape = conditionShape(mapped);
      if (shape === 'all' || shape === 'any') {
        const group = mapped as Record<string, unknown>;
        const arms = group[shape];
        if (group.error !== undefined || !Array.isArray(arms)) return mapped;
        return shape === 'all' ? ctx.all(arms) : ctx.any(arms);
      }
      if (shape === 'if') return simplifyIf(mapped as IfThenElse, ctx);
      if (shape === 'field' && isEmptyInRule(mapped)) return false;
      return mapped;
    },
  };
  return mapCondition(condition, opts, 0);
};
