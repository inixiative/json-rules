import { fieldOf, separatedKey } from '@inixiative/field-map';
import {
  factorCommonConjuncts,
  normalizeScalarValue,
  type ScalarMembershipLiteral,
  scalarMembershipKind,
  unionScalarValues,
} from '../algebra';
import { isJsonEntry } from '../fieldMap/entry';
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
import { isEmitted } from './sentinels';
import type { PrismaWhere } from './types';

/**
 * Optimizes a compiled Prisma `where` tree using schema-aware relation and boolean algebra:
 * - Folds sibling positive to-one relation filters under BOTH `AND` and `OR` into one filter
 *   object (Prisma emits one join per relation-filter object).
 * - Folds sibling to-many `some` filters under `OR` and `none` filters under `AND` into a single
 *   `EXISTS` / `NOT EXISTS` subquery.
 * - Drops dead `{ rel: { is: null } }` `OR` arms beside a sibling requiring `rel` present, and
 *   drops redundant `{ col: { not: null } }` conjuncts beside a positive non-null filter on `col`.
 * - Collapses impossible/vacuous relation and `NOT` filters (`toOne: { OR: [] }`,
 *   `toMany: { some: { OR: [] } }`, `toMany: { none: { OR: [] } }`, `NOT: {}`, `NOT: { OR: [] }`).
 * - Deduplicates identical sibling conjuncts/disjuncts, applies boolean absorption, merges
 *   sibling non-Json scalar/enum `equals`/`in` filters under `OR`, intersects exact scalar/enum
 *   `equals`/`in` filters under `AND`, and factors common conjuncts out of `OR`
 *   (`(X AND A) OR (X AND B)` → `X AND (A OR B)`).
 *
 * Only relations and columns the map declares fold; without a map nothing folds. `is: null`,
 * `isNot`, and bare `{}` stay untouched. A where with nothing to fold comes back as the same object.
 */
type FoldContext = {
  map: LensFieldMap;
  keys: WeakMap<object, string | null>;
  /** Compound nodes already folded at `model` in this call — avoids O(N²) re-descent after factoring. */
  done: WeakMap<object, string>;
};

export const foldRelationFilters = (
  where: PrismaWhere,
  map: LensFieldMap | undefined,
  model: string | undefined,
): PrismaWhere => {
  if (!map || !model) return where;
  const ctx: FoldContext = { map, keys: new WeakMap(), done: new WeakMap() };
  return foldAt(where, ctx, model);
};

type Relation = { key: string; isForm: boolean; inner: PrismaWhere };

const isObject = (value: unknown): value is PrismaWhere =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

const toOneTarget = (map: LensFieldMap, model: string, key: string): string | null => {
  const entry = fieldOf(map, model, key);
  return entry?.kind === 'object' && !entry.isList ? entry.type : null;
};

const toManyTarget = (map: LensFieldMap, model: string, key: string): string | null => {
  const entry = fieldOf(map, model, key);
  return entry?.kind === 'object' && entry.isList ? entry.type : null;
};

const TO_MANY: readonly string[] = ['some', 'every', 'none'];

const POSITIVE_FILTER_KEYS = new Set([
  'gt',
  'gte',
  'lt',
  'lte',
  'contains',
  'startsWith',
  'endsWith',
  'has',
  'hasEvery',
  'hasSome',
]);

// Scalar types where distinct JS primitive values always compare unequal in Prisma/Postgres
// (excludes DateTime, Decimal, Json, Bytes where distinct encodings can compare equal).
const EXACT_INTERSECTION_TYPES = new Set(['String', 'Int', 'BigInt', 'Float', 'Boolean']);

// A where as the list of its conjuncts: one per key, an AND's own conjuncts flattened in.
const conjunctsOf = (where: PrismaWhere): PrismaWhere[] => {
  const keys = Object.keys(where);
  if (keys.length === 1 && keys[0] !== 'AND') return [where];
  const out: PrismaWhere[] = [];
  for (const key of keys) {
    const value = where[key];
    if (key !== 'AND') {
      out.push({ [key]: value });
      continue;
    }
    const arms = Array.isArray(value) ? value : [value];
    for (const arm of arms) {
      if (isObject(arm)) {
        for (const inner of conjunctsOf(arm)) out.push(inner);
      } else {
        out.push({ AND: arm });
      }
    }
  }
  return out;
};

