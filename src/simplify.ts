import { own, separatedKey } from '@inixiative/field-map';
import { normalizeBooleanArms } from './algebra';
import { isDateExpr, isPeriodExpr } from './dateExpr';
import { hasNoOperand } from './field';
import {
  type IntersectedInterval,
  type IntervalAtom,
  type IntervalKind,
  type IntervalPoint,
  intersectIntervalAtoms,
  intervalNumberOf,
} from './interval';
import { ArrayOperator, DateOperator, Operator } from './operator';
import {
  catalogEntry,
  comparatorOf,
  type FieldKind,
  HOLDS_ON_ABSENT_OPERATORS,
  holdsForEmpty,
  NEGATED_OPERATORS,
  NON_NULL_DATE_COMPLEMENTS,
  NON_NULL_EXISTENCE_OPERATORS,
  NUMERIC_KINDS,
  POSITIVE_MEMBERSHIP_OPERATORS,
} from './operatorCatalog';
import { parseScopeRef } from './scope';
import { allOf, anyOf, canonicalKey, conditionShape, isPlainGroup, mapCondition } from './traverse';
import type { ArrayRule, Condition, DateRule, IfThenElse, Rule, WindowFields } from './types';
import { hasPath } from './valueSource';
import { hasWindow } from './window';

type KeyCache = WeakMap<object, string | null>;
type Literal = string | number | boolean;

type MembershipLeaf = {
  field: string;
  caseInsensitive: boolean | undefined;
  coerceType: FieldKind | undefined;
  kind: 'string' | 'number' | 'boolean';
  values: Literal[];
  bucket: string;
};

type IntervalLeaf = {
  bucket: string;
  family: 'field' | 'date' | 'aggregate';
  atom: IntervalAtom;
  template: Record<string, unknown>;
};

const MEMBERSHIP_KEYS = new Set(['field', 'operator', 'value', 'caseInsensitive', 'coerceType']);
const DATE_KEYS = new Set(['field', 'dateOperator', 'value']);
const AGGREGATE_KEYS = new Set([
  'field',
  'aggregate',
  'operator',
  'value',
  'condition',
  'filter',
  'coerceType',
]);

const isNumericKind = (kind: string | undefined): boolean =>
  kind !== undefined && NUMERIC_KINDS.includes(kind as FieldKind);

const hasOnlyDefinedKeys = (record: Record<string, unknown>, allowed: Set<string>): boolean => {
  const keys = Object.keys(record);
  if (Reflect.ownKeys(record).length !== keys.length) return false;
  return keys.every((key) => record[key] === undefined || allowed.has(key));
};

const isPlainPath = (field: string): boolean =>
  field !== '' && !field.includes('[') && !field.includes(']') && parseScopeRef(field) === null;

const literalKindOf = (value: unknown): 'string' | 'number' | 'boolean' | null => {
  if (typeof value === 'string') return 'string';
  if (typeof value === 'number' && Number.isFinite(value)) return 'number';
  if (typeof value === 'boolean') return 'boolean';
  return null;
};

const normalizeLiteral = (value: Literal): Literal =>
  typeof value === 'number' && Object.is(value, -0) ? 0 : value;

const literalComparisonKey = (value: Literal, caseInsensitive: boolean): Literal =>
  caseInsensitive && typeof value === 'string' ? value.toLowerCase() : value;

const intersectLiterals = (
  groups: readonly (readonly Literal[])[],
  caseInsensitive: boolean,
): Literal[] => {
  let common = new Map<Literal, Literal>();
  for (const value of groups[0]) {
    const key = literalComparisonKey(value, caseInsensitive);
    if (!common.has(key)) common.set(key, value);
  }
  for (let i = 1; i < groups.length; i++) {
    const allowed = new Set(groups[i].map((value) => literalComparisonKey(value, caseInsensitive)));
    const next = new Map<Literal, Literal>();
    for (const [key, value] of common) if (allowed.has(key)) next.set(key, value);
    common = next;
    if (common.size === 0) return [];
  }
  return [...common.values()];
};

