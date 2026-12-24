import { fieldOf, separatedKey } from '@inixiative/field-map';
import { isPlainObject } from 'es-toolkit';
import type { LensFieldMap } from '../../fieldMap/types';
import { isMatchAll, isMatchNothing, matchNothing } from '../logical';
import type { PrismaWhere } from '../types';

export type ToOneFilter = {
  key: string;
  target: string;
  hasIsWrapper: boolean;
  inner: PrismaWhere;
};
export type ToManyFilter = { key: string; target: string; inner: PrismaWhere };
export type FoldContext = { map: LensFieldMap; keyCache: WeakMap<object, string | null> };

export const TO_MANY_FILTER_KEYS: readonly string[] = ['some', 'every', 'none'];

export const directRelationTarget = (
  map: LensFieldMap,
  model: string,
  key: string,
  isList: boolean,
): string | null => {
  const entry = fieldOf(map, model, key);
  return entry?.kind === 'object' && Boolean(entry.isList) === isList ? entry.type : null;
};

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
    for (const arm of Array.isArray(value) ? value : [value]) {
      if (isPlainObject(arm)) for (const inner of conjunctsOf(arm as PrismaWhere)) out.push(inner);
      else out.push({ AND: arm });
    }
  }
  return out;
};

const hasNonEmptyFilter = (where: PrismaWhere): boolean => {
  for (const key of Object.keys(where)) {
    if (key !== 'AND') return true;
    const value = where.AND;
    const arms = Array.isArray(value) ? value : [value];
    for (const arm of arms) {
      if (!isPlainObject(arm) || hasNonEmptyFilter(arm as PrismaWhere)) return true;
    }
  }
  return false;
};

type ParsedRelationFilter = {
  key: string;
  target: string;
  record: PrismaWhere;
  valueKeys: string[];
};

const singleRelationFilter = (
  arm: PrismaWhere,
  map: LensFieldMap,
  model: string,
  isList: boolean,
): ParsedRelationFilter | null => {
  const keys = Object.keys(arm);
  if (keys.length !== 1) return null;
  const target = directRelationTarget(map, model, keys[0], isList);
  if (!target) return null;
  const value = arm[keys[0]];
  if (!isPlainObject(value)) return null;
  const record = value as PrismaWhere;
  return { key: keys[0], target, record, valueKeys: Object.keys(record) };
};

const toOneFromParsed = (parsed: ParsedRelationFilter): ToOneFilter | null => {
  if (parsed.valueKeys.includes('isNot')) return null;
  if (parsed.valueKeys.includes('is')) {
    if (parsed.valueKeys.length !== 1 || !isPlainObject(parsed.record.is)) return null;
    return {
      key: parsed.key,
      target: parsed.target,
      hasIsWrapper: true,
      inner: parsed.record.is as PrismaWhere,
    };
  }
  if (!hasNonEmptyFilter(parsed.record)) return null;
  return { key: parsed.key, target: parsed.target, hasIsWrapper: false, inner: parsed.record };
};

export const asToOneFilter = (
  arm: PrismaWhere,
  map: LensFieldMap,
  model: string,
): ToOneFilter | null => {
  const parsed = singleRelationFilter(arm, map, model, false);
  return parsed ? toOneFromParsed(parsed) : null;
};

export const asToManyFilter = (
  arm: PrismaWhere,
  filterKey: 'some' | 'none',
  map: LensFieldMap,
  model: string,
): ToManyFilter | null => {
  const parsed = singleRelationFilter(arm, map, model, true);
  if (
    parsed?.valueKeys.length !== 1 ||
    parsed.valueKeys[0] !== filterKey ||
    !isPlainObject(parsed.record[filterKey])
  ) {
    return null;
  }
  return {
    key: parsed.key,
    target: parsed.target,
    inner: parsed.record[filterKey] as PrismaWhere,
  };
};

export const wrapToOne = (key: string, inner: PrismaWhere, hasIsWrapper: boolean): PrismaWhere => {
  if (isMatchNothing(inner)) return matchNothing();
  if (hasIsWrapper || isMatchAll(inner)) return { [key]: { is: inner } };
  return { [key]: inner };
};

export const guaranteedPresentToOnePaths = (
  arm: PrismaWhere,
  map: LensFieldMap,
  model: string,
): string[] => {
  const relation = asToOneFilter(arm, map, model);
  if (!relation) return [];
  const out = [relation.key];
  for (const inner of conjunctsOf(relation.inner)) {
    for (const sub of guaranteedPresentToOnePaths(inner, map, relation.target)) {
      out.push(separatedKey(relation.key, sub));
    }
  }
  return out;
};

export const absentToOnePath = (arm: unknown, map: LensFieldMap, model: string): string | null => {
  if (!isPlainObject(arm)) return null;
  const parsed = singleRelationFilter(arm as PrismaWhere, map, model, false);
  if (!parsed) return null;
  if (parsed.valueKeys.length === 1 && parsed.valueKeys[0] === 'is' && parsed.record.is === null)
    return parsed.key;
  const relation = toOneFromParsed(parsed);
  if (!relation) return null;
  const deeper = absentToOnePath(relation.inner, map, relation.target);
  return deeper ? separatedKey(relation.key, deeper) : null;
};
