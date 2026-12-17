import { fieldOf } from '@inixiative/field-map';
import {
  disjointCaseInsensitive,
  intersectScalarValues,
  type ScalarMembershipLiteral,
  unionScalarValues,
} from '../algebra';
import { type PrismaProvider, supportsQueryMode } from '../engineGlobals';
import { isJsonEntry } from '../fieldMap/entry';
import type { FieldMapEntry, LensFieldMap } from '../fieldMap/types';
import {
  type IntersectedInterval,
  type IntervalAtom,
  type IntervalKind,
  type IntervalPoint,
  intersectIntervalAtoms,
  intervalNumberOf,
  subsumedDisjunctionIndices,
} from '../interval';
import { type FieldKind, INTEGER_KINDS, NUMERIC_KINDS } from '../operatorCatalog';
import { escapeLikePattern } from '../toSql/quoting';
import { canonicalKey } from '../traverse';
import { isPlainWhereGroup, orWhere } from './logical';
import { isEmitted } from './sentinels';
import type { PrismaWhere } from './types';
import {
  asScalarMembership,
  conjunctsOf,
  isObject,
  notNullScalarField,
  nullScalarField,
  positiveNonNullScalarField,
  type ScalarMembership,
} from './wherePredicates';

const isDiscreteKind = (type: string): boolean => INTEGER_KINDS.includes(type as FieldKind);

const intervalInfoOf = (
  entry: FieldMapEntry | undefined,
): { kind: IntervalKind; discrete: boolean } | null => {
  if (entry?.kind !== 'scalar' || entry.isList || isJsonEntry(entry)) return null;
  if (entry.type === 'DateTime') return { kind: 'date', discrete: false };
  if (entry.type !== 'Decimal' && NUMERIC_KINDS.includes(entry.type as FieldKind)) {
    return { kind: 'number', discrete: isDiscreteKind(entry.type) };
  }
  return null;
};

/** Parse a Prisma filter object `{ gt/gte/lt/lte/equals/in/not/notIn }` into `IntervalAtom`s. */
export const parsePrismaIntervalFilter = (
  filter: PrismaWhere,
  kind: IntervalKind,
  options: { allowNot: boolean; allowSet: boolean },
): IntervalAtom[] | null => {
  if (isEmitted(filter)) return null;
  const fKeys = Object.keys(filter);
  if (fKeys.length === 0) return null;
  const atoms: IntervalAtom[] = [];
  for (const k of fKeys) {
    const raw = filter[k];
    if (isEmitted(raw)) return null;
    if (k === 'gt' || k === 'gte') {
      if (intervalNumberOf(raw, kind) === null) return null;
      atoms.push({ kind: 'lower', value: raw as IntervalPoint, inclusive: k === 'gte' });
    } else if (k === 'lt' || k === 'lte') {
      if (intervalNumberOf(raw, kind) === null) return null;
      atoms.push({ kind: 'upper', value: raw as IntervalPoint, inclusive: k === 'lte' });
    } else if (k === 'equals') {
      if (intervalNumberOf(raw, kind) === null) return null;
      atoms.push({ kind: 'equals', value: raw as IntervalPoint });
    } else if (options.allowSet && k === 'in') {
      if (!Array.isArray(raw) || raw.length === 0) return null;
      for (const item of raw) if (intervalNumberOf(item, kind) === null) return null;
      atoms.push({ kind: 'in', values: raw as IntervalPoint[] });
    } else if (options.allowNot && k === 'not') {
      if (intervalNumberOf(raw, kind) === null) return null;
      atoms.push({ kind: 'notEquals', value: raw as IntervalPoint });
    } else if (options.allowNot && options.allowSet && k === 'notIn') {
      if (!Array.isArray(raw) || raw.length === 0) return null;
      for (const item of raw) if (intervalNumberOf(item, kind) === null) return null;
      atoms.push({ kind: 'notIn', values: raw as IntervalPoint[] });
    } else {
      return null;
    }
  }
  return atoms;
};