const unionLiterals = (
  groups: readonly (readonly Literal[])[],
  caseInsensitive: boolean,
): Literal[] => {
  const seen = new Set<Literal>();
  const out: Literal[] = [];
  for (const values of groups) {
    for (const value of values) {
      const key = literalComparisonKey(value, caseInsensitive);
      if (!seen.has(key)) {
        seen.add(key);
        out.push(value);
      }
    }
  }
  return out;
};

// --- Presence, dead null pruning, and redundant `exists` dropping ----------------------------

const addPrefixes = (target: Set<string>, field: string): void => {
  target.add(field);
  for (let dot = field.indexOf('.'); dot !== -1; dot = field.indexOf('.', dot + 1)) {
    target.add(field.slice(0, dot));
  }
};

const guaranteedPresentPaths = (condition: Condition): Set<string> => {
  const out = new Set<string>();
  if (typeof condition !== 'object' || condition === null) return out;
  const shape = conditionShape(condition);
  if (shape === 'all') {
    for (const child of (condition as { all: Condition[] }).all) {
      for (const path of guaranteedPresentPaths(child)) out.add(path);
    }
  } else if (shape === 'any') {
    const arms = (condition as { any: Condition[] }).any;
    if (arms.length === 0) return out;
    let common = guaranteedPresentPaths(arms[0]);
    for (let i = 1; i < arms.length && common.size > 0; i++) {
      const next = guaranteedPresentPaths(arms[i]);
      common = new Set([...common].filter((path) => next.has(path)));
    }
    return common;
  } else if (shape === 'field') {
    const rule = condition as Rule;
    if (!isPlainPath(rule.field)) return out;
    if (NON_NULL_EXISTENCE_OPERATORS.includes(rule.operator)) {
      addPrefixes(out, rule.field);
    } else if (
      !HOLDS_ON_ABSENT_OPERATORS.includes(rule.operator) &&
      !hasNoOperand(rule, rule.value) &&
      // `equals` against a `path` or `bind` matches `null === null`, so require a non-null literal.
      !(
        rule.operator === Operator.equals &&
        (rule.value === null ||
          rule.value === undefined ||
          hasPath(rule) ||
          typeof rule.bind === 'string')
      ) &&
      !(rule.operator === Operator.in && Array.isArray(rule.value) && rule.value.includes(null))
    ) {
      addPrefixes(out, rule.field);
    }
  } else if (shape === 'date') {
    const rule = condition as DateRule;
    if (isPlainPath(rule.field) && !NEGATED_OPERATORS.includes(rule.dateOperator)) {
      addPrefixes(out, rule.field);
    }
  } else if (shape === 'array') {
    const rule = condition as ArrayRule;
    if (
      typeof rule.field === 'string' &&
      isPlainPath(rule.field) &&
      !hasWindow(rule as WindowFields) &&
      catalogEntry(rule.arrayOperator, 'array') !== undefined &&
      !holdsForEmpty(rule)
    ) {
      addPrefixes(out, rule.field);
    }
  }
  return out;
};

const plainFieldRule = (arm: Condition): Rule | null =>
  typeof arm === 'object' &&
  arm !== null &&
  conditionShape(arm) === 'field' &&
  (arm as Rule).error === undefined
    ? (arm as Rule)
    : null;

const nullCheckField = (arm: Condition): string | null => {
  const rule = plainFieldRule(arm);
  if (!rule || !isPlainPath(rule.field)) return null;
  if (rule.operator === Operator.notExists) return rule.field;
  if (
    rule.operator === Operator.equals &&
    rule.value === null &&
    hasOnlyDefinedKeys(rule as unknown as Record<string, unknown>, MEMBERSHIP_KEYS)
  ) {
    return rule.field;
  }
  return null;
};