// A single-key conjunct filtering a to-one relation to a row that is there: its bare form with at
// least one conjunct, or `is` with a filter.
const asRelation = (conjunct: PrismaWhere, map: LensFieldMap, model: string): Relation | null => {
  const keys = Object.keys(conjunct);
  if (keys.length !== 1 || !toOneTarget(map, model, keys[0])) return null;
  const value = conjunct[keys[0]];
  if (!isObject(value)) return null;
  const valueKeys = Object.keys(value);
  if (valueKeys.includes('isNot')) return null;
  if (valueKeys.includes('is'))
    return valueKeys.length === 1 && isObject(value.is)
      ? { key: keys[0], isForm: true, inner: value.is }
      : null;
  return conjunctsOf(value).length ? { key: keys[0], isForm: false, inner: value } : null;
};

// A single-key to-many filter `{ [rel]: { [op]: inner } }` (`some` or `none`).
const asToManyOp = (
  clause: PrismaWhere,
  op: 'some' | 'none',
  map: LensFieldMap,
  model: string,
): { key: string; target: string; inner: PrismaWhere } | null => {
  const keys = Object.keys(clause);
  if (keys.length !== 1) return null;
  const target = toManyTarget(map, model, keys[0]);
  if (!target) return null;
  const value = clause[keys[0]];
  if (!isObject(value)) return null;
  const valueKeys = Object.keys(value);
  if (valueKeys.length !== 1 || valueKeys[0] !== op) return null;
  const inner = value[op];
  return isObject(inner) ? { key: keys[0], target, inner } : null;
};

// The relation paths a conjunct requires to be there: a to-one filter's relation, and every path
// its own conjuncts require below it.
const requiredPaths = (conjunct: PrismaWhere, map: LensFieldMap, model: string): string[] => {
  const relation = asRelation(conjunct, map, model);
  if (!relation) return [];
  const target = toOneTarget(map, model, relation.key) as string;
  const innerConjuncts = conjunctsOf(relation.inner);
  const out = [relation.key];
  for (const inner of innerConjuncts) {
    for (const path of requiredPaths(inner, map, target)) out.push(`${relation.key}.${path}`);
  }
  return out;
};

// The relation path an OR arm asks to be absent: a chain of to-one filters ending in `is: null`.
const absentPath = (arm: unknown, map: LensFieldMap, model: string): string | null => {
  if (!isObject(arm)) return null;
  const keys = Object.keys(arm);
  if (keys.length !== 1) return null;
  const target = toOneTarget(map, model, keys[0]);
  const value = arm[keys[0]];
  if (!target || !isObject(value)) return null;
  const valueKeys = Object.keys(value);
  if (valueKeys.length === 1 && valueKeys[0] === 'is' && value.is === null) return keys[0];
  const deeper = absentPath(value, map, target);
  return deeper ? `${keys[0]}.${deeper}` : null;
};

// Whether a single-key conjunct is `{ [col]: { not: null } }` on a non-Json scalar/enum column.
const notNullScalarField = (
  conjunct: PrismaWhere,
  map: LensFieldMap,
  model: string,
): string | null => {
  const keys = Object.keys(conjunct);
  if (keys.length !== 1) return null;
  const entry = fieldOf(map, model, keys[0]);
  if (!entry || entry.kind === 'object' || isJsonEntry(entry)) return null;
  const val = conjunct[keys[0]];
  if (!isObject(val)) return null;
  const vKeys = Object.keys(val);
  return vKeys.length === 1 && vKeys[0] === 'not' && val.not === null ? keys[0] : null;
};