/** Turn a non-empty `IntersectedInterval` into Prisma filter objects (wrapped by `wrap`). */
export const emitPrismaIntervalFilters = (
  res: Exclude<IntersectedInterval, { empty: true }>,
  wrap: (filter: Record<string, unknown>) => PrismaWhere,
): PrismaWhere[] => {
  if (res.exact !== null) {
    return [wrap(res.exact.length === 1 ? { equals: res.exact[0] } : { in: res.exact })];
  }
  const out: PrismaWhere[] = [];
  const rangeFilter: Record<string, unknown> = {};
  if (res.lower) rangeFilter[res.lower.inclusive ? 'gte' : 'gt'] = res.lower.value;
  if (res.upper) rangeFilter[res.upper.inclusive ? 'lte' : 'lt'] = res.upper.value;
  if (Object.keys(rangeFilter).length > 0) out.push(wrap(rangeFilter));
  if (res.excluded.length === 1) out.push(wrap({ not: res.excluded[0] }));
  else if (res.excluded.length > 1) out.push(wrap({ notIn: res.excluded }));
  return out;
};

/** Parse a single-key ordered/equality/exclusion Prisma scalar filter into `IntervalAtom`s. */
const extractIntervalAtoms = (
  clause: PrismaWhere,
  map: LensFieldMap,
  model: string,
  allowNot: boolean,
): { field: string; kind: IntervalKind; discrete: boolean; atoms: IntervalAtom[] } | null => {
  const keys = Object.keys(clause);
  if (keys.length !== 1) return null;
  const field = keys[0];
  const info = intervalInfoOf(fieldOf(map, model, field));
  if (!info) return null;
  const filter = clause[field];
  if (!isObject(filter)) return null;
  const atoms = parsePrismaIntervalFilter(filter, info.kind, { allowNot, allowSet: true });
  return atoms ? { field, kind: info.kind, discrete: info.discrete, atoms } : null;
};

type NegatedRange = {
  field: string;
  min: IntervalPoint;
  max: IntervalPoint;
  minNum: number;
  maxNum: number;
};

/** Parse `{ NOT: { [col]: { gte: a, lte: b } } }` on `DateTime` / `Int` / `BigInt`. */
const extractNegatedRange = (
  where: PrismaWhere,
  map: LensFieldMap,
  model: string,
): NegatedRange | null => {
  const keys = Object.keys(where);
  if (keys.length !== 1 || keys[0] !== 'NOT' || !isObject(where.NOT)) return null;
  const inner = where.NOT;
  const innerKeys = Object.keys(inner);
  if (innerKeys.length !== 1) return null;
  const col = innerKeys[0];
  const entry = fieldOf(map, model, col);
  if (
    entry?.kind !== 'scalar' ||
    entry.isList ||
    (entry.type !== 'DateTime' && !isDiscreteKind(entry.type))
  )
    return null;
  const filter = inner[col];
  if (!isObject(filter)) return null;
  const fKeys = Object.keys(filter);
  if (fKeys.length !== 2 || !('gte' in filter) || !('lte' in filter)) return null;
  const kind: IntervalKind = entry.type === 'DateTime' ? 'date' : 'number';
  if (isEmitted(filter.gte) || isEmitted(filter.lte)) return null;
  const minNum = intervalNumberOf(filter.gte, kind);
  const maxNum = intervalNumberOf(filter.lte, kind);
  if (minNum === null || maxNum === null || minNum > maxNum) return null;
  return {
    field: col,
    min: filter.gte as IntervalPoint,
    max: filter.lte as IntervalPoint,
    minNum,
    maxNum,
  };
};

/** Emit a Prisma `equals` or `in` filter, re-escaping LIKE wildcards on insensitive non-enum `equals`. */
const emitMembershipFilter = (
  first: ScalarMembership,
  values: readonly (ScalarMembershipLiteral | boolean)[],
): PrismaWhere => {
  const modeProp = first.mode ? { mode: first.mode } : {};
  if (values.length === 1) {
    let val = values[0];
    if (first.entry.kind !== 'enum' && first.mode === 'insensitive' && typeof val === 'string') {
      val = escapeLikePattern(val);
    }
    return { [first.field]: { equals: val, ...modeProp } };
  }
  return { [first.field]: { in: [...values], ...modeProp } };
};