const simplifyAllPresence = (rawArms: Condition[], keyCache: KeyCache): Condition[] | false => {
  let arms = rawArms;
  for (let again = true; again; ) {
    again = false;
    const present = new Set<string>();
    for (const arm of arms) for (const path of guaranteedPresentPaths(arm)) present.add(path);
    if (present.size === 0) break;

    const next: Condition[] = [];
    for (const arm of arms) {
      const nullField = nullCheckField(arm);
      if (nullField !== null && present.has(nullField)) return false;

      if (typeof arm === 'object' && arm !== null && conditionShape(arm) === 'date') {
        const node = arm as unknown as Record<string, unknown>;
        // Bare period expressions anchor to `start` on `notBefore` vs `end` on `onOrAfter`; skip them.
        const replacement =
          typeof node.field === 'string' &&
          present.has(node.field) &&
          hasOnlyDefinedKeys(node, DATE_KEYS) &&
          !(isDateExpr(node.value) && isPeriodExpr(node.value))
            ? own(NON_NULL_DATE_COMPLEMENTS, String(node.dateOperator))
            : undefined;
        if (replacement) {
          next.push({
            field: node.field,
            dateOperator: replacement,
            value: node.value,
          } as Condition);
          continue;
        }
      }

      if (isPlainGroup(arm, 'any')) {
        const kept = arm.any.filter((sub) => {
          const subNull = nullCheckField(sub);
          return subNull === null || !present.has(subNull);
        });
        if (kept.length !== arm.any.length) {
          if (kept.length === 0) return false;
          again = true;
          const rebuilt = kept.length === 1 ? kept[0] : simplifyAny(kept, keyCache);
          if (rebuilt === false) return false;
          if (rebuilt !== true) {
            for (const child of isPlainGroup(rebuilt, 'all') ? rebuilt.all : [rebuilt]) {
              next.push(child);
            }
          }
          continue;
        }
      }
      next.push(arm);
    }
    arms = next;
  }

  const presence = arms.map(guaranteedPresentPaths);
  const counts = new Map<string, number>();
  for (const set of presence) for (const path of set) counts.set(path, (counts.get(path) ?? 0) + 1);
  return arms.filter((arm, index) => {
    const rule = plainFieldRule(arm);
    if (!rule || rule.operator !== Operator.exists || !isPlainPath(rule.field)) return true;
    return (counts.get(rule.field) ?? 0) - (presence[index].has(rule.field) ? 1 : 0) === 0;
  });
};

// --- Scalar `equals` / `in` merging (any) & intersection (all) -------------------------------

const asMembershipLeaf = (arm: Condition): MembershipLeaf | 'empty-in' | null => {
  const rule = plainFieldRule(arm);
  if (!rule) return null;
  const record = rule as unknown as Record<string, unknown>;
  if (
    !hasOnlyDefinedKeys(record, MEMBERSHIP_KEYS) ||
    !POSITIVE_MEMBERSHIP_OPERATORS.includes(rule.operator)
  ) {
    return null;
  }
  const rawList =
    rule.operator === Operator.equals
      ? [rule.value]
      : Array.isArray(rule.value)
        ? rule.value
        : null;
  if (!rawList) return null;
  if (rawList.length === 0) return 'empty-in';
  let kind: 'string' | 'number' | 'boolean' | null = null;
  const values: Literal[] = [];
  for (const item of rawList) {
    const itemKind = literalKindOf(item);
    if (!itemKind || (kind !== null && kind !== itemKind)) return null;
    kind = itemKind;
    values.push(normalizeLiteral(item as Literal));
  }
  return {
    field: rule.field,
    caseInsensitive: rule.caseInsensitive,
    coerceType: rule.coerceType,
    kind: kind as 'string' | 'number' | 'boolean',
    values,
    bucket: separatedKey(
      rule.field,
      kind as string,
      String(rule.caseInsensitive),
      rule.coerceType ?? '',
    ),
  };
};

const emitMembership = (leaf: MembershipLeaf, values: Literal[]): Condition =>
  ({
    field: leaf.field,
    operator: values.length === 1 ? Operator.equals : Operator.in,
    value: values.length === 1 ? values[0] : values,
    ...(leaf.caseInsensitive !== undefined ? { caseInsensitive: leaf.caseInsensitive } : {}),
    ...(leaf.coerceType !== undefined ? { coerceType: leaf.coerceType } : {}),
  }) as Condition;

