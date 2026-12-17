import { fieldOf, separatedKey } from '@inixiative/field-map';
import { isPlainObject } from 'lodash-es';
import {
  normalizeScalarValue,
  type ScalarMembershipLiteral,
  scalarMembershipKind,
} from '../algebra';
import { isJsonEntry } from '../fieldMap/entry';
import type { FieldMapEntry, LensFieldMap } from '../fieldMap/types';
import { COMPILE_COERCED_KINDS, type FieldKind } from '../operatorCatalog';
import { unescapeLikePattern } from '../toSql/quoting';
import { isMatchAll, isMatchNothing, matchNothing } from './logical';
import { isEmitted } from './sentinels';
import type { PrismaWhere } from './types';

export type ToOneFilter = { key: string; hasIsWrapper: boolean; inner: PrismaWhere };

export type ScalarMembership = {
  field: string;
  entry: FieldMapEntry;
  mode: string | undefined;
  kind: 'string' | 'number' | 'boolean';
  values: (ScalarMembershipLiteral | boolean)[];
  bucket: string;
};

export const TO_MANY_FILTER_KEYS: readonly string[] = ['some', 'every', 'none'];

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

export const isObject = (value: unknown): value is PrismaWhere => isPlainObject(value);

export const toOneTarget = (map: LensFieldMap, model: string, key: string): string | null => {
  const entry = fieldOf(map, model, key);
  return entry?.kind === 'object' && !entry.isList ? entry.type : null;
};

export const toManyTarget = (map: LensFieldMap, model: string, key: string): string | null => {
  const entry = fieldOf(map, model, key);
  return entry?.kind === 'object' && entry.isList ? entry.type : null;
};

/** A where as the list of its conjuncts: one per key, with nested AND arms flattened in. */
export const conjunctsOf = (where: PrismaWhere): PrismaWhere[] => {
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

/** Single-key conjunct filtering a to-one relation to a present row (bare non-empty or `is`). */
export const asToOneFilter = (
  conjunct: PrismaWhere,
  map: LensFieldMap,
  model: string,
): ToOneFilter | null => {
  const keys = Object.keys(conjunct);
  if (keys.length !== 1 || !toOneTarget(map, model, keys[0])) return null;
  const value = conjunct[keys[0]];
  if (!isObject(value)) return null;
  const valueKeys = Object.keys(value);
  if (valueKeys.includes('isNot')) return null;
  if (valueKeys.includes('is'))
    return valueKeys.length === 1 && isObject(value.is)
      ? { key: keys[0], hasIsWrapper: true, inner: value.is }
      : null;
  return conjunctsOf(value).length ? { key: keys[0], hasIsWrapper: false, inner: value } : null;
};

/** Single-key to-many filter `{ [rel]: { [op]: inner } }` (`some` or `none`). */
export const asToManyOp = (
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

/** Wrap a folded to-one inner filter, collapsing match-nothing and guarding bare `{}`. */
export const wrapToOne = (key: string, inner: PrismaWhere, hasIsWrapper: boolean): PrismaWhere => {
  if (isMatchNothing(inner)) return matchNothing();
  if (hasIsWrapper || isMatchAll(inner)) return { [key]: { is: inner } };
  return { [key]: inner };
};

/** Relation paths a conjunct requires to be present (to-one relation and required nested paths). */
export const requiredPaths = (
  conjunct: PrismaWhere,
  map: LensFieldMap,
  model: string,
): string[] => {
  const relation = asToOneFilter(conjunct, map, model);
  if (!relation) return [];
  const target = toOneTarget(map, model, relation.key) as string;
  const out = [relation.key];
  for (const inner of conjunctsOf(relation.inner)) {
    for (const path of requiredPaths(inner, map, target)) out.push(`${relation.key}.${path}`);
  }
  return out;
};

/** Relation path a clause asks to be absent: a chain of to-one filters ending in `is: null`. */
export const absentPath = (arm: unknown, map: LensFieldMap, model: string): string | null => {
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

/** Single-key `{ [col]: { not: null } }` on a non-Json scalar/enum column. */
export const notNullScalarField = (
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

/** Single-key `{ [col]: { equals: null } }` (or `{ [col]: null }`) on a non-Json scalar/enum column. */
export const nullScalarField = (
  clause: unknown,
  map: LensFieldMap,
  model: string,
): string | null => {
  if (!isObject(clause)) return null;
  const keys = Object.keys(clause);
  if (keys.length !== 1) return null;
  const entry = fieldOf(map, model, keys[0]);
  if (!entry || entry.kind === 'object' || isJsonEntry(entry)) return null;
  const val = clause[keys[0]];
  if (val === null) return keys[0];
  if (!isObject(val)) return null;
  const vKeys = Object.keys(val);
  return vKeys.length === 1 && vKeys[0] === 'equals' && val.equals === null ? keys[0] : null;
};

/** Single-key conjunct strictly requiring a non-Json scalar/enum column to be non-null. */
export const positiveNonNullScalarField = (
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

/**
 * Plain `{ [field]: { equals: v, mode? } }` or `{ [field]: { in: [...], mode? } }` on a non-Json
 * non-list scalar/enum column with primitive values (never sentinel refs).
 * - `forUnion: true` (OR): excludes `Boolean` (`BoolFilter` has no `in`/`notIn`).
 * - `forUnion: false` (AND): restricts to exact-equality types so `DateTime`/`Decimal` encodings
 *   are never falsely contradicted.
 */
export const asScalarMembership = (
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
  } else if (entry.kind !== 'enum' && !COMPILE_COERCED_KINDS.includes(entry.type as FieldKind)) {
    return null;
  }
  const filter = arm[field];
  if (!isObject(filter)) return null;
  let opKey: 'equals' | 'in' | null = null;
  let mode: string | undefined;
  for (const k of Object.keys(filter)) {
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
    let val = normalize(raw as ScalarMembershipLiteral | boolean);
    // Prisma compiles `{ equals, mode: 'insensitive' }` on non-enum String columns to ILIKE, so
    // `field.ts` escapes `%`, `_`, `\`. Decode back to the literal value so `equals` and `in` share
    // one canonical space; bail if an unescaped wildcard indicates a hand-written ILIKE pattern.
    if (entry.kind !== 'enum' && mode === 'insensitive' && typeof val === 'string') {
      const decoded = unescapeLikePattern(val);
      if (decoded === null) return null;
      val = decoded;
    }
    return {
      field,
      entry,
      mode,
      kind,
      values: [val],
      bucket: separatedKey(field, kind, mode ?? ''),
    };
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
    entry,
    mode,
    kind: kind as 'string' | 'number' | 'boolean',
    values,
    bucket: separatedKey(field, kind as string, mode ?? ''),
  };
};