// Whether a single-key conjunct strictly requires a non-Json scalar/enum column to be non-null.
const positiveNonNullScalarField = (
  conjunct: PrismaWhere,
  map: LensFieldMap,
  model: string,
): string | null => {
  const keys = Object.keys(conjunct);
  if (keys.length !== 1) return null;
  const entry = fieldOf(map, model, keys[0]);
  if (!entry || entry.kind === 'object' || isJsonEntry(entry)) return null;
  const val = conjunct[keys[0]];
  if (isEmitted(val)) return null;
  if (!isObject(val)) return val !== null && val !== undefined ? keys[0] : null;
  for (const [k, v] of Object.entries(val)) {
    if (k === 'mode' || isEmitted(v)) continue;
    if (k === 'equals' && v !== null && v !== undefined) return keys[0];
    if (
      k === 'in' &&
      Array.isArray(v) &&
      v.length > 0 &&
      !v.some((item) => item === null || item === undefined || isEmitted(item))
    )
      return keys[0];
    if (POSITIVE_FILTER_KEYS.has(k) && v !== null && v !== undefined) return keys[0];
  }
  return null;
};

type ScalarMembership = {
  field: string;
  mode: string | undefined;
  kind: 'string' | 'number' | 'boolean';
  values: (ScalarMembershipLiteral | boolean)[];
  bucket: string;
};

// Plain `{ [field]: { equals: v, mode? } }` or `{ [field]: { in: [...], mode? } }` on a non-Json
// non-list scalar/enum column with primitive values (never sentinel refs).
// - `forUnion: true` (under OR): excludes Boolean (Prisma BoolFilter has no `in`/`notIn`).
// - `forUnion: false` (under AND): restricts to exact-equality column types so DateTime/Decimal
//   representations are never falsely flagged as contradictory.
const asScalarMembership = (
  arm: PrismaWhere,
  map: LensFieldMap,
  model: string,
  forUnion: boolean,
): ScalarMembership | null => {
  const keys = Object.keys(arm);
  if (keys.length !== 1) return null;
  const field = keys[0];
  const entry = fieldOf(map, model, field);
  if (!entry || entry.kind === 'object' || entry.isList || isJsonEntry(entry)) return null;
  if (forUnion) {
    if (entry.type === 'Boolean') return null;
  } else if (entry.kind !== 'enum' && !EXACT_INTERSECTION_TYPES.has(entry.type)) {
    return null;
  }
  const filter = arm[field];
  if (!isObject(filter)) return null;
  const fKeys = Object.keys(filter);
  let opKey: 'equals' | 'in' | null = null;
  let mode: string | undefined;
  for (const k of fKeys) {
    if (k === 'equals' || k === 'in') {
      if (opKey !== null) return null;
      opKey = k;
    } else if (k === 'mode') {
      if (typeof filter.mode !== 'string') return null;
      mode = filter.mode;
    } else {
      return null;
    }
  }
  if (!opKey) return null;
  const raw = filter[opKey];
  if (isEmitted(raw)) return null;
  const classify = (v: unknown): 'string' | 'number' | 'boolean' | null =>
    !forUnion && typeof v === 'boolean' ? 'boolean' : scalarMembershipKind(v);
  const normalize = (v: ScalarMembershipLiteral | boolean): ScalarMembershipLiteral | boolean =>
    typeof v === 'boolean' ? v : normalizeScalarValue(v);

  if (opKey === 'equals') {
    const kind = classify(raw);
    if (!kind) return null;
    const val = normalize(raw as ScalarMembershipLiteral | boolean);
    return { field, mode, kind, values: [val], bucket: separatedKey(field, kind, mode ?? '') };
  }
  if (!Array.isArray(raw) || raw.length === 0) return null;
  let kind: 'string' | 'number' | 'boolean' | null = null;
  const values: (ScalarMembershipLiteral | boolean)[] = [];
  for (const item of raw) {
    const k = classify(item);
    if (!k) return null;
    if (kind === null) kind = k;
    else if (kind !== k) return null;
    values.push(normalize(item as ScalarMembershipLiteral | boolean));
  }
  return {
    field,
    mode,
    kind: kind as 'string' | 'number' | 'boolean',
    values,
    bucket: separatedKey(field, kind as string, mode ?? ''),
  };
};