const dropSupersets = (
  leaves: readonly MembershipLeaf[],
  indices: readonly number[],
  caseInsensitive: boolean,
  drop: Set<number>,
): void => {
  const sets = leaves.map(
    (leaf) => new Set(leaf.values.map((value) => literalComparisonKey(value, caseInsensitive))),
  );
  for (let i = 0; i < leaves.length; i++) {
    for (let j = 0; j < leaves.length; j++) {
      if (i === j || drop.has(indices[j])) continue;
      if (sets[j].size > sets[i].size || (sets[j].size === sets[i].size && j > i)) continue;
      if ([...sets[j]].every((key) => sets[i].has(key))) {
        drop.add(indices[i]);
        break;
      }
    }
  }
};

const simplifyAllMembership = (arms: Condition[]): Condition[] | false => {
  const groups = new Map<string, { indices: number[]; leaves: MembershipLeaf[] }>();
  for (let i = 0; i < arms.length; i++) {
    const leaf = asMembershipLeaf(arms[i]);
    if (!leaf || leaf === 'empty-in') continue;
    const group = groups.get(leaf.bucket) ?? { indices: [], leaves: [] };
    group.indices.push(i);
    group.leaves.push(leaf);
    groups.set(leaf.bucket, group);
  }
  const drop = new Set<number>();
  const replace = new Map<number, Condition>();

  for (const { indices, leaves } of groups.values()) {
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
    const caseInsensitive = first.kind === 'string' && first.caseInsensitive === true;

    if (!exactKind) {
      dropSupersets(leaves, indices, caseInsensitive, drop);
      continue;
    }
    if (first.kind === 'string' && first.caseInsensitive === undefined) {
      if (
        intersectLiterals(
          leaves.map((leaf) => leaf.values),
          true,
        ).length === 0
      )
        return false;
      dropSupersets(leaves, indices, false, drop);
      continue;
    }
    const merged = intersectLiterals(
      leaves.map((leaf) => leaf.values),
      caseInsensitive,
    );
    if (merged.length === 0) return false;
    replace.set(indices[0], emitMembership(first, merged));
    for (let j = 1; j < indices.length; j++) drop.add(indices[j]);
  }
  return drop.size > 0 || replace.size > 0
    ? arms.flatMap((arm, index) => (drop.has(index) ? [] : [replace.get(index) ?? arm]))
    : arms;
};

const simplifyAnyMembership = (arms: Condition[]): Condition[] => {
  const groups = new Map<string, { indices: number[]; leaves: MembershipLeaf[] }>();
  for (let i = 0; i < arms.length; i++) {
    const leaf = asMembershipLeaf(arms[i]);
    if (!leaf || leaf === 'empty-in') continue;
    const group = groups.get(leaf.bucket) ?? { indices: [], leaves: [] };
    group.indices.push(i);
    group.leaves.push(leaf);
    groups.set(leaf.bucket, group);
  }
  const drop = new Set<number>();
  const replace = new Map<number, Condition>();
  for (const { indices, leaves } of groups.values()) {
    if (leaves.length < 2) continue;
    const first = leaves[0];
    const merged = unionLiterals(
      leaves.map((leaf) => leaf.values),
      first.kind === 'string' && first.caseInsensitive === true,
    );
    replace.set(indices[0], emitMembership(first, merged));
    for (let j = 1; j < indices.length; j++) drop.add(indices[j]);
  }
  return drop.size > 0
    ? arms.flatMap((arm, index) => (drop.has(index) ? [] : [replace.get(index) ?? arm]))
    : arms;
};

// --- Ordered numeric / Date / Aggregate interval tightening ----------------------------------

