import { separatedKey } from '@inixiative/field-map';
import {
  factorCommonConjuncts,
  normalizeScalarValue,
  type ScalarMembershipKind,
  type ScalarMembershipLiteral,
  scalarMembershipKind,
  unionScalarValues,
} from './algebra';
import { hasNoOperand } from './field';
import { ArrayOperator, Operator } from './operator';
import {
  ARRAY_POSITIVE_COUNT_OPERATORS,
  HOLDS_ON_ABSENT_OPERATORS,
  HOLDS_ON_NO_ROWS_OPERATORS,
  NON_NULL_EXISTENCE_OPERATORS,
  POSITIVE_MEMBERSHIP_OPERATORS,
} from './operatorCatalog';
import { parseScopeRef } from './scope';
import { allOf, anyOf, canonicalKey, conditionShape, isPlainGroup, mapCondition } from './traverse';
import type { ArrayRule, Condition, DateRule, IfThenElse, Rule, WindowFields } from './types';
import { hasWindow } from './window';

type MembershipKind = ScalarMembershipKind | 'boolean';
type MembershipLiteral = ScalarMembershipLiteral | boolean;

type PlainMembershipLeaf = {
  field: string;
  kind: MembershipKind;
  caseInsensitive: boolean | undefined;
  coerceType: Rule['coerceType'];
  values: MembershipLiteral[];
  bucket: string;
};

const PLAIN_MEMBERSHIP_KEYS = new Set([
  'field',
  'operator',
  'value',
  'caseInsensitive',
  'coerceType',
]);

const hasNoError = (node: Record<string, unknown>): boolean => node.error === undefined;

const isPlainDottedPath = (field: string): boolean =>
  field !== '' && !field.includes('[') && !field.includes(']') && parseScopeRef(field) === null;

const addPathAndPrefixes = (target: Set<string>, field: string): void => {
  target.add(field);
  let dot = field.indexOf('.');
  while (dot !== -1) {
    target.add(field.slice(0, dot));
    dot = field.indexOf('.', dot + 1);
  }
};

/** Plain dotted paths that MUST be non-null/defined for `condition` to evaluate to true on every
 *  rail (`check`, `toSql`, `toWhereSql`, `toPrisma`). */
const guaranteedPresentPaths = (condition: Condition): Set<string> => {
  const out = new Set<string>();
  if (typeof condition === 'boolean') return out;
  const shape = conditionShape(condition);
  if (shape === 'all') {
    if (!Array.isArray((condition as { all?: unknown }).all)) return out;
    for (const arm of (condition as { all: Condition[] }).all) {
      for (const path of guaranteedPresentPaths(arm)) out.add(path);
    }
    return out;
  }
  if (shape === 'any') {
    const arms = (condition as { any?: unknown }).any;
    if (!Array.isArray(arms) || arms.length === 0) return out;
    const first = guaranteedPresentPaths(arms[0] as Condition);
    if (first.size === 0) return out;
    for (let i = 1; i < arms.length; i++) {
      const next = guaranteedPresentPaths(arms[i] as Condition);
      for (const path of first) {
        if (!next.has(path)) first.delete(path);
      }
      if (first.size === 0) return out;
    }
    return first;
  }
  if (shape === 'field') {
    const rule = condition as Rule;
    if (typeof rule.field !== 'string' || !isPlainDottedPath(rule.field)) return out;
    if (NON_NULL_EXISTENCE_OPERATORS.includes(rule.operator)) {
      addPathAndPrefixes(out, rule.field);
      return out;
    }
    if (HOLDS_ON_ABSENT_OPERATORS.includes(rule.operator)) return out;
    if (rule.path !== undefined || rule.bind !== undefined || !('value' in rule)) return out;
    if (hasNoOperand(rule, rule.value)) return out;
    if (rule.operator === Operator.equals && (rule.value === null || rule.value === undefined))
      return out;
    if (
      rule.operator === Operator.in &&
      (!Array.isArray(rule.value) ||
        rule.value.length === 0 ||
        rule.value.some((v) => v === null || v === undefined))
    )
      return out;
    addPathAndPrefixes(out, rule.field);
    return out;
  }
  if (shape === 'date') {
    const rule = condition as DateRule;
    if (typeof rule.field !== 'string' || !isPlainDottedPath(rule.field)) return out;
    if (!HOLDS_ON_ABSENT_OPERATORS.includes(rule.dateOperator)) addPathAndPrefixes(out, rule.field);
    return out;
  }
  if (shape === 'array') {
    const rule = condition as ArrayRule;
    if (typeof rule.field !== 'string' || !isPlainDottedPath(rule.field) || hasWindow(rule))
      return out;
    if (
      !HOLDS_ON_NO_ROWS_OPERATORS.includes(rule.arrayOperator) ||
      (ARRAY_POSITIVE_COUNT_OPERATORS.includes(rule.arrayOperator) &&
        typeof rule.count === 'number' &&
        rule.count >= 1)
    ) {
      addPathAndPrefixes(out, rule.field);
    }
    return out;
  }
  return out;
};

