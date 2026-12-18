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

export const isObject = (value: unknown): value is PrismaWhere => isPlainObject(value);

export const relationTarget = (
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
      if (isObject(arm)) for (const inner of conjunctsOf(arm)) out.push(inner);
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
      if (!isObject(arm) || hasNonEmptyFilter(arm)) return true;
    }
  }
  return false;
};

export const asToOneFilter = (
  arm: PrismaWhere,
  map: LensFieldMap,
  model: string,
): ToOneFilter | null => {
  const keys = Object.keys(arm);
  if (keys.length !== 1) return null;
  const target = relationTarget(map, model, keys[0], false);
  if (!target) return null;
  const value = arm[keys[0]];
  if (!isObject(value)) return null;
  const valueKeys = Object.keys(value);
  if (valueKeys.includes('isNot')) return null;
  if (valueKeys.includes('is')) {
    if (valueKeys.length !== 1 || !isObject(value.is)) return null;
    return { key: keys[0], target, hasIsWrapper: true, inner: value.is };
  }
  if (!hasNonEmptyFilter(value)) return null;
  return { key: keys[0], target, hasIsWrapper: false, inner: value };
};

export const asToManyFilter = (
  arm: PrismaWhere,
  operator: 'some' | 'none',
  map: LensFieldMap,
  model: string,
): ToManyFilter | null => {
  const keys = Object.keys(arm);
  if (keys.length !== 1) return null;
  const target = relationTarget(map, model, keys[0], true);
  if (!target) return null;
  const value = arm[keys[0]];
  if (!isObject(value)) return null;
  const valueKeys = Object.keys(value);
  if (valueKeys.length !== 1 || valueKeys[0] !== operator || !isObject(value[operator])) {
    return null;
  }
  return { key: keys[0], target, inner: value[operator] };
};

export const wrapToOne = (key: string, inner: PrismaWhere, hasIsWrapper: boolean): PrismaWhere => {
  if (isMatchNothing(inner)) return matchNothing();
  if (hasIsWrapper || isMatchAll(inner)) return { [key]: { is: inner } };
  return { [key]: inner };
};

export const requiredToOnePaths = (
  arm: PrismaWhere,
  map: LensFieldMap,
  model: string,
): string[] => {
  const relation = asToOneFilter(arm, map, model);
  if (!relation) return [];
  const out = [relation.key];
  for (const inner of conjunctsOf(relation.inner)) {
    for (const sub of requiredToOnePaths(inner, map, relation.target)) {
      out.push(`${relation.key}.${sub}`);
    }
  }
  return out;
};

export const absentToOnePath = (arm: unknown, map: LensFieldMap, model: string): string | null => {
  if (!isObject(arm)) return null;
  const keys = Object.keys(arm);
  if (keys.length !== 1) return null;
  const key = keys[0];
  const value = arm[key];
  if (
    relationTarget(map, model, key, false) &&
    isObject(value) &&
    Object.keys(value).length === 1 &&
    value.is === null
  ) {
    return key;
  }
  const relation = asToOneFilter(arm, map, model);
  if (!relation) return null;
  const deeper = absentToOnePath(relation.inner, map, relation.target);
  return deeper ? `${relation.key}.${deeper}` : null;
};