const intervalAtomOf = (
  operator: string,
  family: 'field' | 'date',
  value: unknown,
  kind: IntervalKind,
): IntervalAtom | null => {
  if (NEGATED_OPERATORS.includes(operator)) return null;
  const comparator = comparatorOf(operator, family);
  if (comparator && intervalNumberOf(value, kind) !== null) {
    return comparator === 'gt' || comparator === 'gte'
      ? { kind: 'lower', value: value as IntervalPoint, inclusive: comparator === 'gte' }
      : { kind: 'upper', value: value as IntervalPoint, inclusive: comparator === 'lte' };
  }
  if (
    operator === Operator.between &&
    Array.isArray(value) &&
    value.length === 2 &&
    intervalNumberOf(value[0], kind) !== null &&
    intervalNumberOf(value[1], kind) !== null
  ) {
    return { kind: 'range', min: value[0] as IntervalPoint, max: value[1] as IntervalPoint };
  }
  if (family === 'field') {
    if (operator === Operator.equals && intervalNumberOf(value, kind) !== null) {
      return { kind: 'equals', value: value as IntervalPoint };
    }
    if (
      operator === Operator.in &&
      Array.isArray(value) &&
      value.length > 0 &&
      value.every((item) => intervalNumberOf(item, kind) !== null)
    ) {
      return { kind: 'in', values: value as IntervalPoint[] };
    }
  }
  return null;
};

const asIntervalLeaf = (arm: Condition, keyCache: KeyCache): IntervalLeaf | null => {
  if (typeof arm !== 'object' || arm === null) return null;
  const shape = conditionShape(arm);
  const node = arm as Record<string, unknown>;
  if (typeof node.field !== 'string') return null;

  if (shape === 'field' && hasOnlyDefinedKeys(node, MEMBERSHIP_KEYS)) {
    const coerce = node.coerceType as string | undefined;
    if (coerce !== undefined && !isNumericKind(coerce)) return null;
    const atom = intervalAtomOf(String(node.operator), 'field', node.value, 'number');
    return atom
      ? {
          bucket: separatedKey('F', node.field, coerce ?? ''),
          family: 'field',
          atom,
          template: { field: node.field, ...(coerce !== undefined ? { coerceType: coerce } : {}) },
        }
      : null;
  }
  if (shape === 'date' && hasOnlyDefinedKeys(node, DATE_KEYS)) {
    const atom = intervalAtomOf(String(node.dateOperator), 'date', node.value, 'date');
    return atom
      ? {
          bucket: separatedKey('D', node.field),
          family: 'date',
          atom,
          template: { field: node.field },
        }
      : null;
  }
  if (shape === 'aggregate' && hasOnlyDefinedKeys(node, AGGREGATE_KEYS)) {
    const mode = (node.aggregate as { mode?: string } | undefined)?.mode;
    if (mode !== 'sum' && mode !== 'avg') return null;
    const atom = intervalAtomOf(String(node.operator), 'field', node.value, 'number');
    if (!atom) return null;
    const { operator: _operator, value: _value, ...rest } = node;
    const key = canonicalKey(rest, keyCache);
    return key
      ? { bucket: separatedKey('A', key), family: 'aggregate', atom, template: rest }
      : null;
  }
  return null;
};

const emitInterval = (
  leaf: IntervalLeaf,
  intersection: Exclude<IntersectedInterval, { empty: true }>,
): Condition[] => {
  const isDate = leaf.family === 'date';
  const operatorKey = isDate ? 'dateOperator' : 'operator';
  if (intersection.exact !== null) {
    return [
      isDate
        ? {
            ...leaf.template,
            dateOperator: DateOperator.between,
            value: [intersection.exact[0], intersection.exact[0]],
          }
        : {
            ...leaf.template,
            operator: intersection.exact.length === 1 ? Operator.equals : Operator.in,
            value: intersection.exact.length === 1 ? intersection.exact[0] : intersection.exact,
          },
    ] as unknown as Condition[];
  }
  if (intersection.lower?.inclusive && intersection.upper?.inclusive) {
    return [
      {
        ...leaf.template,
        [operatorKey]: Operator.between,
        value: [intersection.lower.value, intersection.upper.value],
      },
    ] as unknown as Condition[];
  }
  const out: Condition[] = [];
  if (intersection.lower) {
    const operator = isDate
      ? intersection.lower.inclusive
        ? DateOperator.onOrAfter
        : DateOperator.after
      : intersection.lower.inclusive
        ? Operator.greaterThanEquals
        : Operator.greaterThan;
    out.push({
      ...leaf.template,
      [operatorKey]: operator,
      value: intersection.lower.value,
    } as unknown as Condition);
  }
  if (intersection.upper) {
    const operator = isDate
      ? intersection.upper.inclusive
        ? DateOperator.onOrBefore
        : DateOperator.before
      : intersection.upper.inclusive
        ? Operator.lessThanEquals
        : Operator.lessThan;
    out.push({
      ...leaf.template,
      [operatorKey]: operator,
      value: intersection.upper.value,
    } as unknown as Condition);
  }
  return out;
};