/** Intersect a tightened positive interval against sibling `NOT: { [col]: { gte, lte } }` ranges. */
const applyNegatedRanges = (
  initial: Exclude<IntersectedInterval, { empty: true }>,
  baseAtoms: IntervalAtom[],
  negs: readonly { index: number; range: NegatedRange }[],
  discrete: boolean,
): 'contradiction' | { res: Exclude<IntersectedInterval, { empty: true }>; consumed: number[] } => {
  let res = initial;
  const consumed: number[] = [];

  if (res.exact !== null) {
    let exactValues = res.exact;
    for (const { index: negIdx, range } of negs) {
      const kind: IntervalKind = range.min instanceof Date ? 'date' : 'number';
      exactValues = exactValues.filter((v) => {
        const n = intervalNumberOf(v, kind);
        return n === null || n < range.minNum || n > range.maxNum;
      });
      consumed.push(negIdx);
      if (exactValues.length === 0) return 'contradiction';
    }
    return { res: { empty: false, exact: exactValues }, consumed };
  }

  let atoms = baseAtoms;
  const remaining = [...negs];
  for (let progress = true; progress && remaining.length > 0; ) {
    progress = false;
    if (res.exact !== null) {
      const exactNext = applyNegatedRanges(res, atoms, remaining, discrete);
      if (exactNext === 'contradiction') return 'contradiction';
      for (const idx of exactNext.consumed) consumed.push(idx);
      return { res: exactNext.res, consumed };
    }
    if (res.lower === null && res.upper === null) break;
    const lo = res.lower;
    const hi = res.upper;
    for (let i = 0; i < remaining.length; i++) {
      const { index: negIdx, range } = remaining[i];
      const disjointLeft =
        hi !== null && (hi.num < range.minNum || (hi.num === range.minNum && !hi.inclusive));
      const disjointRight =
        lo !== null && (lo.num > range.maxNum || (lo.num === range.maxNum && !lo.inclusive));
      if (disjointLeft || disjointRight) {
        consumed.push(negIdx);
        remaining.splice(i, 1);
        i -= 1;
        progress = true;
        continue;
      }
      if (lo !== null && hi !== null && lo.num >= range.minNum && hi.num <= range.maxNum) {
        return 'contradiction';
      }
      const cutsLeft = lo !== null && lo.num >= range.minNum && lo.num <= range.maxNum;
      const cutsRight = hi !== null && hi.num >= range.minNum && hi.num <= range.maxNum;
      if (cutsLeft || cutsRight) {
        atoms = [
          ...atoms,
          cutsLeft
            ? { kind: 'lower', value: range.max, inclusive: false }
            : { kind: 'upper', value: range.min, inclusive: false },
        ];
        const next = intersectIntervalAtoms(atoms, { discrete });
        if (next.empty) return 'contradiction';
        res = next;
        consumed.push(negIdx);
        remaining.splice(i, 1);
        progress = true;
        break;
      }
    }
  }
  return { res, consumed };
};

/**
 * Drop dead `{ [col]: { equals: null } }` arms from sibling `OR`s (and detect direct null
 * contradictions in `AND`) whenever a sibling guarantees `col` is non-null.
 */