// Each entry of an object mapped — the same object when no entry changes.
const mapEntries = (
  where: PrismaWhere,
  fn: (key: string, value: unknown) => unknown,
): PrismaWhere => {
  const keys = Object.keys(where);
  let out: PrismaWhere | null = null;
  for (let i = 0; i < keys.length; i++) {
    const key = keys[i];
    const value = where[key];
    const next = fn(key, value);
    if (next !== value) {
      if (out === null) {
        out = {};
        for (let j = 0; j < i; j++) out[keys[j]] = where[keys[j]];
      }
      out[key] = next;
    } else if (out !== null) {
      out[key] = value;
    }
  }
  return out ?? where;
};

const foldList = (value: unknown[], ctx: FoldContext, model: string): unknown[] => {
  let out: unknown[] | null = null;
  for (let i = 0; i < value.length; i++) {
    const arm = value[i];
    const next = isObject(arm) ? foldAt(arm, ctx, model) : arm;
    if (next !== arm) {
      if (out === null) out = value.slice(0, i);
      out.push(next);
    } else if (out !== null) {
      out.push(arm);
    }
  }
  return out ?? value;
};

/** Wrap a folded to-one inner filter, collapsing match-nothing and guarding bare `{}`. */
const wrapToOne = (key: string, inner: PrismaWhere, isForm: boolean): PrismaWhere => {
  if (isMatchNothing(inner)) return matchNothing();
  if (isForm || isMatchAll(inner)) return { [key]: { is: inner } };
  return { [key]: inner };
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
      TO_MANY.includes(op) && isObject(inner) ? foldAt(inner, ctx, entry.type) : inner,
    );
  const keys = Object.keys(value);
  if (keys.length === 0) return value;
  if (keys.length === 1 && (keys[0] === 'is' || keys[0] === 'isNot'))
    return mapEntries(value, (_, inner) =>
      isObject(inner) ? foldAt(inner, ctx, entry.type) : inner,
    );
  const folded = foldAt(value, ctx, entry.type);
  // A non-empty bare to-one filter required the relation to exist; if its inner folded to `{}`,
  // wrap in `{ is: {} }` so Prisma does not treat bare `{ rel: {} }` as a no-op admitting NULLs.
  return isMatchAll(folded) ? { is: {} } : folded;
};

// Simplify a single-key filter after its children have been folded.
const simplifySingleKey = (
  where: PrismaWhere,
  key: string,
  ctx: FoldContext,
  model: string,
): PrismaWhere => {
  if (key === 'NOT') return foldNotWhere(where.NOT, where);
  if (key === 'OR' && Array.isArray(where.OR)) return foldOr(where, ctx, model);
  const rel = asRelation(where, ctx.map, model);
  if (rel && isMatchNothing(rel.inner)) return matchNothing();
  const some = asToManyOp(where, 'some', ctx.map, model);
  if (some && isMatchNothing(some.inner)) return matchNothing();
  const none = asToManyOp(where, 'none', ctx.map, model);
  if (none && isMatchNothing(none.inner)) return matchAll();
  return where;
};

// Each of a where's children folded at the model it reads, collapsing impossible/vacuous relation
// and NOT filters.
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

// An OR conjunct's dead arms dropped, given the paths its siblings require: null when none drops;
// `[matchNothing()]` when every arm dropped (unsatisfiable).
const pruneOr = (
  conjunct: PrismaWhere,
  present: Set<string>,
  map: LensFieldMap,
  model: string,
): PrismaWhere[] | null => {
  if (!isPlainWhereGroup(conjunct, 'OR')) return null;
  const arms = conjunct.OR as unknown[];
  const kept = arms.filter((arm) => {
    const path = absentPath(arm, map, model);
    return path === null || !present.has(path);
  });
  if (kept.length === arms.length) return null;
  if (kept.length === 0) return [matchNothing()];
  return kept.length === 1 && isObject(kept[0])
    ? conjunctsOf(kept[0])
    : [orWhere(kept as PrismaWhere[])];
};

