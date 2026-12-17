import { fieldOf, separatedKey } from '@inixiative/field-map';
import type { LensFieldMap } from '../fieldMap/types';
import { type IntervalAtom, intersectIntervalAtoms, subsumedDisjunctionIndices } from '../interval';
import { type FieldKind, INTEGER_KINDS } from '../operatorCatalog';
import { canonicalKey } from '../traverse';
import { registerGroupStep, tagStepSentinel } from './groupStep';
import {
  andWhere,
  foldNotWhere,
  isMatchAll,
  isMatchNothing,
  isPlainWhereGroup,
  matchAll,
  matchNothing,
  notLeaf,
  orWhere,
} from './logical';
import { relationKeys } from './relationUtils';
import { emitPrismaIntervalFilters, parsePrismaIntervalFilter } from './scalarFold';
import { emit, isEmitted } from './sentinels';
import type { GroupByStep, PrismaBuildState, PrismaWhere } from './types';
import {
  asToManyOp,
  conjunctsOf,
  isObject,
  TO_MANY_FILTER_KEYS,
  toManyTarget,
  toOneTarget,
  wrapToOne,
} from './wherePredicates';

type StepLeaf = {
  polarity: 'pos' | 'neg';
  parentKey: string;
  stepIndex: number;
};

type AggregateHavingKey = '_sum' | '_avg' | '_count';

type AggregateBound = {
  field: string;
  aggregate: AggregateHavingKey;
  atoms: IntervalAtom[];
};

type StepGroup = {
  indices: number[];
  leaves: StepLeaf[];
  template: GroupByStep;
  whereKey: string;
};

type PositiveStepSignature = {
  model: string;
  targetKey: string;
  parentKey: string;
  whereKey: string;
};

const AGGREGATE_HAVING_KEYS = new Set<AggregateHavingKey>(['_sum', '_avg', '_count']);

const stepCanonicalKey = (value: unknown, cache: WeakMap<object, string | null>): string | null =>
  canonicalKey(value, cache, tagStepSentinel);

const asStepLeaf = (clause: PrismaWhere): StepLeaf | null => {
  const keys = Object.keys(clause);
  if (keys.length !== 1) return null;
  const key = keys[0];
  if (key === 'NOT' && isObject(clause.NOT)) {
    const inner = asStepLeaf(clause.NOT);
    return inner && inner.polarity === 'pos' ? { ...inner, polarity: 'neg' } : null;
  }
  const filter = clause[key];
  if (!isObject(filter)) return null;
  const fKeys = Object.keys(filter);
  if (fKeys.length !== 1 || fKeys[0] !== 'in') return null;
  const ref = filter.in as { __step?: unknown };
  if (!isEmitted(ref) || typeof ref.__step !== 'number') return null;
  return { polarity: 'pos', parentKey: key, stepIndex: ref.__step };
};

const emitStepLeaf = (
  state: PrismaBuildState,
  template: GroupByStep,
  parentKey: string,
  having: Record<string, unknown>,
  polarity: 'pos' | 'neg',
): PrismaWhere => {
  const step: GroupByStep = {
    operation: 'groupBy',
    model: template.model,
    args: { by: template.args.by, where: template.args.where, having },
    extract: template.extract,
  };
  const index = registerGroupStep(state, step);
  const membership = { [parentKey]: { in: emit({ __step: index }) } };
  return polarity === 'neg' ? notLeaf(membership) : membership;
};

/** Parse a single `{ [field]: { _sum | _avg | _count: { gt/gte/lt/lte/equals/not } } }` having clause. */
const extractAggregateBound = (clause: Record<string, unknown>): AggregateBound | null => {
  const keys = Object.keys(clause);
  if (keys.length !== 1) return null;
  const field = keys[0];
  const inner = clause[field];
  if (!isObject(inner)) return null;
  const innerKeys = Object.keys(inner);
  if (innerKeys.length !== 1 || !AGGREGATE_HAVING_KEYS.has(innerKeys[0] as AggregateHavingKey))
    return null;
  const aggregate = innerKeys[0] as AggregateHavingKey;
  const filter = inner[aggregate];
  if (!isObject(filter)) return null;
  const atoms = parsePrismaIntervalFilter(filter, 'number', { allowNot: true, allowSet: false });
  return atoms ? { field, aggregate, atoms } : null;
};