const simplifyAllIntervals = (arms: Condition[], keyCache: KeyCache): Condition[] | false => {
  const groups = new Map<string, { indices: number[]; leaves: IntervalLeaf[] }>();
  for (let i = 0; i < arms.length; i++) {
    const leaf = asIntervalLeaf(arms[i], keyCache);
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
    const intersection = intersectIntervalAtoms(leaves.map((leaf) => leaf.atom));
    if (intersection.empty) return false;
    const emitted = emitInterval(leaves[0], intersection);
    if (
      emitted.length === indices.length &&
      emitted.every(
        (child, index) =>
          canonicalKey(child, keyCache) === canonicalKey(arms[indices[index]], keyCache),
      )
    ) {
      continue;
    }
    replace.set(indices[0], emitted);
    for (let j = 1; j < indices.length; j++) drop.add(indices[j]);
  }
  return replace.size > 0
    ? arms.flatMap((arm, index) => (drop.has(index) ? [] : (replace.get(index) ?? [arm])))
    : arms;
};

// --- Plain unwindowed ArrayRule merging ------------------------------------------------------

const isPlainArrayRule = (arm: Condition): arm is ArrayRule & { field: string } =>
  typeof arm === 'object' &&
  arm !== null &&
  conditionShape(arm) === 'array' &&
  typeof (arm as ArrayRule).field === 'string' &&
  (arm as ArrayRule).error === undefined &&
  !hasWindow(arm as WindowFields);

const simplifyAllArrays = (arms: Condition[], keyCache: KeyCache): Condition[] | false => {
  type FieldBucket = {
    hasEmpty: boolean;
    notEmptyIndices: number[];
    requiresRow: boolean;
    noneArms: { index: number; condition: Condition }[];
    allArms: { index: number; condition: Condition }[];
  };
  const byField = new Map<string, FieldBucket>();
  for (let i = 0; i < arms.length; i++) {
    const arm = arms[i];
    if (!isPlainArrayRule(arm)) continue;
    const bucket = byField.get(arm.field) ?? {
      hasEmpty: false,
      notEmptyIndices: [],
      requiresRow: false,
      noneArms: [],
      allArms: [],
    };
    byField.set(arm.field, bucket);
    if (arm.arrayOperator === ArrayOperator.empty) bucket.hasEmpty = true;
    else if (arm.arrayOperator === ArrayOperator.notEmpty) bucket.notEmptyIndices.push(i);
    else if (arm.arrayOperator === ArrayOperator.none && arm.condition !== undefined)
      bucket.noneArms.push({ index: i, condition: arm.condition });
    else if (arm.arrayOperator === ArrayOperator.all && arm.condition !== undefined)
      bucket.allArms.push({ index: i, condition: arm.condition });
    else if (
      catalogEntry(arm.arrayOperator, 'array') !== undefined &&
      !holdsForEmpty(arm) &&
      arm.condition !== undefined
    ) {
      bucket.requiresRow = true;
    }
  }

  const drop = new Set<number>();
  const replace = new Map<number, Condition>();
  for (const [field, bucket] of byField) {
    if (bucket.hasEmpty && (bucket.notEmptyIndices.length > 0 || bucket.requiresRow)) return false;
    if (bucket.requiresRow) for (const index of bucket.notEmptyIndices) drop.add(index);
    if (bucket.noneArms.length >= 2) {
      replace.set(bucket.noneArms[0].index, {
        field,
        arrayOperator: ArrayOperator.none,
        condition: simplifyAny(
          bucket.noneArms.map((entry) => entry.condition),
          keyCache,
        ),
      } as Condition);
      for (let j = 1; j < bucket.noneArms.length; j++) drop.add(bucket.noneArms[j].index);
    }
    if (bucket.allArms.length >= 2) {
      replace.set(bucket.allArms[0].index, {
        field,
        arrayOperator: ArrayOperator.all,
        condition: simplifyAll(
          bucket.allArms.map((entry) => entry.condition),
          keyCache,
        ),
      } as Condition);
      for (let j = 1; j < bucket.allArms.length; j++) drop.add(bucket.allArms[j].index);
    }
  }
  return drop.size > 0 || replace.size > 0
    ? arms.flatMap((arm, index) => (drop.has(index) ? [] : [replace.get(index) ?? arm]))
    : arms;
};