const plainExistsField = (arm: Condition): string | null => {
  if (typeof arm !== 'object' || arm === null) return null;
  if (conditionShape(arm) !== 'field') return null;
  const node = arm as Record<string, unknown>;
  if (
    !hasNoError(node) ||
    node.operator !== Operator.exists ||
    typeof node.field !== 'string' ||
    !isPlainDottedPath(node.field)
  )
    return null;
  return node.field;
};

const membershipKind = (value: unknown): MembershipKind | null =>
  typeof value === 'boolean' ? 'boolean' : scalarMembershipKind(value);

const normalizeMembershipValue = (v: MembershipLiteral): MembershipLiteral =>
  typeof v === 'boolean' ? v : normalizeScalarValue(v);

const asPlainMembershipLeaf = (arm: Condition): PlainMembershipLeaf | 'empty-in' | null => {
  if (typeof arm !== 'object' || arm === null) return null;
  if (conditionShape(arm) !== 'field') return null;
  const rule = arm as Rule & Record<string, unknown>;
  if (
    typeof rule.field !== 'string' ||
    !POSITIVE_MEMBERSHIP_OPERATORS.includes(rule.operator) ||
    !('value' in rule)
  )
    return null;
  // Allowlist keys so unknown/extra properties (error, path, bind, offset, fuzzy, etc.) are never dropped.
  const keys = Object.keys(rule);
  if (Reflect.ownKeys(rule).length !== keys.length) return null;
  for (const key of keys) {
    if (!PLAIN_MEMBERSHIP_KEYS.has(key)) return null;
  }

  const bucketFor = (kind: MembershipKind): string =>
    separatedKey(
      rule.field,
      kind,
      rule.caseInsensitive === undefined ? 'u' : rule.caseInsensitive ? '1' : '0',
      rule.coerceType ?? '',
    );

  if (rule.operator === Operator.equals) {
    const kind = membershipKind(rule.value);
    if (!kind) return null;
    return {
      field: rule.field,
      kind,
      caseInsensitive: rule.caseInsensitive,
      coerceType: rule.coerceType,
      values: [normalizeMembershipValue(rule.value as MembershipLiteral)],
      bucket: bucketFor(kind),
    };
  }

  // Operator.in
  if (!Array.isArray(rule.value)) return null;
  if (rule.value.length === 0) return 'empty-in';
  let kind: MembershipKind | null = null;
  const values: MembershipLiteral[] = [];
  for (const item of rule.value) {
    const itemKind = membershipKind(item);
    if (!itemKind) return null;
    if (kind === null) kind = itemKind;
    else if (kind !== itemKind) return null;
    values.push(normalizeMembershipValue(item as MembershipLiteral));
  }
  return {
    field: rule.field,
    kind: kind as MembershipKind,
    caseInsensitive: rule.caseInsensitive,
    coerceType: rule.coerceType,
    values,
    bucket: bucketFor(kind as MembershipKind),
  };
};

