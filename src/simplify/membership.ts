import { separatedKey } from '@inixiative/field-map';
import { Operator } from '../operator';
import { type FieldKind, isNumericKind, POSITIVE_EXACT_OPERATORS } from '../operatorCatalog';
import type { Condition } from '../types';
import { applyArmEdits, collapseGroup, emptyArmEdits, groupArms } from './edits';
import {
  asPlainFieldRule,
  hasOnlyDefinedKeys,
  normalizeNumber,
  PLAIN_LITERAL_FIELD_KEYS,
} from './leaves';

type Literal = string | number | boolean;

type MembershipLeaf = {
  field: string;
  caseInsensitive: boolean | undefined;
  coerceType: FieldKind | undefined;
  kind: 'string' | 'number' | 'boolean';
  values: Literal[];
  bucket: string;
};

const literalKindOf = (value: unknown): 'string' | 'number' | 'boolean' | null => {
  if (typeof value === 'string') return 'string';
  if (typeof value === 'number' && Number.isFinite(value)) return 'number';
  if (typeof value === 'boolean') return 'boolean';
  return null;
};

const literalComparisonKey = (value: Literal, caseInsensitive: boolean): Literal =>
  caseInsensitive && typeof value === 'string' ? value.toLowerCase() : value;

const intersectLiterals = (
  groups: readonly (readonly Literal[])[],
  caseInsensitive: boolean,
): Literal[] => {
  const common = new Map<Literal, Literal>();
  for (const value of groups[0]) {
    const key = literalComparisonKey(value, caseInsensitive);
    if (!common.has(key)) common.set(key, value);
  }
  for (let i = 1; i < groups.length && common.size > 0; i++) {
    const allowed = new Set(groups[i].map((value) => literalComparisonKey(value, caseInsensitive)));
    for (const key of common.keys()) {
      if (!allowed.has(key)) common.delete(key);
    }
  }
  return [...common.values()];
};

const unionLiterals = (
  groups: readonly (readonly Literal[])[],
  caseInsensitive: boolean,
): Literal[] => {
  const seen = new Map<Literal, Literal>();
  for (const values of groups) {
    for (const value of values) {
      const key = literalComparisonKey(value, caseInsensitive);
      if (!seen.has(key)) seen.set(key, value);
    }
  }
  return [...seen.values()];
};

const asMembershipLeaf = (arm: Condition): MembershipLeaf | null => {
  const rule = asPlainFieldRule(arm);
  if (!rule) return null;
  const record = rule as unknown as Record<string, unknown>;
  if (
    !hasOnlyDefinedKeys(record, PLAIN_LITERAL_FIELD_KEYS) ||
    !POSITIVE_EXACT_OPERATORS.includes(rule.operator)
  ) {
    return null;
  }
  let rawList: unknown[] | null = null;
  if (rule.operator === Operator.equals) rawList = [rule.value];
  else if (Array.isArray(rule.value)) rawList = rule.value;
  if (!rawList || rawList.length === 0) return null;

  let kind: 'string' | 'number' | 'boolean' | null = null;
  const values: Literal[] = [];
  for (const item of rawList) {
    const itemKind = literalKindOf(item);
    if (!itemKind || (kind !== null && kind !== itemKind)) return null;
    kind = itemKind;
    values.push(typeof item === 'number' ? normalizeNumber(item) : (item as Literal));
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

const emitMembership = (leaf: MembershipLeaf, values: Literal[]): Condition => {
  const node: Record<string, unknown> = {
    field: leaf.field,
    operator: values.length === 1 ? Operator.equals : Operator.in,
    value: values.length === 1 ? values[0] : values,
  };
  if (leaf.caseInsensitive !== undefined) node.caseInsensitive = leaf.caseInsensitive;
  if (leaf.coerceType !== undefined) node.coerceType = leaf.coerceType;
  return node as unknown as Condition;
};

const hasExactEqualitySemantics = (leaf: MembershipLeaf): boolean => {
  if (leaf.kind === 'number') {
    return (
      leaf.coerceType === undefined ||
      leaf.coerceType === 'String' ||
      isNumericKind(leaf.coerceType)
    );
  }
  if (leaf.kind === 'boolean') {
    return leaf.coerceType === undefined || leaf.coerceType === 'Boolean';
  }
  return leaf.coerceType === 'String';
};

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

export const simplifyAllMembership = (arms: Condition[]): Condition[] | false => {
  const edits = emptyArmEdits();
  for (const { indices, items: leaves } of groupArms(arms, asMembershipLeaf).values()) {
    if (leaves.length < 2) continue;
    const first = leaves[0];
    const caseInsensitive = first.kind === 'string' && first.caseInsensitive === true;

    if (!hasExactEqualitySemantics(first)) {
      dropSupersets(leaves, indices, caseInsensitive, edits.drop);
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
      dropSupersets(leaves, indices, false, edits.drop);
      continue;
    }
    const merged = intersectLiterals(
      leaves.map((leaf) => leaf.values),
      caseInsensitive,
    );
    if (merged.length === 0) return false;
    collapseGroup(indices, emitMembership(first, merged), edits);
  }
  return applyArmEdits(arms, edits);
};

export const simplifyAnyMembership = (arms: Condition[]): Condition[] => {
  const edits = emptyArmEdits();
  for (const { indices, items: leaves } of groupArms(arms, asMembershipLeaf).values()) {
    if (leaves.length < 2) continue;
    const first = leaves[0];
    const merged = unionLiterals(
      leaves.map((leaf) => leaf.values),
      first.kind === 'string' && first.caseInsensitive === true,
    );
    collapseGroup(indices, emitMembership(first, merged), edits);
  }
  return applyArmEdits(arms, edits);
};
