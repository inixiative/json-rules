import { conditionTouchesBridge } from '../fieldMap/walk';
import { canonicalKey } from '../traverse';
import type { All, Any, Condition, IfThenElse } from '../types';
import { buildCondition } from './recurse';
import type { BuilderState } from './types';

export type StateSnapshot = {
  paramsLength: number;
  paramIndex: number;
  joinsLength: number;
  joinCounter: number;
  joinRegistrySize: number;
};

export const snapshotState = (state: BuilderState): StateSnapshot => ({
  paramsLength: state.params.length,
  paramIndex: state.paramIndex,
  joinsLength: state.joins?.length ?? 0,
  joinCounter: state.joinCounter?.n ?? 0,
  joinRegistrySize: state.joinRegistry?.size ?? 0,
});

export const restoreState = (state: BuilderState, snapshot: StateSnapshot): void => {
  state.params.length = snapshot.paramsLength;
  state.paramIndex = snapshot.paramIndex;
  if (state.joins) state.joins.length = snapshot.joinsLength;
  if (state.joinCounter) state.joinCounter.n = snapshot.joinCounter;
  if (state.joinRegistry && state.joinRegistry.size > snapshot.joinRegistrySize) {
    let index = 0;
    for (const key of state.joinRegistry.keys()) {
      if (index >= snapshot.joinRegistrySize) state.joinRegistry.delete(key);
      index += 1;
    }
  }
};

/** Deduplicate structurally identical condition arms in first-seen order before compiling. */
const uniqueArms = (arms: readonly Condition[], state: BuilderState): Condition[] => {
  if (arms.length <= 1) return arms as Condition[];
  state.keyCache ??= new WeakMap();
  const seen = new Set<string>();
  const out: Condition[] = [];
  for (const arm of arms) {
    const key = canonicalKey(arm, state.keyCache);
    if (key !== null) {
      if (seen.has(key)) continue;
      seen.add(key);
    }
    out.push(arm);
  }
  return out;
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

/** Compile a discarded branch purely to surface validation/refusal errors, then roll back state. */
const compileAndRollbackBranch = (condition: Condition, state: BuilderState): void => {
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
    if (cond.else !== undefined) compileAndRollbackBranch(cond.else, state);
    return buildCondition(cond.then, state);
  }
  if (ifClause === 'FALSE') {
    restoreState(state, beforeAll);
    compileAndRollbackBranch(cond.then, state);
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
    return thenClause === 'TRUE'
      ? `(${ifClause}) IS TRUE`
      : `((${ifClause}) IS TRUE AND ${thenClause})`;
  }
  if (thenClause === 'FALSE' && elseClause !== undefined) {
    return elseClause === 'TRUE'
      ? `(${ifClause}) IS NOT TRUE`
      : `((${ifClause}) IS NOT TRUE AND ${elseClause})`;
  }
  const implication =
    thenClause === 'TRUE'
      ? 'TRUE'
      : thenClause === 'FALSE'
        ? `(${ifClause}) IS NOT TRUE`
        : `((${ifClause}) IS NOT TRUE OR ${thenClause})`;
  if (elseClause !== undefined) {
    const elseBranch = elseClause === 'TRUE' ? 'TRUE' : `((${ifClause}) IS TRUE OR ${elseClause})`;
    if (implication === 'TRUE') return elseBranch;
    if (elseBranch === 'TRUE') return implication;
    return `(${implication} AND ${elseBranch})`;
  }
  return implication;
};