const buildMembershipLeaf = (
  meta: Pick<PlainMembershipLeaf, 'field' | 'caseInsensitive' | 'coerceType'>,
  values: MembershipLiteral[],
): Condition => {
  if (values.length === 0) return false;
  return {
    field: meta.field,
    operator: values.length === 1 ? Operator.equals : Operator.in,
    value: values.length === 1 ? values[0] : values,
    ...(meta.caseInsensitive !== undefined ? { caseInsensitive: meta.caseInsensitive } : {}),
    ...(meta.coerceType !== undefined ? { coerceType: meta.coerceType } : {}),
  } as Condition;
};

const valueCompareKey = (v: MembershipLiteral, ci: boolean): MembershipLiteral =>
  ci && typeof v === 'string' ? v.toLowerCase() : v;

const groupMembershipLeaves = (
  arms: readonly Condition[],
): Map<string, { indices: number[]; leaves: PlainMembershipLeaf[] }> => {
  const byBucket = new Map<string, { indices: number[]; leaves: PlainMembershipLeaf[] }>();
  for (let i = 0; i < arms.length; i++) {
    const parsed = asPlainMembershipLeaf(arms[i]);
    if (!parsed || parsed === 'empty-in') continue;
    let group = byBucket.get(parsed.bucket);
    if (!group) {
      group = { indices: [], leaves: [] };
      byBucket.set(parsed.bucket, group);
    }
    group.indices.push(i);
    group.leaves.push(parsed);
  }
  return byBucket;
};

const unionMembershipLeaves = (leaves: PlainMembershipLeaf[]): Condition | null => {
  const first = leaves[0];
  // Never merge booleans into `in: [true, false]` — Prisma's BoolFilter has no `in`/`notIn`.
  if (first.kind === 'boolean') return null;
  const ci = first.kind === 'string' && first.caseInsensitive === true;
  const merged = unionScalarValues(
    leaves.map((leaf) => leaf.values as ScalarMembershipLiteral[]),
    ci,
  );
  return buildMembershipLeaf(first, merged);
};

/**
 * Intersect same-bucket `equals`/`in` leaves under `all`.
 * Without a field map, bare string literals could target a DateTime/Decimal column or carry a
 * coercing `coerceType` (e.g. `'2026-01-01T00:00:00Z'` vs `'2026-01-01T00:00:00.000Z'`, or `'01'`
 * vs `'1'` under `coerceType: 'Int'`), so disjoint strings only collapse to `false` when
 * `coerceType === 'String'`; otherwise only strictly-subsumed superset arms drop.
 */
const intersectMembershipLeaves = (
  leaves: PlainMembershipLeaf[],
  indices: readonly number[],
  dropIdx: Set<number>,
  replaceIdx: Map<number, Condition>,
): 'contradiction' | 'changed' | 'unchanged' => {
  const first = leaves[0];
  const exactKind =
    (first.kind === 'number' &&
      (first.coerceType === undefined ||
        first.coerceType === 'Int' ||
        first.coerceType === 'Float' ||
        first.coerceType === 'BigInt' ||
        first.coerceType === 'Decimal' ||
        first.coerceType === 'String')) ||
    (first.kind === 'boolean' &&
      (first.coerceType === undefined || first.coerceType === 'Boolean')) ||
    (first.kind === 'string' && first.coerceType === 'String');

  if (exactKind) {
    if (first.kind === 'string' && first.caseInsensitive === undefined) {
      let ciCommon = new Set<string>(leaves[0].values.map((v) => (v as string).toLowerCase()));
      for (let i = 1; i < leaves.length; i++) {
        const next = new Set<string>(leaves[i].values.map((v) => (v as string).toLowerCase()));
        ciCommon = new Set([...ciCommon].filter((k) => next.has(k)));
        if (ciCommon.size === 0) return 'contradiction';
      }
      return dropSubsetSupersets(leaves, indices, false, dropIdx);
    }
    const ci = first.kind === 'string' && first.caseInsensitive === true;
    let common = new Map<MembershipLiteral, MembershipLiteral>();
    for (const v of leaves[0].values) {
      const k = valueCompareKey(v, ci);
      if (!common.has(k)) common.set(k, v);
    }
    for (let i = 1; i < leaves.length; i++) {
      const allowed = new Set<MembershipLiteral>(
        leaves[i].values.map((v) => valueCompareKey(v, ci)),
      );
      const next = new Map<MembershipLiteral, MembershipLiteral>();
      for (const [k, v] of common) {
        if (allowed.has(k)) next.set(k, v);
      }
      common = next;
      if (common.size === 0) return 'contradiction';
    }
    replaceIdx.set(indices[0], buildMembershipLeaf(first, [...common.values()]));
    for (let j = 1; j < indices.length; j++) dropIdx.add(indices[j]);
    return 'changed';
  }

  // Non-exact strings (no map): only drop strictly-subsumed superset arms (`x = 'a' AND x IN ['a', 'b']` → `x = 'a'`).
  const ci = first.kind === 'string' && first.caseInsensitive === true;
  return dropSubsetSupersets(leaves, indices, ci, dropIdx);
};

