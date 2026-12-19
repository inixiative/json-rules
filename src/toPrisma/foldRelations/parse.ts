import { fieldOf } from '@inixiative/field-map';
import { isPlainObject } from 'lodash-es';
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
    const list = Array.isArray(value) ? value : [value];
    for (const arm of list) {
      if (!isPlainObject(arm) || hasNonEmptyFilter(arm as PrismaWhere)) return true;
    }
  }
  return false;
};

const singleRelationEntry = (
  arm: PrismaWhere,
  map: LensFieldMap,
  model: string,
  isList: boolean,
): { key: string; target: string; record: PrismaWhere; valueKeys: string[] } | null => {
  const keys = Object.keys(arm);
  if (keys.length !== 1) return null;
  const target = directRelationTarget(map, model, keys[0], isList);
  if (!target) return null;
  const value = arm[keys[0]];
  if (!isPlainObject(value)) return null;
  const record = value as PrismaWhere;
  return { key: keys[0], target, record, valueKeys: Object.keys(record) };
};

export const asToOneFilter = (
  arm: PrismaWhere,
  map: LensFieldMap,
  model: string,
): ToOneFilter | null => {
  const entry = singleRelationEntry(arm, map, model, false);
  if (!entry || entry.valueKeys.includes('isNot')) return null;
  if (entry.valueKeys.includes('is')) {
    if (entry.valueKeys.length !== 1 || !isPlainObject(entry.record.is)) return null;
    return {
      key: entry.key,
      target: entry.target,
      hasIsWrapper: true,
      inner: entry.record.is as PrismaWhere,
    };
  }
  if (!hasNonEmptyFilter(entry.record)) return null;
  return { key: entry.key, target: entry.target, hasIsWrapper: false, inner: entry.record };
};

export const asToManyFilter = (
  arm: PrismaWhere,
  operator: 'some' | 'none',
  map: LensFieldMap,
  model: string,
): ToManyFilter | null => {
  const entry = singleRelationEntry(arm, map, model, true);
  if (
    !entry ||
    entry.valueKeys.length !== 1 ||
    entry.valueKeys[0] !== operator ||
    !isPlainObject(entry.record[operator])
  ) {
    return null;
  }
  return { key: entry.key, target: entry.target, inner: entry.record[operator] as PrismaWhere };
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
      out.push(`${relation.key}.${sub}`);
    }
  }
  return out;
};

export const absentToOnePath = (arm: unknown, map: LensFieldMap, model: string): string | null => {
  if (!isPlainObject(arm)) return null;
  const record = arm as PrismaWhere;
  const keys = Object.keys(record);
  if (keys.length !== 1) return null;
  const key = keys[0];
  const value = record[key];
  if (
    directRelationTarget(map, model, key, false) &&
    isPlainObject(value) &&
    Object.keys(value as PrismaWhere).length === 1 &&
    (value as PrismaWhere).is === null
  ) {
    return key;
  }
  const relation = asToOneFilter(record, map, model);
  if (!relation) return null;
  const deeper = absentToOnePath(relation.inner, map, relation.target);
  return deeper ? `${relation.key}.${deeper}` : null;
};
