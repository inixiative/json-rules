import { normalizeBooleanArms } from '../algebra';
import { conditionTouchesBridge } from '../fieldMap/walk';
import { canonicalKey } from '../traverse';
import type { All, Any, Condition, IfThenElse } from '../types';
import { buildCondition } from './recurse';
import { restoreState, snapshotState } from './state';
import type { BuilderState } from './types';

/** Fold compiled SQL clauses under `AND` or `OR`: drop identity constants, short-circuit
 *  absorbers, and deduplicate identical SQL clauses in first-seen order. */
export const foldSqlArms = (arms: readonly string[], kind: 'AND' | 'OR'): string => {
  const isAnd = kind === 'AND';
  const identity = isAnd ? 'TRUE' : 'FALSE';
  const absorber = isAnd ? 'FALSE' : 'TRUE';
  const normalized = normalizeBooleanArms(arms, {
    isAbsorber: (arm) => arm === absorber,
    isIdentity: (arm) => arm === identity,
    sameKindChildren: () => null,
    keyOf: (arm) => arm,
  });
  if (normalized === 'absorbed') return absorber;
  if (normalized.arms.length === 0) return identity;
  return normalized.arms.length === 1
    ? normalized.arms[0]
    : `(${normalized.arms.join(` ${kind} `)})`;
};

/** Deduplicate structurally identical condition arms in first-seen order before compiling. */
const uniqueArms = (arms: readonly Condition[], state: BuilderState): Condition[] => {
  if (arms.length <= 1) return arms as Condition[];
  state.keyCache ??= new WeakMap();
  const keyCache = state.keyCache;
  const normalized = normalizeBooleanArms(arms, {
    isAbsorber: () => false,
    isIdentity: () => false,
    sameKindChildren: () => null,
    keyOf: (arm) => canonicalKey(arm, keyCache),
  });
  return normalized === 'absorbed' ? [] : normalized.arms;
};

/** Compile a group's unique arms, rolling back params/joins from dropped or absorbed arms while
 *  still compiling every arm so validation/refusal errors always surface. */
const buildLogicalGroup = (
  arms: readonly Condition[],
  identity: 'TRUE' | 'FALSE',
  absorber: 'TRUE' | 'FALSE',
  joiner: ' AND ' | ' OR ',
  state: BuilderState,
): string => {
  if (arms.length === 0) return identity;
  const beforeGroup = snapshotState(state);
  const kept: string[] = [];
  let absorbed = false;
  for (const arm of uniqueArms(arms, state)) {
    const beforeArm = snapshotState(state);
    const clause = buildCondition(arm, state);
    if (absorbed || clause === identity) {
      restoreState(state, beforeArm);
    } else if (clause === absorber) {
      absorbed = true;
      restoreState(state, beforeGroup);
    } else {
      kept.push(clause);
    }
  }
  if (absorbed) return absorber;
  if (kept.length === 0) return identity;
  return kept.length === 1 ? kept[0] : `(${kept.join(joiner)})`;
};

export const buildAll = (all: All, state: BuilderState): string =>
  buildLogicalGroup(all.all, 'TRUE', 'FALSE', ' AND ', state);

export const buildAny = (any: Any, state: BuilderState): string =>
  buildLogicalGroup(any.any, 'FALSE', 'TRUE', ' OR ', state);

/** Compile a discarded branch purely to surface validation/refusal errors, then restore state. */
const compileAndRestoreBranch = (condition: Condition, state: BuilderState): void => {
  const snapshot = snapshotState(state);
  buildCondition(condition, state);
  restoreState(state, snapshot);
};

export const buildIfThenElse = (cond: IfThenElse, state: BuilderState): string => {
  // When any sub-clause hits a bridge, the precise compilation breaks: bridge
  // predicates compile to 'TRUE', and NOT(TRUE) OR X = X collapses the implication
  // (or in the with-else form, silently drops the then/else branch). Over-fetch
  // the whole expression and let the caller's check() filter precisely.
  if (conditionTouchesBridge(cond as Condition, state.map, state.currentModel)) {
    return 'TRUE';
  }

  const beforeAll = snapshotState(state);
  const ifClause = buildCondition(cond.if, state);

  if (ifClause === 'TRUE') {
    restoreState(state, beforeAll);
    if (cond.else !== undefined) compileAndRestoreBranch(cond.else, state);
    return buildCondition(cond.then, state);
  }
  if (ifClause === 'FALSE') {
    restoreState(state, beforeAll);
    compileAndRestoreBranch(cond.then, state);
    return cond.else !== undefined ? buildCondition(cond.else, state) : 'TRUE';
  }

  const beforeThen = snapshotState(state);
  const thenClause = buildCondition(cond.then, state);
  if (thenClause === 'TRUE' || thenClause === 'FALSE') restoreState(state, beforeThen);

  const beforeElse = snapshotState(state);
  const elseClause = cond.else !== undefined ? buildCondition(cond.else, state) : undefined;
  if (elseClause === 'TRUE' || elseClause === 'FALSE') restoreState(state, beforeElse);

  // Constant branches that no longer depend on `ifClause`: roll back `ifClause` too.
  if (thenClause === 'TRUE' && (elseClause === undefined || elseClause === 'TRUE')) {
    restoreState(state, beforeAll);
    return 'TRUE';
  }
  if (thenClause === 'FALSE' && elseClause === 'FALSE') {
    restoreState(state, beforeAll);
    return 'FALSE';
  }

  // if → then is: (if IS NOT TRUE) OR then — an `if` that is NULL (a NULL field) is false, as in
  // check(), where NOT(NULL) would drop the row. With else: … AND (if IS TRUE OR else).
  if (elseClause === 'FALSE') {
    if (thenClause === 'TRUE') return `(${ifClause}) IS TRUE`;
    return `((${ifClause}) IS TRUE AND ${thenClause})`;
  }
  if (thenClause === 'FALSE' && elseClause !== undefined) {
    if (elseClause === 'TRUE') return `(${ifClause}) IS NOT TRUE`;
    return `((${ifClause}) IS NOT TRUE AND ${elseClause})`;
  }
  let implication: string;
  if (thenClause === 'TRUE') {
    implication = 'TRUE';
  } else if (thenClause === 'FALSE') {
    implication = `(${ifClause}) IS NOT TRUE`;
  } else {
    implication = `((${ifClause}) IS NOT TRUE OR ${thenClause})`;
  }
  if (elseClause !== undefined) {
    const elseBranch = elseClause === 'TRUE' ? 'TRUE' : `((${ifClause}) IS TRUE OR ${elseClause})`;
    if (implication === 'TRUE') return elseBranch;
    if (elseBranch === 'TRUE') return implication;
    return `(${implication} AND ${elseBranch})`;
  }
  return implication;
};