const dropSubsetSupersets = (
  leaves: readonly PlainMembershipLeaf[],
  indices: readonly number[],
  ci: boolean,
  dropIdx: Set<number>,
): 'changed' | 'unchanged' => {
  const keySets = leaves.map(
    (leaf) => new Set<MembershipLiteral>(leaf.values.map((v) => valueCompareKey(v, ci))),
  );
  let changed = false;
  for (let i = 0; i < leaves.length; i++) {
    for (let j = 0; j < leaves.length; j++) {
      if (i === j || dropIdx.has(indices[j])) continue;
      const small = keySets[j];
      const large = keySets[i];
      if (small.size > large.size) continue;
      if (small.size === large.size && j > i) continue;
      let isSubset = true;
      for (const k of small) {
        if (!large.has(k)) {
          isSubset = false;
          break;
        }
      }
      if (isSubset) {
        dropIdx.add(indices[i]);
        changed = true;
        break;
      }
    }
  }
  return changed ? 'changed' : 'unchanged';
};

const isPlainUnwindowedArray = (arm: Condition): arm is ArrayRule & { field: string } => {
  if (typeof arm !== 'object' || arm === null) return false;
  if (conditionShape(arm) !== 'array') return false;
  const rule = arm as ArrayRule & Record<string, unknown>;
  return (
    hasNoError(rule) &&
    typeof rule.field === 'string' &&
    rule.field !== '' &&
    !hasWindow(rule as WindowFields)
  );
};

type KeyCache = WeakMap<object, string | null>;

/** Shared flatten + constant fold + dedup + boolean absorption prologue for `all` and `any`. */
const flattenAndAbsorb = (
  kind: 'all' | 'any',
  rawArms: readonly Condition[],
  cache: KeyCache,
): Condition[] | boolean => {
  const identity = kind === 'all';
  const absorber = !identity;
  const opposite = identity ? 'any' : 'all';
  const flat: Condition[] = [];
  const seen = new Set<string>();

  const push = (arm: Condition): boolean => {
    if (arm === absorber) return true;
    if (arm === identity) return false;
    if (isPlainGroup(arm, kind)) {
      for (const child of arm[kind]) if (push(child)) return true;
      return false;
    }
    if (isPlainGroup(arm, opposite) && arm[opposite].length === 0) return true;
    if (asPlainMembershipLeaf(arm) === 'empty-in') return identity;
    const key = canonicalKey(arm, cache);
    if (key === null) {
      flat.push(arm);
      return false;
    }
    if (!seen.has(key)) {
      seen.add(key);
      flat.push(arm);
    }
    return false;
  };

  for (const arm of rawArms) if (push(arm)) return absorber;
  if (flat.length <= 1) return flat;

  // Absorption: `A ∧ (A ∨ B) → A` and `A ∨ (A ∧ B) → A`.
  return flat.filter((arm) => {
    if (!isPlainGroup(arm, opposite)) return true;
    for (const child of arm[opposite]) {
      const k = canonicalKey(child, cache);
      if (k !== null && seen.has(k)) return false;
    }
    return true;
  });
};