const simplifyAnyArrays = (arms: Condition[], keyCache: KeyCache): Condition[] => {
  const byField = new Map<
    string,
    { anyArms: { index: number; condition: Condition }[]; hasNotEmpty: boolean }
  >();
  for (let i = 0; i < arms.length; i++) {
    const arm = arms[i];
    if (!isPlainArrayRule(arm)) continue;
    const bucket = byField.get(arm.field) ?? { anyArms: [], hasNotEmpty: false };
    byField.set(arm.field, bucket);
    if (arm.arrayOperator === ArrayOperator.any && arm.condition !== undefined)
      bucket.anyArms.push({ index: i, condition: arm.condition });
    else if (arm.arrayOperator === ArrayOperator.notEmpty) bucket.hasNotEmpty = true;
  }
  const drop = new Set<number>();
  const replace = new Map<number, Condition>();
  for (const [field, bucket] of byField) {
    if (bucket.hasNotEmpty) {
      for (const entry of bucket.anyArms) drop.add(entry.index);
    } else if (bucket.anyArms.length >= 2) {
      replace.set(bucket.anyArms[0].index, {
        field,
        arrayOperator: ArrayOperator.any,
        condition: simplifyAny(
          bucket.anyArms.map((entry) => entry.condition),
          keyCache,
        ),
      } as Condition);
      for (let j = 1; j < bucket.anyArms.length; j++) drop.add(bucket.anyArms[j].index);
    }
  }
  return drop.size > 0 || replace.size > 0
    ? arms.flatMap((arm, index) => (drop.has(index) ? [] : [replace.get(index) ?? arm]))
    : arms;
};

// --- Common-conjunct factoring `(X ∧ A) ∨ (X ∧ B) → X ∧ (A ∨ B)` -----------------------------

const factorAnyConjuncts = (arms: Condition[], keyCache: KeyCache): Condition[] | null => {
  const entries = arms.map((arm) => {
    const list = isPlainGroup(arm, 'all') ? arm.all : [arm];
    const keySet = new Set<string>();
    const conjuncts = list.map((node) => {
      const key = canonicalKey(node, keyCache);
      if (key !== null) keySet.add(key);
      return { node, key };
    });
    return { arm, conjuncts, keySet };
  });
  const counts = new Map<string, { node: Condition; count: number }>();
  for (const entry of entries) {
    const seen = new Set<string>();
    for (const { node, key } of entry.conjuncts) {
      if (key === null || seen.has(key)) continue;
      seen.add(key);
      const current = counts.get(key);
      if (current) current.count += 1;
      else counts.set(key, { node, count: 1 });
    }
  }
  let bestKey: string | null = null;
  let bestCount = 1;
  let bestNode: Condition | undefined;
  for (const [key, { node, count }] of counts) {
    if (
      count > bestCount ||
      (count === bestCount && bestKey !== null && key.length > bestKey.length)
    ) {
      bestKey = key;
      bestCount = count;
      bestNode = node;
    }
  }
  if (bestKey === null || bestNode === undefined) return null;

  const residuals: Condition[] = [];
  const rest: Condition[] = [];
  let insertAt = -1;
  for (const entry of entries) {
    if (entry.keySet.has(bestKey)) {
      if (insertAt === -1) insertAt = rest.length;
      const remaining = entry.conjuncts
        .filter((child) => child.key !== bestKey)
        .map((child) => child.node);
      residuals.push(remaining.length === 0 ? true : simplifyAll(remaining, keyCache));
    } else {
      rest.push(entry.arm);
    }
  }
  rest.splice(insertAt, 0, simplifyAll([bestNode, simplifyAny(residuals, keyCache)], keyCache));
  return rest;
};