export const pruneDeadScalarNulls = (
  conjuncts: PrismaWhere[],
  map: LensFieldMap,
  model: string,
): 'contradiction' | { conjuncts: PrismaWhere[]; changed: boolean } => {
  const nonNullFields = new Set<string>();
  for (const c of conjuncts) {
    const pos = positiveNonNullScalarField(c, map, model);
    if (pos !== null) nonNullFields.add(pos);
    const nn = notNullScalarField(c, map, model);
    if (nn !== null) nonNullFields.add(nn);
  }
  if (nonNullFields.size === 0) return { conjuncts, changed: false };

  let changed = false;
  const out: PrismaWhere[] = [];
  for (const c of conjuncts) {
    const directNull = nullScalarField(c, map, model);
    if (directNull !== null && nonNullFields.has(directNull)) return 'contradiction';
    if (isPlainWhereGroup(c, 'OR')) {
      const kept = c.OR.filter((arm) => {
        const nullCol = nullScalarField(arm, map, model);
        return nullCol === null || !nonNullFields.has(nullCol);
      });
      if (kept.length !== c.OR.length) {
        if (kept.length === 0) return 'contradiction';
        changed = true;
        if (kept.length === 1 && isObject(kept[0])) {
          for (const inner of conjunctsOf(kept[0])) out.push(inner);
        } else {
          out.push(orWhere(kept));
        }
        continue;
      }
    }
    out.push(c);
  }
  return { conjuncts: changed ? out : conjuncts, changed };
};

const foldAndIntervals = (
  conjuncts: PrismaWhere[],
  map: LensFieldMap,
  model: string,
): 'contradiction' | { conjuncts: PrismaWhere[]; changed: boolean } => {
  const intervalGroups = new Map<
    string,
    { discrete: boolean; indices: number[]; atoms: IntervalAtom[] }
  >();
  const negatedRangesByField = new Map<string, Array<{ index: number; range: NegatedRange }>>();

  for (let i = 0; i < conjuncts.length; i++) {
    const neg = extractNegatedRange(conjuncts[i], map, model);
    if (neg) {
      const list = negatedRangesByField.get(neg.field) ?? [];
      list.push({ index: i, range: neg });
      negatedRangesByField.set(neg.field, list);
      continue;
    }
    const parsed = extractIntervalAtoms(conjuncts[i], map, model, true);
    if (!parsed) continue;
    const group = intervalGroups.get(parsed.field) ?? {
      discrete: parsed.discrete,
      indices: [],
      atoms: [],
    };
    group.indices.push(i);
    for (const atom of parsed.atoms) group.atoms.push(atom);
    intervalGroups.set(parsed.field, group);
  }

  const drop = new Set<number>();
  const replace = new Map<number, PrismaWhere[]>();
  for (const [field, group] of intervalGroups) {
    const negs = negatedRangesByField.get(field) ?? [];
    if (group.indices.length < 2 && group.atoms.length < 2 && negs.length === 0) continue;
    let res = intersectIntervalAtoms(group.atoms, { discrete: group.discrete });
    if (res.empty) return 'contradiction';

    let consumedNegIndices: number[] = [];
    if (negs.length > 0) {
      const applied = applyNegatedRanges(res, group.atoms, negs, group.discrete);
      if (applied === 'contradiction') return 'contradiction';
      res = applied.res;
      consumedNegIndices = applied.consumed;
    }

    const emitted = emitPrismaIntervalFilters(res, (filter) => ({ [field]: filter }));
    if (
      consumedNegIndices.length === 0 &&
      emitted.length === group.indices.length &&
      emitted.every((e, idx) => canonicalKey(e) === canonicalKey(conjuncts[group.indices[idx]]))
    )
      continue;
    replace.set(group.indices[0], emitted);
    for (let j = 1; j < group.indices.length; j++) drop.add(group.indices[j]);
    for (const negIdx of consumedNegIndices) drop.add(negIdx);
  }

  if (replace.size === 0) return { conjuncts, changed: false };
  return {
    conjuncts: conjuncts.flatMap((c, i) => (drop.has(i) ? [] : (replace.get(i) ?? [c]))),
    changed: true,
  };
};