const foldOr = (where: PrismaWhere, ctx: FoldContext, model: string): PrismaWhere => {
  const { map } = ctx;
  const raw = where.OR as unknown[];
  if (raw.length === 0) return where;

  // Flatten nested ORs and fold each arm first; bail if a non-object entry is present.
  const flat: PrismaWhere[] = [];
  let changed = false;
  let bail = false;
  const pushArm = (arm: unknown): boolean => {
    if (!isObject(arm)) {
      bail = true;
      return false;
    }
    const folded = foldAt(arm, ctx, model);
    if (folded !== arm) changed = true;
    if (isMatchAll(folded)) return true;
    if (isMatchNothing(folded)) {
      changed = true;
      return false;
    }
    if (isPlainWhereGroup(folded, 'OR')) {
      changed = true;
      for (const child of folded.OR) {
        if (pushArm(child)) return true;
        if (bail) return false;
      }
      return false;
    }
    flat.push(folded);
    return false;
  };
  for (const arm of raw) {
    if (pushArm(arm)) return matchAll();
    if (bail) return where;
  }
  if (flat.length === 0) return matchNothing();
  if (flat.length === 1) return flat[0];

  // Deduplicate structurally identical disjuncts.
  const seen = new Set<string>();
  const deduped: PrismaWhere[] = [];
  for (const arm of flat) {
    const key = canonicalKey(arm, ctx.keys);
    if (key !== null) {
      if (seen.has(key)) {
        changed = true;
        continue;
      }
      seen.add(key);
    }
    deduped.push(arm);
  }
  let arms = deduped;
  if (arms.length === 1) return arms[0];

  // Absorption: drop any AND arm containing an already-present disjunct (`A OR (A AND B)` → `A`).
  const absorbed: PrismaWhere[] = [];
  for (const arm of arms) {
    const c = conjunctsOf(arm);
    if (
      c.length > 1 &&
      c.some((part) => {
        const k = canonicalKey(part, ctx.keys);
        return k !== null && seen.has(k);
      })
    ) {
      changed = true;
      continue;
    }
    absorbed.push(arm);
  }
  arms = absorbed;
  if (arms.length === 1) return arms[0];

  // Classify arms once into to-one relations, to-many `some` filters, and scalar memberships.
  type OrArmKind =
    | { tag: 'toOne'; rel: Relation }
    | { tag: 'some'; key: string }
    | { tag: 'scalar'; membership: ScalarMembership }
    | { tag: 'other'; arm: PrismaWhere };

  const toOneGroups = new Map<string, Relation[]>();
  const someGroups = new Map<string, { target: string; inners: PrismaWhere[] }>();
  const scalarGroups = new Map<string, ScalarMembership[]>();
  const classified: OrArmKind[] = [];
  let hasGroupFold = false;

  for (const arm of arms) {
    const rel = asRelation(arm, map, model);
    if (rel) {
      let group = toOneGroups.get(rel.key);
      if (!group) {
        group = [];
        toOneGroups.set(rel.key, group);
      }
      group.push(rel);
      if (group.length > 1) hasGroupFold = true;
      classified.push({ tag: 'toOne', rel });
      continue;
    }
    const some = asToManyOp(arm, 'some', map, model);
    if (some) {
      let group = someGroups.get(some.key);
      if (!group) {
        group = { target: some.target, inners: [] };
        someGroups.set(some.key, group);
      }
      group.inners.push(some.inner);
      if (group.inners.length > 1) hasGroupFold = true;
      classified.push({ tag: 'some', key: some.key });
      continue;
    }
    const membership = asScalarMembership(arm, map, model, true);
    if (membership) {
      let group = scalarGroups.get(membership.bucket);
      if (!group) {
        group = [];
        scalarGroups.set(membership.bucket, group);
      }
      group.push(membership);
      if (group.length > 1) hasGroupFold = true;
      classified.push({ tag: 'scalar', membership });
      continue;
    }
    classified.push({ tag: 'other', arm });
  }

  if (hasGroupFold) {
    changed = true;
    const emittedToOne = new Set<string>();
    const emittedSome = new Set<string>();
    const emittedScalar = new Set<string>();
    const out: PrismaWhere[] = [];
    for (let i = 0; i < classified.length; i++) {
      const item = classified[i];
      if (item.tag === 'toOne') {
        const group = toOneGroups.get(item.rel.key) as Relation[];
        if (group.length > 1) {
          if (emittedToOne.has(item.rel.key)) continue;
          emittedToOne.add(item.rel.key);
          const target = toOneTarget(map, model, item.rel.key) as string;
          const inner = foldAt(orWhere(group.map((m) => m.inner)), ctx, target);
          out.push(
            wrapToOne(
              item.rel.key,
              inner,
              group.some((m) => m.isForm),
            ),
          );
          continue;
        }
      } else if (item.tag === 'some') {
        const group = someGroups.get(item.key) as { target: string; inners: PrismaWhere[] };
        if (group.inners.length > 1) {
          if (emittedSome.has(item.key)) continue;
          emittedSome.add(item.key);
          const inner = foldAt(orWhere(group.inners), ctx, group.target);
          out.push(isMatchNothing(inner) ? matchNothing() : { [item.key]: { some: inner } });
          continue;
        }
      } else if (item.tag === 'scalar') {
        const group = scalarGroups.get(item.membership.bucket) as ScalarMembership[];
        if (group.length > 1) {
          if (emittedScalar.has(item.membership.bucket)) continue;
          emittedScalar.add(item.membership.bucket);
          const ci = item.membership.kind === 'string' && item.membership.mode === 'insensitive';
          const merged = unionScalarValues(
            group.map((g) => g.values as ScalarMembershipLiteral[]),
            ci,
          );
          const filter =
            merged.length === 1
              ? {
                  equals: merged[0],
                  ...(item.membership.mode ? { mode: item.membership.mode } : {}),
                }
              : { in: merged, ...(item.membership.mode ? { mode: item.membership.mode } : {}) };
          out.push({ [item.membership.field]: filter });
          continue;
        }
      }
      out.push(arms[i]);
    }
    arms = out;
    if (arms.length === 1) return arms[0];
  }

  // Factor common conjuncts across OR arms (`(X AND A) OR (X AND B)` → `X AND (A OR B)`).
  const factored = factorCommonConjuncts(arms, {
    conjunctsOf,
    keyOf: (node) => canonicalKey(node, ctx.keys),
    combine: (factor, residuals) =>
      foldAt(andWhere([factor, foldAt(orWhere(residuals), ctx, model)]), ctx, model),
    allOf: andWhere,
    identity: matchAll,
  });
  if (factored !== null) {
    return foldAt(orWhere(factored), ctx, model);
  }

  const result = changed ? orWhere(arms) : where;
  ctx.done.set(result, model);
  return result;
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

  // Quick check for match-nothing among flattened conjuncts.
  if (conjuncts.some(isMatchNothing)) return matchNothing();

  // Fold any OR conjuncts first so inner to-one folds surface required paths & mergeable siblings.
  for (let i = 0; i < conjuncts.length; i++) {
    const c = conjuncts[i];
    if (isPlainWhereGroup(c, 'OR')) {
      const folded = foldOr(c, ctx, model);
      if (folded !== c) {
        mutated = true;
        if (isMatchNothing(folded)) return matchNothing();
        if (isMatchAll(folded)) {
          conjuncts.splice(i, 1);
          i -= 1;
        } else {
          const expanded = conjunctsOf(folded);
          conjuncts.splice(i, 1, ...expanded);
          i += expanded.length - 1;
        }
      }
    }
  }

  // Dead arms & absent-vs-present contradictions: an OR that drops to one arm becomes a conjunct
  // that may fold, and may itself require a path another conjunct or OR arm asks to be absent.
  if (conjuncts.length > 1) {
    for (let again = true; again; ) {
      again = false;
      const present = new Set<string>();
      for (const c of conjuncts) {
        for (const p of requiredPaths(c, map, model)) present.add(p);
      }
      if (present.size === 0) break;
      const next: PrismaWhere[] = [];
      for (const conjunct of conjuncts) {
        const directAbsent = absentPath(conjunct, map, model);
        if (directAbsent !== null && present.has(directAbsent)) return matchNothing();
        const kept = pruneOr(conjunct, present, map, model);
        if (!kept) {
          next.push(conjunct);
          continue;
        }
        if (kept.some(isMatchNothing)) return matchNothing();
        again = mutated = true;
        for (const k of kept) next.push(k);
      }
      conjuncts = next;
    }
  }

  // Deduplicate identical conjuncts, apply absorption, intersect exact scalar memberships, and
  // drop redundant `{ col: { not: null } }` beside positive non-null filters on the same column.
  if (conjuncts.length > 1) {
    const seen = new Set<string>();
    const deduped: PrismaWhere[] = [];
    for (const c of conjuncts) {
      if (isMatchNothing(c)) return matchNothing();
      if (isMatchAll(c)) {
        mutated = true;
        continue;
      }
      const key = canonicalKey(c, ctx.keys);
      if (key !== null) {
        if (seen.has(key)) {
          mutated = true;
          continue;
        }
        seen.add(key);
      }
      deduped.push(c);
    }
    conjuncts = deduped;

    // Absorption: drop plain OR conjuncts containing an already-present conjunct (`A AND (A OR B)` → `A`).
    if (conjuncts.length > 1 && seen.size > 0) {
      const kept: PrismaWhere[] = [];
      for (const c of conjuncts) {
        if (
          isPlainWhereGroup(c, 'OR') &&
          c.OR.some((arm) => {
            const k = canonicalKey(arm, ctx.keys);
            return k !== null && seen.has(k);
          })
        ) {
          mutated = true;
          continue;
        }
        kept.push(c);
      }
      conjuncts = kept;
    }

    // Schema-aware intersection of exact scalar/enum `equals`/`in` filters (catches contradictions
    // such as `ownerModel = 'Project' AND ownerModel = 'Artifact'`).
    if (conjuncts.length > 1) {
      const byBucket = new Map<string, { indices: number[]; leaves: ScalarMembership[] }>();
      for (let i = 0; i < conjuncts.length; i++) {
        const parsed = asScalarMembership(conjuncts[i], map, model, false);
        if (!parsed) continue;
        let group = byBucket.get(parsed.bucket);
        if (!group) {
          group = { indices: [], leaves: [] };
          byBucket.set(parsed.bucket, group);
        }
        group.indices.push(i);
        group.leaves.push(parsed);
      }
      const dropIdx = new Set<number>();
      const replaceIdx = new Map<number, PrismaWhere>();
      for (const group of byBucket.values()) {
        if (group.leaves.length < 2) continue;
        const first = group.leaves[0];
        const ci = first.kind === 'string' && first.mode === 'insensitive';
        const cmpKey = (v: ScalarMembershipLiteral | boolean) =>
          ci && typeof v === 'string' ? v.toLowerCase() : v;
        let common = new Map<
          ScalarMembershipLiteral | boolean,
          ScalarMembershipLiteral | boolean
        >();
        for (const v of first.values) {
          const k = cmpKey(v);
          if (!common.has(k)) common.set(k, v);
        }
        for (let j = 1; j < group.leaves.length; j++) {
          const allowed = new Set(group.leaves[j].values.map(cmpKey));
          const next = new Map<
            ScalarMembershipLiteral | boolean,
            ScalarMembershipLiteral | boolean
          >();
          for (const [k, v] of common) {
            if (allowed.has(k)) next.set(k, v);
          }
          common = next;
          if (common.size === 0) return matchNothing();
        }
        const merged = [...common.values()];
        const filter =
          merged.length === 1
            ? { equals: merged[0], ...(first.mode ? { mode: first.mode } : {}) }
            : { in: merged, ...(first.mode ? { mode: first.mode } : {}) };
        replaceIdx.set(group.indices[0], { [first.field]: filter });
        for (let j = 1; j < group.indices.length; j++) dropIdx.add(group.indices[j]);
        mutated = true;
      }
      if (dropIdx.size > 0) {
        conjuncts = conjuncts.flatMap((c, i) => (dropIdx.has(i) ? [] : [replaceIdx.get(i) ?? c]));
      }
    }

    // Redundant `{ col: { not: null } }` beside a positive non-null filter on the same scalar column.
    if (conjuncts.length > 1) {
      const positiveFields = new Set<string>();
      for (const c of conjuncts) {
        const field = positiveNonNullScalarField(c, map, model);
        if (field !== null) positiveFields.add(field);
      }
      if (positiveFields.size > 0) {
        const kept: PrismaWhere[] = [];
        for (const c of conjuncts) {
          const notNullField = notNullScalarField(c, map, model);
          if (notNullField !== null && positiveFields.has(notNullField)) {
            mutated = true;
            continue;
          }
          kept.push(c);
        }
        conjuncts = kept;
      }
    }
  }

  // Classify conjuncts once into to-one relations and to-many `none` filters.
  type AndArmKind =
    | { tag: 'toOne'; rel: Relation }
    | { tag: 'none'; key: string }
    | { tag: 'other' };

  const groups = new Map<string, Relation[]>();
  const noneGroups = new Map<string, { target: string; inners: PrismaWhere[] }>();
  const classified: AndArmKind[] = [];
  let hasRelationFold = false;

  for (const conjunct of conjuncts) {
    const relation = asRelation(conjunct, map, model);
    if (relation) {
      let group = groups.get(relation.key);
      if (!group) {
        group = [];
        groups.set(relation.key, group);
      }
      group.push(relation);
      if (group.length > 1) hasRelationFold = true;
      classified.push({ tag: 'toOne', rel: relation });
      continue;
    }
    const none = asToManyOp(conjunct, 'none', map, model);
    if (none) {
      let group = noneGroups.get(none.key);
      if (!group) {
        group = { target: none.target, inners: [] };
        noneGroups.set(none.key, group);
      }
      group.inners.push(none.inner);
      if (group.inners.length > 1) hasRelationFold = true;
      classified.push({ tag: 'none', key: none.key });
      continue;
    }
    classified.push({ tag: 'other' });
  }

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

  const folded = new Set<string>();
  const foldedNone = new Set<string>();
  const out: PrismaWhere[] = [];
  for (let i = 0; i < conjuncts.length; i++) {
    const item = classified[i];
    if (item.tag === 'toOne') {
      const group = groups.get(item.rel.key) as Relation[];
      if (group.length >= 2) {
        // The group lands where its first member stood.
        if (folded.has(item.rel.key)) continue;
        folded.add(item.rel.key);
        const target = toOneTarget(map, model, item.rel.key) as string;
        const inner = foldAt(andWhere(group.map((member) => member.inner)), ctx, target);
        out.push(
          wrapToOne(
            item.rel.key,
            inner,
            group.some((member) => member.isForm),
          ),
        );
        continue;
      }
    } else if (item.tag === 'none') {
      const nGroup = noneGroups.get(item.key) as { target: string; inners: PrismaWhere[] };
      if (nGroup.inners.length >= 2) {
        if (foldedNone.has(item.key)) continue;
        foldedNone.add(item.key);
        const inner = foldAt(orWhere(nGroup.inners), ctx, nGroup.target);
        out.push(isMatchNothing(inner) ? matchAll() : { [item.key]: { none: inner } });
        continue;
      }
    }
    out.push(foldChildren(conjuncts[i], ctx, model));
  }
  const result = andWhere(out);
  ctx.done.set(result, model);
  return result;
};