const simplifyAll = (rawArms: readonly Condition[], cache: KeyCache): Condition => {
  const prepared = flattenAndAbsorb('all', rawArms, cache);
  if (typeof prepared === 'boolean') return prepared;
  let arms = prepared;
  if (arms.length <= 1) return allOf(arms);

  // 1. Intersect plain same-field equals/in leaves (or drop strictly-subsumed supersets).
  const byBucket = groupMembershipLeaves(arms);
  let membershipChanged = false;
  const dropIdx = new Set<number>();
  const replaceIdx = new Map<number, Condition>();
  for (const group of byBucket.values()) {
    if (group.leaves.length < 2) continue;
    const outcome = intersectMembershipLeaves(group.leaves, group.indices, dropIdx, replaceIdx);
    if (outcome === 'contradiction') return false;
    if (outcome === 'changed') membershipChanged = true;
  }
  if (membershipChanged) {
    arms = arms.flatMap((arm, i) => (dropIdx.has(i) ? [] : [replaceIdx.get(i) ?? arm]));
  }
  if (arms.length <= 1) return allOf(arms);

  // 2. Merge plain unwindowed same-field arrayOperator arms (`none`/`all`, `notEmpty`+`any`, `empty` contradiction).
  const arrayByField = new Map<
    string,
    {
      empty: number[];
      notEmpty: number[];
      anyIdx: number[];
      none: { index: number; condition: Condition }[];
      allRules: { index: number; condition: Condition }[];
    }
  >();
  for (let i = 0; i < arms.length; i++) {
    const arm = arms[i];
    if (!isPlainUnwindowedArray(arm)) continue;
    let entry = arrayByField.get(arm.field);
    if (!entry) {
      entry = { empty: [], notEmpty: [], anyIdx: [], none: [], allRules: [] };
      arrayByField.set(arm.field, entry);
    }
    if (arm.arrayOperator === ArrayOperator.empty) entry.empty.push(i);
    else if (arm.arrayOperator === ArrayOperator.notEmpty) entry.notEmpty.push(i);
    else if (arm.arrayOperator === ArrayOperator.any && arm.condition !== undefined)
      entry.anyIdx.push(i);
    else if (arm.arrayOperator === ArrayOperator.none && arm.condition !== undefined)
      entry.none.push({ index: i, condition: arm.condition });
    else if (arm.arrayOperator === ArrayOperator.all && arm.condition !== undefined)
      entry.allRules.push({ index: i, condition: arm.condition });
  }
  if (arrayByField.size > 0) {
    const arrDrop = new Set<number>();
    const arrReplace = new Map<number, Condition>();
    for (const [field, entry] of arrayByField) {
      if (entry.empty.length > 0 && (entry.notEmpty.length > 0 || entry.anyIdx.length > 0))
        return false;
      if (entry.anyIdx.length > 0) {
        for (const idx of entry.notEmpty) arrDrop.add(idx);
      }
      if (entry.none.length >= 2) {
        const mergedCond = simplifyAny(
          entry.none.map((e) => e.condition),
          cache,
        );
        arrReplace.set(entry.none[0].index, {
          field,
          arrayOperator: ArrayOperator.none,
          condition: mergedCond,
        } as Condition);
        for (let j = 1; j < entry.none.length; j++) arrDrop.add(entry.none[j].index);
      }
      if (entry.allRules.length >= 2) {
        const mergedCond = simplifyAll(
          entry.allRules.map((e) => e.condition),
          cache,
        );
        arrReplace.set(entry.allRules[0].index, {
          field,
          arrayOperator: ArrayOperator.all,
          condition: mergedCond,
        } as Condition);
        for (let j = 1; j < entry.allRules.length; j++) arrDrop.add(entry.allRules[j].index);
      }
    }
    if (arrDrop.size > 0 || arrReplace.size > 0) {
      arms = arms.flatMap((arm, i) => (arrDrop.has(i) ? [] : [arrReplace.get(i) ?? arm]));
    }
  }
  if (arms.length <= 1) return allOf(arms);

  // 3. Redundant `exists` subsumption: drop `{ field: p, operator: 'exists' }` when another arm
  //    already guarantees `p` is present and non-null.
  let hasExists = false;
  for (const arm of arms) {
    if (plainExistsField(arm) !== null) {
      hasExists = true;
      break;
    }
  }
  if (hasExists) {
    const presentCounts = new Map<string, number>();
    const armPresent = arms.map((arm) => {
      const set = guaranteedPresentPaths(arm);
      for (const p of set) presentCounts.set(p, (presentCounts.get(p) ?? 0) + 1);
      return set;
    });
    const kept: Condition[] = [];
    for (let i = 0; i < arms.length; i++) {
      const existsField = plainExistsField(arms[i]);
      if (existsField !== null && (presentCounts.get(existsField) ?? 0) > 1) {
        for (const p of armPresent[i]) presentCounts.set(p, (presentCounts.get(p) ?? 1) - 1);
        continue;
      }
      kept.push(arms[i]);
    }
    arms = kept;
  }

  return allOf(arms);
};