const foldAndMembership = (
  conjuncts: PrismaWhere[],
  map: LensFieldMap,
  model: string,
  provider: PrismaProvider | undefined,
): 'contradiction' | { conjuncts: PrismaWhere[]; changed: boolean } => {
  if (conjuncts.length <= 1) return { conjuncts, changed: false };
  const byBucket = new Map<string, { indices: number[]; leaves: ScalarMembership[] }>();
  for (let i = 0; i < conjuncts.length; i++) {
    const parsed = asScalarMembership(conjuncts[i], map, model, false);
    if (!parsed) continue;
    const group = byBucket.get(parsed.bucket) ?? { indices: [], leaves: [] };
    group.indices.push(i);
    group.leaves.push(parsed);
    byBucket.set(parsed.bucket, group);
  }

  const drop = new Set<number>();
  const replace = new Map<number, PrismaWhere>();
  const hasExplicitQueryMode = provider !== undefined && supportsQueryMode(provider);
  for (const { indices, leaves } of byBucket.values()) {
    if (leaves.length < 2) continue;
    const first = leaves[0];
    const ci = first.kind === 'string' && first.mode === 'insensitive';
    // On MySQL/SQLite (`!hasExplicitQueryMode`), `mode` is omitted because collation may be
    // case-insensitive — only contradict strings when disjoint case-insensitively.
    if (first.kind === 'string' && first.entry.kind !== 'enum' && !hasExplicitQueryMode && !ci) {
      if (disjointCaseInsensitive(leaves.map((l) => l.values as string[]))) return 'contradiction';
      continue;
    }
    const merged = intersectScalarValues(
      leaves.map((l) => l.values),
      ci,
    );
    if (merged.length === 0) return 'contradiction';
    replace.set(indices[0], emitMembershipFilter(first, merged));
    for (let j = 1; j < indices.length; j++) drop.add(indices[j]);
  }
  if (drop.size === 0) return { conjuncts, changed: false };
  return {
    conjuncts: conjuncts.flatMap((c, i) => (drop.has(i) ? [] : [replace.get(i) ?? c])),
    changed: true,
  };
};

const pruneRedundantNotNulls = (
  conjuncts: PrismaWhere[],
  map: LensFieldMap,
  model: string,
): { conjuncts: PrismaWhere[]; changed: boolean } => {
  if (conjuncts.length <= 1) return { conjuncts, changed: false };
  const positiveFields = new Set<string>();
  for (const c of conjuncts) {
    const field = positiveNonNullScalarField(c, map, model);
    if (field !== null) positiveFields.add(field);
  }
  if (positiveFields.size === 0) return { conjuncts, changed: false };
  const kept: PrismaWhere[] = [];
  let changed = false;
  for (const c of conjuncts) {
    const notNull = notNullScalarField(c, map, model);
    if (notNull !== null && positiveFields.has(notNull)) {
      changed = true;
      continue;
    }
    kept.push(c);
  }
  return { conjuncts: changed ? kept : conjuncts, changed };
};

/**
 * Schema-aware scalar/date folding under `AND`:
 * 1. Tightens/merges `Int`/`BigInt`/`Float`/`DateTime` bounds & narrows sibling `NOT` ranges.
 * 2. Intersects exact scalar/enum `equals`/`in` (respecting MySQL/SQLite collation and LIKE escaping).
 * 3. Drops redundant `{ [col]: { not: null } }` beside a positive non-null filter on `col`.
 */
export const foldAndScalars = (
  rawConjuncts: PrismaWhere[],
  map: LensFieldMap,
  model: string,
  provider: PrismaProvider | undefined,
): 'contradiction' | { conjuncts: PrismaWhere[]; changed: boolean } => {
  const intervals = foldAndIntervals(rawConjuncts, map, model);
  if (intervals === 'contradiction') return 'contradiction';
  const membership = foldAndMembership(intervals.conjuncts, map, model, provider);
  if (membership === 'contradiction') return 'contradiction';
  const pruned = pruneRedundantNotNulls(membership.conjuncts, map, model);
  return {
    conjuncts: pruned.conjuncts,
    changed: intervals.changed || membership.changed || pruned.changed,
  };
};

