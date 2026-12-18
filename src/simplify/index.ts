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
import { simplifyAllPresence } from './presence';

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
  if (arms.length <= 1) return allOf(arms);

  const afterPresence = simplifyAllPresence(arms, ctx);
  if (afterPresence === false) return false;
  arms = afterPresence;
  if (arms.length <= 1) return allOf(arms);

  const afterMembership = simplifyAllMembership(arms);
  if (afterMembership === false) return false;
  arms = afterMembership;
  if (arms.length <= 1) return allOf(arms);

  const afterIntervals = simplifyAllIntervals(arms, ctx);
  if (afterIntervals === false) return false;
  arms = afterIntervals;
  if (arms.length <= 1) return allOf(arms);

  const afterArrays = simplifyAllArrays(arms, ctx);
  if (afterArrays === false) return false;
  return allOf(afterArrays);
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

const isValidBranch = (branch: unknown): boolean =>
  typeof branch === 'boolean' ||
  (typeof branch === 'object' && branch !== null && !Array.isArray(branch));

const simplifyIf = (node: IfThenElse, ctx: SimplifyContext): Condition => {
  if (
    node.error !== undefined ||
    !isValidBranch(node.if) ||
    !isValidBranch(node.then) ||
    (node.else !== undefined && !isValidBranch(node.else))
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
  if (typeof condition !== 'object' || condition === null || Array.isArray(condition)) {
    return condition;
  }
  const ctx: SimplifyContext = {
    keyCache: new WeakMap(),
    all: (arms) => simplifyAll(arms, ctx),
    any: (arms) => simplifyAny(arms, ctx),
  };
  return mapCondition(condition, {
    after: (node) => {
      const mapped = node as Condition;
      const shape = conditionShape(mapped);
      if (shape === 'all') {
        const group = mapped as { all: unknown; error?: string };
        return group.error !== undefined || !Array.isArray(group.all) ? mapped : ctx.all(group.all);
      }
      if (shape === 'any') {
        const group = mapped as { any: unknown; error?: string };
        return group.error !== undefined || !Array.isArray(group.any) ? mapped : ctx.any(group.any);
      }
      if (shape === 'if') return simplifyIf(mapped as IfThenElse, ctx);
      if (shape === 'field' && isEmptyInRule(mapped)) return false;
      return mapped;
    },
  });
};