/**
 * Whether every aggregate tested in `having` is guaranteed non-null on every non-empty group:
 * `_count` is never NULL; `_sum`/`_avg` are non-null only on `isRequired: true` columns.
 * Prevents the SQL `SUM(nullable_col)` all-NULL trap when inverting a complement step into `pos ∧ neg`.
 */
const havingNeverNull = (
  having: Record<string, unknown>,
  map: LensFieldMap,
  targetModel: string,
): boolean => {
  for (const c of conjunctsOf(having as PrismaWhere)) {
    const parsed = extractAggregateBound(c as Record<string, unknown>);
    if (!parsed) return false;
    if (parsed.aggregate === '_count') continue;
    const entry = fieldOf(map, targetModel, parsed.field);
    if (entry?.isRequired !== true) return false;
  }
  return true;
};

const invertSingleAggregateHaving = (
  having: Record<string, unknown>,
): Record<string, unknown> | null => {
  const parsed = extractAggregateBound(having);
  if (parsed?.atoms.length !== 1) return null;
  const atom = parsed.atoms[0];
  let inverted: Record<string, unknown> | null = null;
  if (atom.kind === 'lower') inverted = { [atom.inclusive ? 'lt' : 'lte']: atom.value };
  else if (atom.kind === 'upper') inverted = { [atom.inclusive ? 'gt' : 'gte']: atom.value };
  else if (atom.kind === 'equals') inverted = { not: atom.value };
  else if (atom.kind === 'notEquals') inverted = { equals: atom.value };
  return inverted ? { [parsed.field]: { [parsed.aggregate]: inverted } } : null;
};

const isDiscreteAggregate = (
  aggregate: AggregateHavingKey,
  field: string,
  map: LensFieldMap,
  targetModel: string,
): boolean => {
  if (aggregate === '_count') return true;
  if (aggregate === '_sum') {
    const entry = fieldOf(map, targetModel, field);
    return entry !== undefined && INTEGER_KINDS.includes(entry.type as FieldKind);
  }
  return false;
};

const andHavings = (
  havings: Record<string, unknown>[],
  map: LensFieldMap,
  targetModel: string,
): 'contradiction' | Record<string, unknown> => {
  const flat: PrismaWhere[] = [];
  for (const h of havings) {
    for (const c of conjunctsOf(h as PrismaWhere)) flat.push(c);
  }
  if (flat.length === 0) return matchAll();

  const groups = new Map<
    string,
    { field: string; aggregate: AggregateHavingKey; indices: number[]; atoms: IntervalAtom[] }
  >();
  for (let i = 0; i < flat.length; i++) {
    const parsed = extractAggregateBound(flat[i] as Record<string, unknown>);
    if (!parsed) continue;
    const bucket = separatedKey(parsed.field, parsed.aggregate);
    const group = groups.get(bucket) ?? {
      field: parsed.field,
      aggregate: parsed.aggregate,
      indices: [],
      atoms: [],
    };
    group.indices.push(i);
    for (const a of parsed.atoms) group.atoms.push(a);
    groups.set(bucket, group);
  }

  const drop = new Set<number>();
  const replace = new Map<number, PrismaWhere[]>();
  for (const group of groups.values()) {
    if (group.indices.length < 2 && group.atoms.length < 2) continue;
    const discrete = isDiscreteAggregate(group.aggregate, group.field, map, targetModel);
    const res = intersectIntervalAtoms(group.atoms, { discrete });
    if (res.empty) return 'contradiction';
    const emitted = emitPrismaIntervalFilters(res, (filter) => ({
      [group.field]: { [group.aggregate]: filter },
    }));
    replace.set(group.indices[0], emitted);
    for (let j = 1; j < group.indices.length; j++) drop.add(group.indices[j]);
  }

  const next =
    replace.size > 0 ? flat.flatMap((c, i) => (drop.has(i) ? [] : (replace.get(i) ?? [c]))) : flat;
  return andWhere(next);
};