/**
 * Schema-aware scalar/date folding under `OR`:
 * 1. Drops impossible reversed `{ gte, lte }` arms and ordered bounds subsumed by a wider sibling.
 * 2. Merges sibling non-Json non-Boolean scalar/enum `equals`/`in` arms into one `in` filter.
 */
export const foldOrScalars = (
  rawArms: PrismaWhere[],
  map: LensFieldMap,
  model: string,
): { arms: PrismaWhere[]; changed: boolean } => {
  let arms = rawArms;
  let changed = false;

  // 1. Subsumed DateTime / Int / BigInt / Float bounds under OR (`>= 5 OR >= 2` → `>= 2`).
  const deadRangeIndices = new Set<number>();
  const byIntervalField = new Map<string, { indices: number[]; atoms: IntervalAtom[] }>();
  for (let i = 0; i < arms.length; i++) {
    const parsed = extractIntervalAtoms(arms[i], map, model, false);
    if (!parsed) continue;
    let atom: IntervalAtom | null = null;
    if (parsed.atoms.length === 1) {
      atom = parsed.atoms[0];
    } else if (parsed.atoms.length === 2) {
      const a0 = parsed.atoms[0];
      const a1 = parsed.atoms[1];
      const lower =
        a0.kind === 'lower' && a0.inclusive ? a0 : a1.kind === 'lower' && a1.inclusive ? a1 : null;
      const upper =
        a0.kind === 'upper' && a0.inclusive ? a0 : a1.kind === 'upper' && a1.inclusive ? a1 : null;
      if (lower && upper) {
        const loNum = intervalNumberOf(lower.value, parsed.kind);
        const hiNum = intervalNumberOf(upper.value, parsed.kind);
        if (loNum !== null && hiNum !== null) {
          if (loNum > hiNum) {
            deadRangeIndices.add(i);
            continue;
          }
          atom = { kind: 'range', min: lower.value, max: upper.value };
        }
      }
    }
    if (!atom) continue;
    const group = byIntervalField.get(parsed.field) ?? { indices: [], atoms: [] };
    group.indices.push(i);
    group.atoms.push(atom);
    byIntervalField.set(parsed.field, group);
  }

  const dropSubsumed = new Set<number>(deadRangeIndices);
  for (const group of byIntervalField.values()) {
    if (group.atoms.length < 2) continue;
    for (const localIdx of subsumedDisjunctionIndices(group.atoms)) {
      dropSubsumed.add(group.indices[localIdx]);
    }
  }
  if (dropSubsumed.size > 0) {
    arms = arms.filter((_, i) => !dropSubsumed.has(i));
    changed = true;
    if (arms.length <= 1) return { arms, changed };
  }

  // 2. Merge sibling scalar/enum `equals`/`in` arms into one `in` filter.
  const scalarGroups = new Map<string, { indices: number[]; leaves: ScalarMembership[] }>();
  for (let i = 0; i < arms.length; i++) {
    const parsed = asScalarMembership(arms[i], map, model, true);
    if (!parsed) continue;
    const group = scalarGroups.get(parsed.bucket) ?? { indices: [], leaves: [] };
    group.indices.push(i);
    group.leaves.push(parsed);
    scalarGroups.set(parsed.bucket, group);
  }
  const scalarDrop = new Set<number>();
  const scalarReplace = new Map<number, PrismaWhere>();
  for (const { indices, leaves } of scalarGroups.values()) {
    if (leaves.length < 2) continue;
    const first = leaves[0];
    const ci = first.kind === 'string' && first.mode === 'insensitive';
    const merged = unionScalarValues(
      leaves.map((l) => l.values as ScalarMembershipLiteral[]),
      ci,
    );
    scalarReplace.set(indices[0], emitMembershipFilter(first, merged));
    for (let j = 1; j < indices.length; j++) scalarDrop.add(indices[j]);
  }
  if (scalarDrop.size === 0) return { arms, changed };
  return {
    arms: arms.flatMap((arm, i) => (scalarDrop.has(i) ? [] : [scalarReplace.get(i) ?? arm])),
    changed: true,
  };
};
