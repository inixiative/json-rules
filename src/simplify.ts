import { separatedKey } from '@inixiative/field-map';
import {
  disjointCaseInsensitive,
  factorCommonConjuncts,
  intersectScalarValues,
  normalizeBooleanArms,
  normalizeScalarValue,
  type ScalarMembershipKind,
  type ScalarMembershipLiteral,
  scalarMembershipKind,
  unionScalarValues,
} from './algebra';
import { hasNoOperand } from './field';
import {
  type IntervalAtom,
  type IntervalKind,
  type IntervalPoint,
  intersectIntervalAtoms,
  intervalNumberOf,
  subsumedDisjunctionIndices,
} from './interval';
import { ArrayOperator, DateOperator, Operator } from './operator';
import {
  ARRAY_POSITIVE_COUNT_OPERATORS,
  comparatorOf,
  type FieldKind,
  HOLDS_ON_ABSENT_OPERATORS,
  HOLDS_ON_NO_ROWS_OPERATORS,
  NEGATED_OPERATORS,
  NON_NULL_EXISTENCE_OPERATORS,
  NUMERIC_KINDS,
  POSITIVE_MEMBERSHIP_OPERATORS,
} from './operatorCatalog';
import { parseScopeRef } from './scope';
import { allOf, anyOf, canonicalKey, conditionShape, isPlainGroup, mapCondition } from './traverse';
import type { ArrayRule, Condition, DateRule, IfThenElse, Rule, WindowFields } from './types';
import { hasWindow } from './window';

type KeyCache = WeakMap<object, string | null>;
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

type IntervalRuleLeaf = {
  bucket: string;
  family: 'field' | 'date' | 'aggregate';
  discrete: boolean;
  atom: IntervalAtom;
  template: Record<string, unknown>;
};

const PLAIN_MEMBERSHIP_KEYS = new Set([
  'field',
  'operator',
  'value',
  'caseInsensitive',
  'coerceType',
]);
const PLAIN_DATE_KEYS = new Set(['field', 'dateOperator', 'value']);
const PLAIN_AGGREGATE_KEYS = new Set([
  'field',
  'aggregate',
  'operator',
  'value',
  'condition',
  'filter',
  'orderBy',
  'take',
  'skip',
  'coerceType',
]);
const isNumericKind = (coerce: string | undefined): boolean =>
  coerce !== undefined && NUMERIC_KINDS.includes(coerce as FieldKind);

const hasNoError = (node: Record<string, unknown>): boolean => node.error === undefined;

const hasOnlyKeys = (obj: Record<string, unknown>, allowed: Set<string>): boolean => {
  const keys = Object.keys(obj);
  if (Reflect.ownKeys(obj).length !== keys.length) return false;
  return keys.every((k) => allowed.has(k));
};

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