const orHavings = (havings: Record<string, unknown>[]): Record<string, unknown> => {
  const flat: PrismaWhere[] = [];
  for (const h of havings) {
    if (isPlainWhereGroup(h as PrismaWhere, 'OR')) {
      for (const arm of (h as { OR: PrismaWhere[] }).OR) flat.push(arm);
    } else {
      flat.push(h as PrismaWhere);
    }
  }
  const byBucket = new Map<string, { indices: number[]; atoms: IntervalAtom[] }>();
  for (let i = 0; i < flat.length; i++) {
    const parsed = extractAggregateBound(flat[i] as Record<string, unknown>);
    if (parsed?.atoms.length !== 1) continue;
    const bucket = separatedKey(parsed.field, parsed.aggregate);
    const group = byBucket.get(bucket) ?? { indices: [], atoms: [] };
    group.indices.push(i);
    group.atoms.push(parsed.atoms[0]);
    byBucket.set(bucket, group);
  }
  const drop = new Set<number>();
  for (const group of byBucket.values()) {
    if (group.atoms.length < 2) continue;
    for (const localIdx of subsumedDisjunctionIndices(group.atoms)) {
      drop.add(group.indices[localIdx]);
    }
  }
  return orWhere(flat.filter((_, i) => !drop.has(i)));
};

const groupStepsBySignature = (
  clauses: PrismaWhere[],
  state: PrismaBuildState,
  keyCache: WeakMap<object, string | null>,
): Map<string, StepGroup> => {
  const groups = new Map<string, StepGroup>();
  for (let i = 0; i < clauses.length; i++) {
    const leaf = asStepLeaf(clauses[i]);
    if (!leaf) continue;
    const step = state.steps[leaf.stepIndex];
    if (!step?.args.having) continue;
    const whereKey = stepCanonicalKey(step.args.where, keyCache);
    if (whereKey === null) continue;
    const key = separatedKey(leaf.parentKey, step.model, step.extract, whereKey);
    const group = groups.get(key) ?? { indices: [], leaves: [], template: step, whereKey };
    group.indices.push(i);
    group.leaves.push(leaf);
    groups.set(key, group);
  }
  return groups;
};

const partitionHavings = (
  group: StepGroup,
  state: PrismaBuildState,
): { posHavings: Record<string, unknown>[]; negHavings: Record<string, unknown>[] } => {
  const posHavings: Record<string, unknown>[] = [];
  const negHavings: Record<string, unknown>[] = [];
  for (const leaf of group.leaves) {
    const having = state.steps[leaf.stepIndex].args.having as Record<string, unknown>;
    if (leaf.polarity === 'pos') posHavings.push(having);
    else negHavings.push(having);
  }
  return { posHavings, negHavings };
};

/** Drop redundant `{ [rel]: { some: W } }` (or `some: {}`) beside a positive groupBy on `(rel, W)`. */
const pruneRedundantSome = (
  conjuncts: PrismaWhere[],
  positiveSteps: readonly PositiveStepSignature[],
  map: LensFieldMap,
  model: string,
  keyCache: WeakMap<object, string | null>,
): PrismaWhere[] => {
  if (positiveSteps.length === 0 || conjuncts.length <= 1) return conjuncts;
  return conjuncts.filter((c) => {
    const some = asToManyOp(c, 'some', map, model);
    if (!some) return true;
    const entry = fieldOf(map, model, some.key);
    if (!entry) return true;
    const keys = relationKeys(map, model, entry);
    if (keys?.length !== 1) return true;
    const someEmpty = isMatchAll(some.inner);
    const someKey = someEmpty ? null : stepCanonicalKey(some.inner, keyCache);
    const subsumed = positiveSteps.some(
      (sig) =>
        sig.model === some.target &&
        sig.parentKey === keys[0].here &&
        sig.targetKey === keys[0].there &&
        (someEmpty || (someKey !== null && sig.whereKey === someKey)),
    );
    return !subsumed;
  });
};