const simplifyAny = (rawArms: readonly Condition[], cache: KeyCache): Condition => {
  const prepared = flattenAndAbsorb('any', rawArms, cache);
  if (typeof prepared === 'boolean') return prepared;
  let arms = prepared;
  if (arms.length <= 1) return anyOf(arms);

  // 1. Union plain same-field scalar equals/in leaves (`x = 'a' OR x = 'b'` → `x IN ['a', 'b']`).
  const byBucket = groupMembershipLeaves(arms);
  const dropIdx = new Set<number>();
  const replaceIdx = new Map<number, Condition>();
  for (const group of byBucket.values()) {
    if (group.leaves.length < 2) continue;
    const merged = unionMembershipLeaves(group.leaves);
    if (merged === null) continue;
    replaceIdx.set(group.indices[0], merged);
    for (let j = 1; j < group.indices.length; j++) dropIdx.add(group.indices[j]);
  }
  if (dropIdx.size > 0) {
    arms = arms.flatMap((arm, i) => (dropIdx.has(i) ? [] : [replaceIdx.get(i) ?? arm]));
  }
  if (arms.length <= 1) return anyOf(arms);

  // 2. Merge plain unwindowed same-field `arrayOperator: 'any'` (and `notEmpty` absorption).
  const arrayByField = new Map<
    string,
    { notEmpty: number[]; anys: { index: number; condition: Condition }[] }
  >();
  for (let i = 0; i < arms.length; i++) {
    const arm = arms[i];
    if (!isPlainUnwindowedArray(arm)) continue;
    if (
      arm.arrayOperator !== ArrayOperator.notEmpty &&
      !(arm.arrayOperator === ArrayOperator.any && arm.condition !== undefined)
    )
      continue;
    let entry = arrayByField.get(arm.field);
    if (!entry) {
      entry = { notEmpty: [], anys: [] };
      arrayByField.set(arm.field, entry);
    }
    if (arm.arrayOperator === ArrayOperator.notEmpty) entry.notEmpty.push(i);
    else entry.anys.push({ index: i, condition: arm.condition as Condition });
  }
  if (arrayByField.size > 0) {
    const arrDrop = new Set<number>();
    const arrReplace = new Map<number, Condition>();
    for (const [field, entry] of arrayByField) {
      if (entry.notEmpty.length > 0) {
        for (const item of entry.anys) arrDrop.add(item.index);
      } else if (entry.anys.length >= 2) {
        const mergedCond = simplifyAny(
          entry.anys.map((e) => e.condition),
          cache,
        );
        arrReplace.set(entry.anys[0].index, {
          field,
          arrayOperator: ArrayOperator.any,
          condition: mergedCond,
        } as Condition);
        for (let j = 1; j < entry.anys.length; j++) arrDrop.add(entry.anys[j].index);
      }
    }
    if (arrDrop.size > 0 || arrReplace.size > 0) {
      arms = arms.flatMap((arm, i) => (arrDrop.has(i) ? [] : [arrReplace.get(i) ?? arm]));
    }
  }
  if (arms.length <= 1) return anyOf(arms);

  // 3. Common-factor extraction: `(X AND A) OR (X AND B)` → `X AND (A OR B)`.
  //    Each iteration strictly decreases arm count by merging >= 2 arms into 1.
  const factored = factorCommonConjuncts(arms, {
    conjunctsOf: (arm) => (isPlainGroup(arm, 'all') ? arm.all : [arm]),
    keyOf: (node) => canonicalKey(node, cache),
    combine: (factor, residuals) => simplifyAll([factor, simplifyAny(residuals, cache)], cache),
    allOf,
    identity: () => true,
  });
  if (factored !== null) return simplifyAny(factored, cache);

  return anyOf(arms);
};