/** Plain dotted paths that MUST be non-null/defined for `condition` to evaluate to true on every rail. */
const guaranteedPresentPaths = (condition: Condition): Set<string> => {
  const out = new Set<string>();
  if (typeof condition === 'boolean') return out;
  const shape = conditionShape(condition);
  if (shape === 'all') {
    const arms = (condition as { all?: unknown }).all;
    if (!Array.isArray(arms)) return out;
    for (const arm of arms as Condition[]) {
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
      for (const path of first) if (!next.has(path)) first.delete(path);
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
  if (typeof arm !== 'object' || arm === null || conditionShape(arm) !== 'field') return null;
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

const plainNullField = (arm: Condition): string | null => {
  if (typeof arm !== 'object' || arm === null || conditionShape(arm) !== 'field') return null;
  const node = arm as Record<string, unknown>;
  if (!hasNoError(node) || typeof node.field !== 'string' || !isPlainDottedPath(node.field))
    return null;
  if (node.operator === Operator.notExists) return node.field;
  if (
    node.operator === Operator.equals &&
    node.value === null &&
    hasOnlyKeys(node, PLAIN_MEMBERSHIP_KEYS)
  )
    return node.field;
  return null;
};

// --- Plain membership leaves (`equals` / `in`) -----------------------------------------------

const membershipKind = (value: unknown): MembershipKind | null =>
  typeof value === 'boolean' ? 'boolean' : scalarMembershipKind(value);

const normalizeMembershipValue = (v: MembershipLiteral): MembershipLiteral =>
  typeof v === 'boolean' ? v : normalizeScalarValue(v);

const asPlainMembershipLeaf = (arm: Condition): PlainMembershipLeaf | 'empty-in' | null => {
  if (typeof arm !== 'object' || arm === null || conditionShape(arm) !== 'field') return null;
  const rule = arm as Rule & Record<string, unknown>;
  if (
    typeof rule.field !== 'string' ||
    !POSITIVE_MEMBERSHIP_OPERATORS.includes(rule.operator) ||
    !('value' in rule) ||
    !hasOnlyKeys(rule, PLAIN_MEMBERSHIP_KEYS)
  )
    return null;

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
): Condition =>
  values.length === 0
    ? false
    : ({
        field: meta.field,
        operator: values.length === 1 ? Operator.equals : Operator.in,
        value: values.length === 1 ? values[0] : values,
        ...(meta.caseInsensitive !== undefined ? { caseInsensitive: meta.caseInsensitive } : {}),
        ...(meta.coerceType !== undefined ? { coerceType: meta.coerceType } : {}),
      } as Condition);

const membershipKey = (v: MembershipLiteral, ci: boolean): MembershipLiteral =>
  ci && typeof v === 'string' ? v.toLowerCase() : v;

const simplifyAndMembership = (arms: Condition[]): Condition[] | false => {
  const byBucket = new Map<string, { indices: number[]; leaves: PlainMembershipLeaf[] }>();
  for (let i = 0; i < arms.length; i++) {
    const parsed = asPlainMembershipLeaf(arms[i]);
    if (!parsed || parsed === 'empty-in') continue;
    const group = byBucket.get(parsed.bucket) ?? { indices: [], leaves: [] };
    group.indices.push(i);
    group.leaves.push(parsed);
    byBucket.set(parsed.bucket, group);
  }
  const drop = new Set<number>();
  const replace = new Map<number, Condition>();

  for (const { indices, leaves } of byBucket.values()) {
    if (leaves.length < 2) continue;
    const first = leaves[0];
    const exactKind =
      (first.kind === 'number' &&
        (first.coerceType === undefined ||
          first.coerceType === 'String' ||
          isNumericKind(first.coerceType))) ||
      (first.kind === 'boolean' &&
        (first.coerceType === undefined || first.coerceType === 'Boolean')) ||
      (first.kind === 'string' && first.coerceType === 'String');

    if (exactKind) {
      if (first.kind === 'string' && first.caseInsensitive === undefined) {
        if (disjointCaseInsensitive(leaves.map((l) => l.values as string[]))) return false;
        markSupersetDrops(leaves, indices, false, drop);
        continue;
      }
      const ci = first.kind === 'string' && first.caseInsensitive === true;
      const merged = intersectScalarValues(
        leaves.map((l) => l.values),
        ci,
      );
      if (merged.length === 0) return false;
      replace.set(indices[0], buildMembershipLeaf(first, merged));
      for (let j = 1; j < indices.length; j++) drop.add(indices[j]);
    } else {
      // Bare strings without map/coerceType: only drop strictly-subsumed supersets (DateTime/Int safety).
      const ci = first.kind === 'string' && first.caseInsensitive === true;
      markSupersetDrops(leaves, indices, ci, drop);
    }
  }
  return drop.size > 0 || replace.size > 0
    ? arms.flatMap((arm, i) => (drop.has(i) ? [] : [replace.get(i) ?? arm]))
    : arms;
};

const markSupersetDrops = (
  leaves: readonly PlainMembershipLeaf[],
  indices: readonly number[],
  ci: boolean,
  drop: Set<number>,
): void => {
  const keySets = leaves.map((l) => new Set(l.values.map((v) => membershipKey(v, ci))));
  for (let i = 0; i < leaves.length; i++) {
    for (let j = 0; j < leaves.length; j++) {
      if (i === j || drop.has(indices[j])) continue;
      const small = keySets[j];
      const large = keySets[i];
      if (small.size > large.size || (small.size === large.size && j > i)) continue;
      if ([...small].every((k) => large.has(k))) {
        drop.add(indices[i]);
        break;
      }
    }
  }
};

const simplifyAnyMembership = (arms: Condition[]): Condition[] => {
  const byBucket = new Map<string, { indices: number[]; leaves: PlainMembershipLeaf[] }>();
  for (let i = 0; i < arms.length; i++) {
    const parsed = asPlainMembershipLeaf(arms[i]);
    if (!parsed || parsed === 'empty-in' || parsed.kind === 'boolean') continue;
    const group = byBucket.get(parsed.bucket) ?? { indices: [], leaves: [] };
    group.indices.push(i);
    group.leaves.push(parsed);
    byBucket.set(parsed.bucket, group);
  }
  const drop = new Set<number>();
  const replace = new Map<number, Condition>();
  for (const { indices, leaves } of byBucket.values()) {
    if (leaves.length < 2) continue;
    const first = leaves[0];
    const ci = first.kind === 'string' && first.caseInsensitive === true;
    const merged = unionScalarValues(
      leaves.map((l) => l.values as ScalarMembershipLiteral[]),
      ci,
    );
    replace.set(indices[0], buildMembershipLeaf(first, merged));
    for (let j = 1; j < indices.length; j++) drop.add(indices[j]);
  }
  return drop.size > 0
    ? arms.flatMap((arm, i) => (drop.has(i) ? [] : [replace.get(i) ?? arm]))
    : arms;
};

// --- Ordered numeric / Date / Aggregate interval tightening ----------------------------------

const parseIntervalRuleAtom = (
  op: string,
  catalogFamily: 'field' | 'date',
  value: unknown,
  kind: IntervalKind,
): IntervalAtom | null => {
  if (NEGATED_OPERATORS.includes(op)) return null;
  const comp = comparatorOf(op, catalogFamily);
  if (comp) {
    if (intervalNumberOf(value, kind) === null) return null;
    if (comp === 'gt' || comp === 'gte')
      return { kind: 'lower', value: value as IntervalPoint, inclusive: comp === 'gte' };
    if (comp === 'lt' || comp === 'lte')
      return { kind: 'upper', value: value as IntervalPoint, inclusive: comp === 'lte' };
  }
  if (op === Operator.between) {
    if (!Array.isArray(value) || value.length !== 2) return null;
    if (intervalNumberOf(value[0], kind) === null || intervalNumberOf(value[1], kind) === null)
      return null;
    return { kind: 'range', min: value[0] as IntervalPoint, max: value[1] as IntervalPoint };
  }
  if (catalogFamily === 'field') {
    if (op === Operator.equals && intervalNumberOf(value, kind) !== null)
      return { kind: 'equals', value: value as IntervalPoint };
    if (op === Operator.in && Array.isArray(value) && value.length > 0) {
      if (value.every((v) => intervalNumberOf(v, kind) !== null))
        return { kind: 'in', values: value as IntervalPoint[] };
    }
  }
  return null;
};

const asIntervalRuleLeaf = (arm: Condition, cache: KeyCache): IntervalRuleLeaf | null => {
  if (typeof arm !== 'object' || arm === null) return null;
  const shape = conditionShape(arm);
  const node = arm as Record<string, unknown>;

  if (
    shape === 'field' &&
    hasOnlyKeys(node, PLAIN_MEMBERSHIP_KEYS) &&
    typeof node.field === 'string'
  ) {
    const coerce = node.coerceType as string | undefined;
    // Exclude non-numeric coercions (e.g. 'String' orders lexicographically, not numerically).
    // Keep `discrete: false` in schemaless simplifyCondition since `check()` passes floats through.
    if (coerce !== undefined && !isNumericKind(coerce)) return null;
    const atom = parseIntervalRuleAtom(String(node.operator), 'field', node.value, 'number');
    if (!atom) return null;
    return {
      bucket: separatedKey('F', node.field, coerce ?? ''),
      family: 'field',
      discrete: false,
      atom,
      template: { field: node.field, ...(coerce !== undefined ? { coerceType: coerce } : {}) },
    };
  }

  if (shape === 'date' && hasOnlyKeys(node, PLAIN_DATE_KEYS) && typeof node.field === 'string') {
    const atom = parseIntervalRuleAtom(String(node.dateOperator), 'date', node.value, 'date');
    if (!atom) return null;
    return {
      bucket: separatedKey('D', node.field),
      family: 'date',
      discrete: false,
      atom,
      template: { field: node.field },
    };
  }

  if (
    shape === 'aggregate' &&
    hasOnlyKeys(node, PLAIN_AGGREGATE_KEYS) &&
    typeof node.field === 'string'
  ) {
    const coerce = node.coerceType as string | undefined;
    const agg = node.aggregate as { mode?: string } | undefined;
    if (agg?.mode === 'pick' && coerce !== undefined && !isNumericKind(coerce)) return null;
    const atom = parseIntervalRuleAtom(String(node.operator), 'field', node.value, 'number');
    if (!atom) return null;
    const { operator: _op, value: _val, ...rest } = node;
    const key = canonicalKey(rest, cache);
    if (key === null) return null;
    return {
      bucket: separatedKey('A', key),
      family: 'aggregate',
      discrete: false,
      atom,
      template: rest,
    };
  }

  return null;
};

const emitIntervalRules = (
  family: IntervalRuleLeaf['family'],
  template: Record<string, unknown>,
  res: Exclude<ReturnType<typeof intersectIntervalAtoms>, { empty: true }>,
): Condition[] => {
  if (res.exact !== null) {
    if (family === 'date') {
      return [
        {
          ...template,
          dateOperator: DateOperator.between,
          value: [res.exact[0], res.exact[0]],
        } as Condition,
      ];
    }
    return [
      {
        ...template,
        operator: res.exact.length === 1 ? Operator.equals : Operator.in,
        value: res.exact.length === 1 ? res.exact[0] : res.exact,
      } as Condition,
    ];
  }
  const { lower, upper } = res;
  // Inclusive two-sided range → `between` (halves correlated SQL subqueries for aggregates).
  if (lower && upper && lower.inclusive && upper.inclusive) {
    return family === 'date'
      ? ([
          { ...template, dateOperator: DateOperator.between, value: [lower.value, upper.value] },
        ] as unknown as Condition[])
      : ([
          { ...template, operator: Operator.between, value: [lower.value, upper.value] },
        ] as unknown as Condition[]);
  }
  const out: Condition[] = [];
  if (lower) {
    out.push(
      family === 'date'
        ? ({
            ...template,
            dateOperator: lower.inclusive ? DateOperator.onOrAfter : DateOperator.after,
            value: lower.value,
          } as Condition)
        : ({
            ...template,
            operator: lower.inclusive ? Operator.greaterThanEquals : Operator.greaterThan,
            value: lower.value,
          } as Condition),
    );
  }
  if (upper) {
    out.push(
      family === 'date'
        ? ({
            ...template,
            dateOperator: upper.inclusive ? DateOperator.onOrBefore : DateOperator.before,
            value: upper.value,
          } as Condition)
        : ({
            ...template,
            operator: upper.inclusive ? Operator.lessThanEquals : Operator.lessThan,
            value: upper.value,
          } as Condition),
    );
  }
  return out;
};

const simplifyAndIntervals = (arms: Condition[], cache: KeyCache): Condition[] | false => {
  const groups = new Map<string, { indices: number[]; leaves: IntervalRuleLeaf[] }>();
  for (let i = 0; i < arms.length; i++) {
    const leaf = asIntervalRuleLeaf(arms[i], cache);
    if (!leaf) continue;
    const group = groups.get(leaf.bucket) ?? { indices: [], leaves: [] };
    group.indices.push(i);
    group.leaves.push(leaf);
    groups.set(leaf.bucket, group);
  }
  const drop = new Set<number>();
  const replace = new Map<number, Condition[]>();
  for (const { indices, leaves } of groups.values()) {
    if (leaves.length < 2) continue;
    const first = leaves[0];
    const res = intersectIntervalAtoms(
      leaves.map((l) => l.atom),
      { discrete: first.discrete },
    );
    if (res.empty) return false;
    replace.set(indices[0], emitIntervalRules(first.family, first.template, res));
    for (let j = 1; j < indices.length; j++) drop.add(indices[j]);
  }
  return replace.size > 0
    ? arms.flatMap((arm, i) => (drop.has(i) ? [] : (replace.get(i) ?? [arm])))
    : arms;
};

const simplifyAnyIntervals = (arms: Condition[], cache: KeyCache): Condition[] => {
  const groups = new Map<string, { indices: number[]; atoms: IntervalAtom[] }>();
  for (let i = 0; i < arms.length; i++) {
    const leaf = asIntervalRuleLeaf(arms[i], cache);
    if (!leaf) continue;
    const group = groups.get(leaf.bucket) ?? { indices: [], atoms: [] };
    group.indices.push(i);
    group.atoms.push(leaf.atom);
    groups.set(leaf.bucket, group);
  }
  const drop = new Set<number>();
  for (const { indices, atoms } of groups.values()) {
    if (atoms.length < 2) continue;
    for (const idx of subsumedDisjunctionIndices(atoms)) drop.add(indices[idx]);
  }
  return drop.size > 0 ? arms.filter((_, i) => !drop.has(i)) : arms;
};

// --- Plain unwindowed `ArrayRule` merging (presence, counts, none/all/any) -------------------

const isPlainUnwindowedArray = (arm: Condition): arm is ArrayRule & { field: string } => {
  if (typeof arm !== 'object' || arm === null || conditionShape(arm) !== 'array') return false;
  const rule = arm as ArrayRule & Record<string, unknown>;
  return (
    hasNoError(rule) &&
    typeof rule.field === 'string' &&
    rule.field !== '' &&
    !hasWindow(rule as WindowFields)
  );
};

const tightenArrayCounts = (arms: Condition[], cache: KeyCache): Condition[] | false => {
  type CondBucket = {
    field: string;
    condition: Condition;
    indices: number[];
    minCount: number;
    maxCount: number;
    hasAny: boolean;
    countArms: number;
  };
  const byFieldCond = new Map<string, CondBucket>();

  for (let i = 0; i < arms.length; i++) {
    const arm = arms[i];
    if (!isPlainUnwindowedArray(arm) || arm.condition === undefined) continue;
    const ck = canonicalKey(arm.condition, cache);
    if (ck === null) continue;
    const key = separatedKey(arm.field, ck);
    const ensureBucket = () => {
      const existing = byFieldCond.get(key);
      if (existing) return existing;
      const created: CondBucket = {
        field: arm.field,
        condition: arm.condition as Condition,
        indices: [],
        minCount: 0,
        maxCount: Number.POSITIVE_INFINITY,
        hasAny: false,
        countArms: 0,
      };
      byFieldCond.set(key, created);
      return created;
    };

    if (arm.arrayOperator === ArrayOperator.any) {
      const cb = ensureBucket();
      cb.indices.push(i);
      cb.hasAny = true;
      cb.minCount = Math.max(cb.minCount, 1);
    } else if (arm.arrayOperator === ArrayOperator.none) {
      const cb = ensureBucket();
      cb.indices.push(i);
      cb.maxCount = 0;
    } else if (
      arm.arrayOperator === ArrayOperator.atLeast &&
      typeof arm.count === 'number' &&
      Number.isInteger(arm.count) &&
      arm.count >= 1
    ) {
      const cb = ensureBucket();
      cb.indices.push(i);
      cb.minCount = Math.max(cb.minCount, arm.count);
      cb.countArms += 1;
    } else if (
      arm.arrayOperator === ArrayOperator.atMost &&
      typeof arm.count === 'number' &&
      Number.isInteger(arm.count) &&
      arm.count >= 0
    ) {
      const cb = ensureBucket();
      cb.indices.push(i);
      cb.maxCount = Math.min(cb.maxCount, arm.count);
      cb.countArms += 1;
    } else if (
      arm.arrayOperator === ArrayOperator.exactly &&
      typeof arm.count === 'number' &&
      Number.isInteger(arm.count) &&
      arm.count >= 0
    ) {
      const cb = ensureBucket();
      cb.indices.push(i);
      cb.minCount = Math.max(cb.minCount, arm.count);
      cb.maxCount = Math.min(cb.maxCount, arm.count);
      cb.countArms += 1;
    }
  }

  const drop = new Set<number>();
  const replace = new Map<number, Condition[]>();
  for (const cb of byFieldCond.values()) {
    if (cb.indices.length < 2) continue;
    if (cb.minCount > cb.maxCount) return false;
    // Skip pure `none` duplicates (handled by multi-condition `none` merge in `mergeSameFieldArrays`).
    if (cb.countArms === 0 && !cb.hasAny) continue;
    const emitted: Condition[] = [];
    if (cb.minCount === cb.maxCount) {
      emitted.push(
        cb.minCount === 0
          ? ({
              field: cb.field,
              arrayOperator: ArrayOperator.none,
              condition: cb.condition,
            } as Condition)
          : ({
              field: cb.field,
              arrayOperator: ArrayOperator.exactly,
              count: cb.minCount,
              condition: cb.condition,
            } as Condition),
      );
    } else {
      if (cb.minCount >= 1) {
        emitted.push(
          cb.minCount === 1
            ? ({
                field: cb.field,
                arrayOperator: ArrayOperator.any,
                condition: cb.condition,
              } as Condition)
            : ({
                field: cb.field,
                arrayOperator: ArrayOperator.atLeast,
                count: cb.minCount,
                condition: cb.condition,
              } as Condition),
        );
      }
      if (Number.isFinite(cb.maxCount)) {
        emitted.push({
          field: cb.field,
          arrayOperator: ArrayOperator.atMost,
          count: cb.maxCount,
          condition: cb.condition,
        } as Condition);
      }
    }
    if (emitted.length < cb.indices.length) {
      replace.set(cb.indices[0], emitted);
      for (let j = 1; j < cb.indices.length; j++) drop.add(cb.indices[j]);
    }
  }
  return drop.size > 0 || replace.size > 0
    ? arms.flatMap((arm, i) => (drop.has(i) ? [] : (replace.get(i) ?? [arm])))
    : arms;
};

const mergeSameFieldArrays = (arms: Condition[], cache: KeyCache): Condition[] | false => {
  type FieldBucket = {
    empty: number[];
    notEmpty: number[];
    requiresElement: boolean;
    none: { index: number; condition: Condition }[];
    allRules: { index: number; condition: Condition }[];
  };
  const byField = new Map<string, FieldBucket>();

  for (let i = 0; i < arms.length; i++) {
    const arm = arms[i];
    if (!isPlainUnwindowedArray(arm)) continue;
    const fb = byField.get(arm.field) ?? {
      empty: [],
      notEmpty: [],
      requiresElement: false,
      none: [],
      allRules: [],
    };
    byField.set(arm.field, fb);

    if (arm.arrayOperator === ArrayOperator.empty) fb.empty.push(i);
    else if (arm.arrayOperator === ArrayOperator.notEmpty) fb.notEmpty.push(i);
    else if (arm.arrayOperator === ArrayOperator.any && arm.condition !== undefined)
      fb.requiresElement = true;
    else if (arm.arrayOperator === ArrayOperator.none && arm.condition !== undefined)
      fb.none.push({ index: i, condition: arm.condition });
    else if (arm.arrayOperator === ArrayOperator.all && arm.condition !== undefined)
      fb.allRules.push({ index: i, condition: arm.condition });
    else if (
      ARRAY_POSITIVE_COUNT_OPERATORS.includes(arm.arrayOperator) &&
      typeof arm.count === 'number' &&
      arm.count >= 1
    )
      fb.requiresElement = true;
  }

  const drop = new Set<number>();
  const replace = new Map<number, Condition>();
  for (const [field, fb] of byField) {
    if (fb.empty.length > 0 && (fb.notEmpty.length > 0 || fb.requiresElement)) return false;
    if (fb.requiresElement) for (const idx of fb.notEmpty) drop.add(idx);
    if (fb.none.length >= 2) {
      const mergedCond = simplifyAny(
        fb.none.map((e) => e.condition),
        cache,
      );
      replace.set(fb.none[0].index, {
        field,
        arrayOperator: ArrayOperator.none,
        condition: mergedCond,
      } as Condition);
      for (let j = 1; j < fb.none.length; j++) drop.add(fb.none[j].index);
    }
    if (fb.allRules.length >= 2) {
      const mergedCond = simplifyAll(
        fb.allRules.map((e) => e.condition),
        cache,
      );
      replace.set(fb.allRules[0].index, {
        field,
        arrayOperator: ArrayOperator.all,
        condition: mergedCond,
      } as Condition);
      for (let j = 1; j < fb.allRules.length; j++) drop.add(fb.allRules[j].index);
    }
  }
  return drop.size > 0 || replace.size > 0
    ? arms.flatMap((arm, i) => (drop.has(i) ? [] : [replace.get(i) ?? arm]))
    : arms;
};

const simplifyAndArrays = (arms: Condition[], cache: KeyCache): Condition[] | false => {
  const tightened = tightenArrayCounts(arms, cache);
  if (tightened === false) return false;
  return mergeSameFieldArrays(tightened, cache);
};

const simplifyAnyArrays = (arms: Condition[], cache: KeyCache): Condition[] => {
  const byField = new Map<
    string,
    {
      notEmpty: number[];
      subsumedByNotEmpty: number[];
      anys: { index: number; condition: Condition }[];
    }
  >();
  for (let i = 0; i < arms.length; i++) {
    const arm = arms[i];
    if (!isPlainUnwindowedArray(arm)) continue;
    const entry = byField.get(arm.field) ?? { notEmpty: [], subsumedByNotEmpty: [], anys: [] };
    if (arm.arrayOperator === ArrayOperator.notEmpty) {
      entry.notEmpty.push(i);
      byField.set(arm.field, entry);
    } else if (arm.arrayOperator === ArrayOperator.any && arm.condition !== undefined) {
      entry.anys.push({ index: i, condition: arm.condition });
      entry.subsumedByNotEmpty.push(i);
      byField.set(arm.field, entry);
    } else if (
      ARRAY_POSITIVE_COUNT_OPERATORS.includes(arm.arrayOperator) &&
      typeof arm.count === 'number' &&
      arm.count >= 1
    ) {
      entry.subsumedByNotEmpty.push(i);
      byField.set(arm.field, entry);
    }
  }
  const drop = new Set<number>();
  const replace = new Map<number, Condition>();
  for (const [field, entry] of byField) {
    if (entry.notEmpty.length > 0) {
      for (const idx of entry.subsumedByNotEmpty) drop.add(idx);
    } else if (entry.anys.length >= 2) {
      const mergedCond = simplifyAny(
        entry.anys.map((e) => e.condition),
        cache,
      );
      replace.set(entry.anys[0].index, {
        field,
        arrayOperator: ArrayOperator.any,
        condition: mergedCond,
      } as Condition);
      for (let j = 1; j < entry.anys.length; j++) drop.add(entry.anys[j].index);
    }
  }
  return drop.size > 0 || replace.size > 0
    ? arms.flatMap((arm, i) => (drop.has(i) ? [] : [replace.get(i) ?? arm]))
    : arms;
};

// --- Presence subsumption & dead null-arm pruning --------------------------------------------

const simplifyAndPresence = (arms: Condition[], cache: KeyCache): Condition[] | false => {
  const presentCounts = new Map<string, number>();
  const armPresent = arms.map((arm) => {
    const set = guaranteedPresentPaths(arm);
    for (const p of set) presentCounts.set(p, (presentCounts.get(p) ?? 0) + 1);
    return set;
  });
  if (presentCounts.size === 0) return arms;

  // 1. Prune dead `notExists` / `equals: null` arms in sibling `any`s (and direct contradictions).
  let prunedAny = false;
  const current = arms;
  const afterNullPrune: Condition[] = [];
  for (let i = 0; i < current.length; i++) {
    const arm = current[i];
    const directNull = plainNullField(arm);
    if (directNull !== null && (presentCounts.get(directNull) ?? 0) > 0) return false;
    if (isPlainGroup(arm, 'any')) {
      const kept = arm.any.filter((child) => {
        const nullPath = plainNullField(child);
        return nullPath === null || (presentCounts.get(nullPath) ?? 0) === 0;
      });
      if (kept.length !== arm.any.length) {
        if (kept.length === 0) return false;
        prunedAny = true;
        afterNullPrune.push(simplifyAny(kept, cache));
        continue;
      }
    }
    afterNullPrune.push(arm);
  }
  if (prunedAny) {
    const res = simplifyAll(afterNullPrune, cache);
    return res === false ? false : isPlainGroup(res, 'all') ? res.all : [res];
  }

  // 2. Drop redundant `{ field: p, operator: 'exists' }` subsumed by another arm.
  const kept: Condition[] = [];
  for (let i = 0; i < current.length; i++) {
    const existsField = plainExistsField(current[i]);
    if (existsField !== null && (presentCounts.get(existsField) ?? 0) > 1) {
      for (const p of armPresent[i]) presentCounts.set(p, (presentCounts.get(p) ?? 1) - 1);
      continue;
    }
    kept.push(current[i]);
  }
  return kept;
};

// --- Core recursive simplifiers --------------------------------------------------------------

const simplifyAll = (rawArms: readonly Condition[], cache: KeyCache): Condition => {
  const normalized = normalizeBooleanArms(rawArms, {
    isAbsorber: (arm) =>
      arm === false ||
      (isPlainGroup(arm, 'any') && arm.any.length === 0) ||
      asPlainMembershipLeaf(arm) === 'empty-in',
    isIdentity: (arm) => arm === true,
    sameKindChildren: (arm) => (isPlainGroup(arm, 'all') ? arm.all : null),
    oppositeChildren: (arm) => (isPlainGroup(arm, 'any') ? arm.any : null),
    keyOf: (arm) => canonicalKey(arm, cache),
  });
  if (normalized === 'absorbed') return false;
  let arms = normalized.arms;
  if (arms.length <= 1) return allOf(arms);

  const afterMembership = simplifyAndMembership(arms);
  if (afterMembership === false) return false;
  arms = afterMembership;
  if (arms.length <= 1) return allOf(arms);

  const afterIntervals = simplifyAndIntervals(arms, cache);
  if (afterIntervals === false) return false;
  arms = afterIntervals;
  if (arms.length <= 1) return allOf(arms);

  const afterArrays = simplifyAndArrays(arms, cache);
  if (afterArrays === false) return false;
  arms = afterArrays;
  if (arms.length <= 1) return allOf(arms);

  const afterPresence = simplifyAndPresence(arms, cache);
  if (afterPresence === false) return false;
  return allOf(afterPresence);
};

const simplifyAny = (rawArms: readonly Condition[], cache: KeyCache): Condition => {
  const normalized = normalizeBooleanArms(rawArms, {
    isAbsorber: (arm) => arm === true || (isPlainGroup(arm, 'all') && arm.all.length === 0),
    isIdentity: (arm) => arm === false || asPlainMembershipLeaf(arm) === 'empty-in',
    sameKindChildren: (arm) => (isPlainGroup(arm, 'any') ? arm.any : null),
    oppositeChildren: (arm) => (isPlainGroup(arm, 'all') ? arm.all : null),
    keyOf: (arm) => canonicalKey(arm, cache),
  });
  if (normalized === 'absorbed') return true;
  let arms = normalized.arms;
  if (arms.length <= 1) return anyOf(arms);

  arms = simplifyAnyIntervals(arms, cache);
  if (arms.length <= 1) return anyOf(arms);

  arms = simplifyAnyMembership(arms);
  if (arms.length <= 1) return anyOf(arms);

  arms = simplifyAnyArrays(arms, cache);
  if (arms.length <= 1) return anyOf(arms);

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
  if (node.else === true) return { if: node.if, then: node.then };
  if (node.else !== undefined) {
    const thenKey = canonicalKey(node.then, cache);
    if (thenKey !== null && thenKey === canonicalKey(node.else, cache)) return node.then;
  }
  return node;
};

const simplifyArray = (node: ArrayRule & Record<string, unknown>): Condition => {
  if (!hasNoError(node) || hasWindow(node as WindowFields)) return node;
  // `none(false)`, `all(true)`, and `atLeast 0` stay untouched: `check()` rejects non-empty
  // primitive arrays with an error string, so folding them to `true` would diverge.
  if (node.arrayOperator === ArrayOperator.any && node.condition === false) return false;
  return node;
};

/**
 * Algebraically simplify a condition for evaluation or compilation, preserving exact semantics
 * across `check`, `toSql`, `toWhereSql`, and `toPrisma`:
 * - folds constants (`true`/`false`, empty groups, `in: []`, constant `if`/`then`/`else`, `any: false`),
 * - flattens nested `all`/`any`, deduplicates identical arms, and applies boolean absorption,
 * - drops redundant `exists` checks and dead `notExists`/`equals: null` arms beside positive siblings,
 * - merges/intersects same-field `equals`/`in` literals and tightens numeric/`Date`/aggregate intervals,
 * - merges plain unwindowed same-field `arrayOperator` arms (presence, counts, `any`, `none`, `all`),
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