const foldAndSteps = (
  conjuncts: PrismaWhere[],
  state: PrismaBuildState,
  map: LensFieldMap,
  model: string,
  keyCache: WeakMap<object, string | null>,
): PrismaWhere => {
  const groups = groupStepsBySignature(conjuncts, state, keyCache);
  const drop = new Set<number>();
  const replace = new Map<number, PrismaWhere[]>();
  const positiveSteps: PositiveStepSignature[] = [];

  for (const group of groups.values()) {
    const { posHavings, negHavings } = partitionHavings(group, state);
    const canMergePosNeg =
      posHavings.length > 0 &&
      negHavings.length > 0 &&
      negHavings.every((h) => havingNeverNull(h, map, group.template.model));

    if (posHavings.length >= 2 || negHavings.length >= 2 || canMergePosNeg) {
      const emitted: PrismaWhere[] = [];
      let mergedPos: Record<string, unknown> | null = null;
      if (posHavings.length > 0) {
        const res = andHavings(posHavings, map, group.template.model);
        if (res === 'contradiction') return matchNothing();
        mergedPos = res;
      }

      if (canMergePosNeg && mergedPos !== null) {
        const invertedNegs = negHavings.map(
          (nh) => invertSingleAggregateHaving(nh) ?? notLeaf(nh as PrismaWhere),
        );
        const combined = andHavings([mergedPos, ...invertedNegs], map, group.template.model);
        if (combined === 'contradiction') return matchNothing();
        emitted.push(
          emitStepLeaf(state, group.template, group.leaves[0].parentKey, combined, 'pos'),
        );
      } else {
        if (mergedPos !== null) {
          emitted.push(
            emitStepLeaf(state, group.template, group.leaves[0].parentKey, mergedPos, 'pos'),
          );
        }
        if (negHavings.length > 0) {
          emitted.push(
            emitStepLeaf(
              state,
              group.template,
              group.leaves[0].parentKey,
              orHavings(negHavings),
              'neg',
            ),
          );
        }
      }

      replace.set(group.indices[0], emitted);
      for (let j = 1; j < group.indices.length; j++) drop.add(group.indices[j]);
    }

    if (posHavings.length > 0) {
      positiveSteps.push({
        model: group.template.model,
        targetKey: group.template.extract,
        parentKey: group.leaves[0].parentKey,
        whereKey: group.whereKey,
      });
    }
  }

  const merged =
    replace.size > 0
      ? conjuncts.flatMap((c, i) => (drop.has(i) ? [] : (replace.get(i) ?? [c])))
      : conjuncts;
  return andWhere(pruneRedundantSome(merged, positiveSteps, map, model, keyCache));
};

const foldOrSteps = (
  arms: PrismaWhere[],
  state: PrismaBuildState,
  map: LensFieldMap,
  keyCache: WeakMap<object, string | null>,
): PrismaWhere => {
  const groups = groupStepsBySignature(arms, state, keyCache);
  const drop = new Set<number>();
  const replace = new Map<number, PrismaWhere[]>();

  for (const group of groups.values()) {
    const { posHavings, negHavings } = partitionHavings(group, state);
    if (posHavings.length < 2 && negHavings.length < 2) continue;

    const emitted: PrismaWhere[] = [];
    if (posHavings.length >= 2) {
      emitted.push(
        emitStepLeaf(
          state,
          group.template,
          group.leaves[0].parentKey,
          orHavings(posHavings),
          'pos',
        ),
      );
    } else if (posHavings.length === 1) {
      const idx = group.leaves.find((l) => l.polarity === 'pos')?.stepIndex as number;
      emitted.push({ [group.leaves[0].parentKey]: { in: emit({ __step: idx }) } });
    }

    if (negHavings.length >= 2) {
      const res = andHavings(negHavings, map, group.template.model);
      if (res === 'contradiction') return matchAll();
      emitted.push(emitStepLeaf(state, group.template, group.leaves[0].parentKey, res, 'neg'));
    } else if (negHavings.length === 1) {
      const idx = group.leaves.find((l) => l.polarity === 'neg')?.stepIndex as number;
      emitted.push(notLeaf({ [group.leaves[0].parentKey]: { in: emit({ __step: idx }) } }));
    }

    replace.set(group.indices[0], emitted);
    for (let j = 1; j < group.indices.length; j++) drop.add(group.indices[j]);
  }

  if (replace.size === 0) return orWhere(arms);
  return orWhere(arms.flatMap((arm, i) => (drop.has(i) ? [] : (replace.get(i) ?? [arm]))));
};