const simplifyIf = (node: IfThenElse & Record<string, unknown>, cache: KeyCache): Condition => {
  if (!hasNoError(node)) return node;
  if (node.if === true) return node.then;
  if (node.if === false) return node.else !== undefined ? node.else : true;
  if (node.then === true) {
    return node.else === undefined ? true : simplifyAny([node.if, node.else], cache);
  }
  if (node.else === true) {
    return { if: node.if, then: node.then };
  }
  if (node.else !== undefined) {
    const thenKey = canonicalKey(node.then, cache);
    if (thenKey !== null && thenKey === canonicalKey(node.else, cache)) return node.then;
  }
  return node;
};

const simplifyArray = (node: ArrayRule & Record<string, unknown>): Condition => {
  if (!hasNoError(node) || hasWindow(node as WindowFields)) return node;
  // `none(false)` and `all(true)` stay untouched: `check()` rejects primitive arrays with an error
  // string, so folding them to `true` would diverge on non-object arrays.
  if (node.arrayOperator === ArrayOperator.any && node.condition === false) return false;
  return node;
};

/**
 * Algebraically simplify a condition for evaluation or compilation, preserving exact semantics
 * across `check`, `toSql`, `toWhereSql`, and `toPrisma`:
 * - folds constants (`true`/`false`, empty groups, constant `if`/`then`/`else` and `any: false`),
 * - flattens nested `all`/`any` and deduplicates structurally identical arms,
 * - applies boolean absorption (`A ∧ (A ∨ B) → A`, `A ∨ (A ∧ B) → A`),
 * - drops redundant `exists` conjuncts subsumed by a sibling requiring the same path or child,
 * - merges/intersects plain same-field `equals`/`in` literals (dropping subsumed supersets and
 *   folding contradictions on exact scalar kinds),
 * - merges plain unwindowed same-field `arrayOperator` arms (`any` under `any`; `none`/`all` under `all`),
 * - factors common conjuncts out of `any` (`(X ∧ A) ∨ (X ∧ B) → X ∧ (A ∨ B)`).
 *
 * Intended for evaluation/compilation paths, never for mutating authored rules.
 */
export const simplifyCondition = (condition: Condition): Condition => {
  const cache: KeyCache = new WeakMap();
  return mapCondition(condition, {
    after: (node) => {
      const shape = conditionShape(node);
      if (shape === 'all' && hasNoError(node) && Array.isArray(node.all))
        return simplifyAll(node.all as Condition[], cache);
      if (shape === 'any' && hasNoError(node) && Array.isArray(node.any))
        return simplifyAny(node.any as Condition[], cache);
      if (shape === 'if') return simplifyIf(node as IfThenElse & Record<string, unknown>, cache);
      if (shape === 'array') return simplifyArray(node as ArrayRule & Record<string, unknown>);
      if (shape === 'field' && asPlainMembershipLeaf(node as Condition) === 'empty-in')
        return false;
      return node as Condition;
    },
  });
};