// --- Core recursive simplification -----------------------------------------------------------

const simplifyAll = (rawArms: Condition[], keyCache: KeyCache): Condition => {
  const normalized = normalizeBooleanArms(rawArms, {
    isAbsorber: (arm) => arm === false,
    isIdentity: (arm) => arm === true,
    sameKindChildren: (arm) => (isPlainGroup(arm, 'all') ? arm.all : null),
    oppositeChildren: (arm) => (isPlainGroup(arm, 'any') ? arm.any : null),
    keyOf: (arm) => canonicalKey(arm, keyCache),
  });
  if (normalized === 'absorbed') return false;
  let arms = normalized.arms;
  if (arms.length <= 1) return allOf(arms);

  const passes: Array<(list: Condition[], cache: KeyCache) => Condition[] | false> = [
    simplifyAllPresence,
    simplifyAllMembership,
    simplifyAllIntervals,
    simplifyAllArrays,
  ];
  for (const pass of passes) {
    const next = pass(arms, keyCache);
    if (next === false) return false;
    arms = next;
    if (arms.length <= 1) return allOf(arms);
  }
  return allOf(arms);
};

const simplifyAny = (rawArms: Condition[], keyCache: KeyCache): Condition => {
  const normalized = normalizeBooleanArms(rawArms, {
    isAbsorber: (arm) => arm === true,
    isIdentity: (arm) => arm === false,
    sameKindChildren: (arm) => (isPlainGroup(arm, 'any') ? arm.any : null),
    oppositeChildren: (arm) => (isPlainGroup(arm, 'all') ? arm.all : null),
    keyOf: (arm) => canonicalKey(arm, keyCache),
  });
  if (normalized === 'absorbed') return true;
  let arms = normalized.arms;
  if (arms.length <= 1) return anyOf(arms);

  arms = simplifyAnyMembership(arms);
  if (arms.length <= 1) return anyOf(arms);

  arms = simplifyAnyArrays(arms, keyCache);
  if (arms.length <= 1) return anyOf(arms);

  const factored = factorAnyConjuncts(arms, keyCache);
  return factored ? simplifyAny(factored, keyCache) : anyOf(arms);
};

const isValidBranch = (branch: unknown): boolean =>
  typeof branch === 'boolean' ||
  (typeof branch === 'object' && branch !== null && !Array.isArray(branch));

const simplifyIf = (node: IfThenElse, keyCache: KeyCache): Condition => {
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
    return node.else === undefined ? true : simplifyAny([node.if, node.else], keyCache);
  }
  if (node.then === false && node.else === false) return false;
  if (node.else !== undefined) {
    const thenKey = canonicalKey(node.then, keyCache);
    const elseKey = canonicalKey(node.else, keyCache);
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
  const keyCache: KeyCache = new WeakMap();
  return mapCondition(condition, {
    after: (node) => {
      const mapped = node as Condition;
      const shape = conditionShape(mapped);
      if (shape === 'all') {
        const group = mapped as { all: Condition[]; error?: string };
        return group.error !== undefined ? mapped : simplifyAll(group.all, keyCache);
      }
      if (shape === 'any') {
        const group = mapped as { any: Condition[]; error?: string };
        return group.error !== undefined ? mapped : simplifyAny(group.any, keyCache);
      }
      if (shape === 'if') return simplifyIf(mapped as IfThenElse, keyCache);
      if (shape === 'field') return asMembershipLeaf(mapped) === 'empty-in' ? false : mapped;
      return mapped;
    },
  });
};