const walkSteps = (
  where: PrismaWhere,
  state: PrismaBuildState,
  map: LensFieldMap,
  model: string,
  keyCache: WeakMap<object, string | null>,
): PrismaWhere => {
  const keys = Object.keys(where);
  if (keys.length === 0) return where;

  if (keys.length === 1) {
    const key = keys[0];
    if (key === 'NOT') {
      const inner = where.NOT;
      if (isObject(inner)) {
        const next = walkSteps(inner, state, map, model, keyCache);
        return next === inner ? where : foldNotWhere(next, notLeaf(next));
      }
      return where;
    }
    if (key === 'OR' && Array.isArray(where.OR)) {
      if (where.OR.length === 0) return where;
      const nextArms = where.OR.map((arm) =>
        isObject(arm) ? walkSteps(arm, state, map, model, keyCache) : arm,
      );
      if (nextArms.some((a) => !isObject(a))) return where;
      return foldOrSteps(nextArms as PrismaWhere[], state, map, keyCache);
    }
    const toOne = toOneTarget(map, model, key);
    if (toOne && isObject(where[key])) {
      const val = where[key] as PrismaWhere;
      if ('is' in val && isObject(val.is)) {
        const next = walkSteps(val.is, state, map, toOne, keyCache);
        return next === val.is ? where : wrapToOne(key, next, true);
      }
      if (!('is' in val) && !('isNot' in val)) {
        const next = walkSteps(val, state, map, toOne, keyCache);
        return next === val ? where : wrapToOne(key, next, false);
      }
      return where;
    }
    const toMany = toManyTarget(map, model, key);
    if (toMany && isObject(where[key])) {
      const val = where[key] as PrismaWhere;
      let changed = false;
      const nextVal: PrismaWhere = {};
      for (const [op, inner] of Object.entries(val)) {
        if (TO_MANY_FILTER_KEYS.includes(op) && isObject(inner)) {
          const next = walkSteps(inner, state, map, toMany, keyCache);
          if (next !== inner) changed = true;
          if (op === 'some' && isMatchNothing(next)) return matchNothing();
          if (op === 'none' && isMatchNothing(next)) return matchAll();
          nextVal[op] = next;
        } else {
          nextVal[op] = inner;
        }
      }
      return changed ? { [key]: nextVal } : where;
    }
    if (key !== 'AND') return where;
  }

  const conjuncts = conjunctsOf(where).map((c) => walkSteps(c, state, map, model, keyCache));
  if (conjuncts.some(isMatchNothing)) return matchNothing();
  return foldAndSteps(conjuncts, state, map, model, keyCache);
};

/**
 * Post-`foldRelations` optimizer over `GroupByStep` references:
 * - Merges sibling `groupBy` steps on the same `(parentKey, targetModel, extract, where)` under
 *   `AND` and `OR` (including safe `pos ∧ neg` merges when every negative aggregate is non-null).
 * - Tightens `_sum`/`_avg`/`_count` numeric bounds in `having`, collapsing contradictions to
 *   `matchNothing()` with zero `groupBy` steps.
 * - Drops redundant `{ [rel]: { some: W } }` / `{ some: {} }` beside a positive `groupBy` on `(rel, W)`.
 */
export const foldGroupBySteps = (
  where: PrismaWhere,
  state: PrismaBuildState,
  map: LensFieldMap | undefined,
  model: string | undefined,
): PrismaWhere => {
  if (!map || !model || state.steps.length === 0) return where;
  return walkSteps(where, state, map, model, new WeakMap());
};
