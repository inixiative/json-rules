import { fieldOf } from '@inixiative/field-map';
import { isPlainObject } from 'lodash-es';
import type { LensFieldMap } from '../fieldMap/types';
import { canonicalKey } from '../traverse';
import {
  andWhere,
  isMatchAll,
  isMatchNothing,
  isPlainWhereGroup,
  matchAll,
  matchNothing,
  orWhere,
} from './logical';
import type { PrismaWhere } from './types';

type ToOneFilter = { key: string; target: string; hasIsWrapper: boolean; inner: PrismaWhere };
type ToManyFilter = { key: string; target: string; inner: PrismaWhere };
type FoldContext = { map: LensFieldMap; keyCache: WeakMap<object, string | null> };

const TO_MANY_FILTER_KEYS: readonly string[] = ['some', 'every', 'none'];

const isObject = (value: unknown): value is PrismaWhere => isPlainObject(value);

const toOneTarget = (map: LensFieldMap, model: string, key: string): string | null => {
  const entry = fieldOf(map, model, key);
  return entry?.kind === 'object' && !entry.isList ? entry.type : null;
};

const toManyTarget = (map: LensFieldMap, model: string, key: string): string | null => {
  const entry = fieldOf(map, model, key);
  return entry?.kind === 'object' && entry.isList ? entry.type : null;
};

/**
 * Fold sibling Prisma relation filters so one join or subquery serves them:
 * - Sibling to-one filters under `AND` or `OR` merge into one to-one filter.
 * - Sibling to-many `some` under `OR` and `none` under `AND` merge into one to-many filter.
 * - Dead absent-hop (`is: null`) OR arms beside siblings requiring that hop drop out.
 */
export const foldRelationFilters = (
  where: PrismaWhere,
  map: LensFieldMap | undefined,
  model: string | undefined,
): PrismaWhere => (map && model ? foldAt(where, { map, keyCache: new WeakMap() }, model) : where);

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
    for (const arm of Array.isArray(value) ? value : [value]) {
      if (isObject(arm)) for (const inner of conjunctsOf(arm)) out.push(inner);
      else out.push({ AND: arm });
    }
  }
  return out;
};

const asToOneFilter = (
  conjunct: PrismaWhere,
  map: LensFieldMap,
  model: string,
): ToOneFilter | null => {
  const keys = Object.keys(conjunct);
  if (keys.length !== 1) return null;
  const target = toOneTarget(map, model, keys[0]);
  if (!target) return null;
  const value = conjunct[keys[0]];
  if (!isObject(value)) return null;
  const valueKeys = Object.keys(value);
  if (valueKeys.includes('isNot')) return null;
  if (valueKeys.includes('is'))
    return valueKeys.length === 1 && isObject(value.is)
      ? { key: keys[0], target, hasIsWrapper: true, inner: value.is }
      : null;
  return conjunctsOf(value).length
    ? { key: keys[0], target, hasIsWrapper: false, inner: value }
    : null;
};

const asToManyFilter = (
  clause: PrismaWhere,
  operator: 'some' | 'none',
  map: LensFieldMap,
  model: string,
): ToManyFilter | null => {
  const keys = Object.keys(clause);
  if (keys.length !== 1) return null;
  const target = toManyTarget(map, model, keys[0]);
  if (!target) return null;
  const value = clause[keys[0]];
  if (!isObject(value)) return null;
  const valueKeys = Object.keys(value);
  return valueKeys.length === 1 && valueKeys[0] === operator && isObject(value[operator])
    ? { key: keys[0], target, inner: value[operator] }
    : null;
};

const wrapToOne = (key: string, inner: PrismaWhere, hasIsWrapper: boolean): PrismaWhere =>
  isMatchNothing(inner)
    ? matchNothing()
    : hasIsWrapper || isMatchAll(inner)
      ? { [key]: { is: inner } }
      : { [key]: inner };

const requiredPaths = (conjunct: PrismaWhere, map: LensFieldMap, model: string): string[] => {
  const relation = asToOneFilter(conjunct, map, model);
  if (!relation) return [];
  const out = [relation.key];
  for (const inner of conjunctsOf(relation.inner)) {
    for (const sub of requiredPaths(inner, map, relation.target))
      out.push(`${relation.key}.${sub}`);
  }
  return out;
};

const absentPath = (arm: unknown, map: LensFieldMap, model: string): string | null => {
  if (!isObject(arm)) return null;
  const keys = Object.keys(arm);
  if (keys.length !== 1) return null;
  const target = toOneTarget(map, model, keys[0]);
  if (!target) return null;
  const value = arm[keys[0]];
  if (!isObject(value)) return null;
  const valueKeys = Object.keys(value);
  if (valueKeys.length === 1 && valueKeys[0] === 'is' && value.is === null) return keys[0];
  const inner = valueKeys.length === 1 && valueKeys[0] === 'is' ? value.is : value;
  const deeper = absentPath(inner, map, target);
  return deeper ? `${keys[0]}.${deeper}` : null;
};

const mapEntries = (
  where: PrismaWhere,
  fn: (key: string, value: unknown) => unknown,
): PrismaWhere => {
  let out: PrismaWhere | null = null;
  for (const [key, value] of Object.entries(where)) {
    const next = fn(key, value);
    if (next !== value && out === null) out = { ...where };
    if (out !== null) out[key] = next;
  }
  return out ?? where;
};

const foldChild = (key: string, value: unknown, context: FoldContext, model: string): unknown => {
  if (key === 'AND' || key === 'OR' || key === 'NOT') {
    if (Array.isArray(value)) {
      let changed = false;
      const next = value.map((arm) => {
        const folded = isObject(arm) ? foldAt(arm, context, model) : arm;
        if (folded !== arm) changed = true;
        return folded;
      });
      return changed ? next : value;
    }
    return isObject(value) ? foldAt(value, context, model) : value;
  }
  const entry = fieldOf(context.map, model, key);
  if (entry?.kind !== 'object' || !isObject(value)) return value;
  if (entry.isList) {
    return mapEntries(value, (operator, inner) =>
      TO_MANY_FILTER_KEYS.includes(operator) && isObject(inner)
        ? foldAt(inner, context, entry.type)
        : inner,
    );
  }
  const keys = Object.keys(value);
  if (keys.length === 0) return value;
  if (keys.length === 1 && (keys[0] === 'is' || keys[0] === 'isNot')) {
    return mapEntries(value, (_, inner) =>
      isObject(inner) ? foldAt(inner, context, entry.type) : inner,
    );
  }
  const folded = foldAt(value, context, entry.type);
  return isMatchAll(folded) ? { is: {} } : folded;
};

const foldChildren = (where: PrismaWhere, context: FoldContext, model: string): PrismaWhere => {
  const next = mapEntries(where, (key, value) => foldChild(key, value, context, model));
  const keys = Object.keys(next);
  if (keys.length === 1) {
    const key = keys[0];
    if (key === 'OR' && Array.isArray(next.OR)) return foldOr(next, context, model);
    if (key === 'AND' && next !== where && Array.isArray(next.AND) && next.AND.every(isObject)) {
      return andWhere(next.AND);
    }
    if (key === 'NOT' && isObject(next.NOT)) {
      if (isMatchAll(next.NOT)) return matchNothing();
      if (isMatchNothing(next.NOT)) return matchAll();
    }
    const relation = asToOneFilter(next, context.map, model);
    if (relation && isMatchNothing(relation.inner)) return matchNothing();
    const some = asToManyFilter(next, 'some', context.map, model);
    if (some && isMatchNothing(some.inner)) return matchNothing();
    const none = asToManyFilter(next, 'none', context.map, model);
    if (none && isMatchNothing(none.inner)) return matchAll();
  }
  return next;
};

/** Shared grouping pass for sibling to-one and to-many (`some` in OR / `none` in AND) filters. */
const foldRelationGroups = (
  arms: PrismaWhere[],
  context: FoldContext,
  model: string,
  options: {
    toManyOperator: 'some' | 'none';
    combineToOne: (inners: PrismaWhere[]) => PrismaWhere;
    onEmptyToMany: () => PrismaWhere;
    onResidual?: (arm: PrismaWhere) => PrismaWhere;
  },
): { arms: PrismaWhere[]; merged: boolean } => {
  const toOneGroups = new Map<string, ToOneFilter[]>();
  const toManyGroups = new Map<string, { target: string; inners: PrismaWhere[] }>();
  const parsed = arms.map((arm) => {
    const toOne = asToOneFilter(arm, context.map, model);
    if (toOne) {
      const list = toOneGroups.get(toOne.key) ?? [];
      list.push(toOne);
      toOneGroups.set(toOne.key, list);
      return { arm, toOne, toMany: null as ToManyFilter | null };
    }
    const toMany = asToManyFilter(arm, options.toManyOperator, context.map, model);
    if (toMany) {
      const group = toManyGroups.get(toMany.key) ?? { target: toMany.target, inners: [] };
      group.inners.push(toMany.inner);
      toManyGroups.set(toMany.key, group);
    }
    return { arm, toOne: null as ToOneFilter | null, toMany };
  });

  const hasMerge =
    [...toOneGroups.values()].some((group) => group.length > 1) ||
    [...toManyGroups.values()].some((group) => group.inners.length > 1);
  if (!hasMerge && !options.onResidual) return { arms, merged: false };

  const emittedToOne = new Set<string>();
  const emittedToMany = new Set<string>();
  const out: PrismaWhere[] = [];
  for (const { arm, toOne, toMany } of parsed) {
    const toOneGroup = toOne ? toOneGroups.get(toOne.key) : undefined;
    if (toOne && toOneGroup && toOneGroup.length > 1) {
      if (emittedToOne.has(toOne.key)) continue;
      emittedToOne.add(toOne.key);
      const inner = foldAt(
        options.combineToOne(toOneGroup.map((member) => member.inner)),
        context,
        toOne.target,
      );
      out.push(
        wrapToOne(
          toOne.key,
          inner,
          toOneGroup.some((member) => member.hasIsWrapper),
        ),
      );
      continue;
    }
    const toManyGroup = toMany ? toManyGroups.get(toMany.key) : undefined;
    if (toMany && toManyGroup && toManyGroup.inners.length > 1) {
      if (emittedToMany.has(toMany.key)) continue;
      emittedToMany.add(toMany.key);
      const inner = foldAt(orWhere(toManyGroup.inners), context, toManyGroup.target);
      out.push(
        isMatchNothing(inner)
          ? options.onEmptyToMany()
          : { [toMany.key]: { [options.toManyOperator]: inner } },
      );
      continue;
    }
    out.push(options.onResidual ? options.onResidual(arm) : arm);
  }
  return { arms: out, merged: hasMerge };
};

const foldOr = (where: PrismaWhere, context: FoldContext, model: string): PrismaWhere => {
  const raw = where.OR as unknown[];
  if (raw.length === 0 || raw.some((arm) => !isObject(arm))) return where;

  let changed = false;
  const seen = new Set<string>();
  const deduped: PrismaWhere[] = [];
  for (const arm of raw as PrismaWhere[]) {
    const folded = foldAt(arm, context, model);
    if (folded !== arm) changed = true;
    if (isMatchAll(folded)) return matchAll();
    if (isMatchNothing(folded)) {
      changed = true;
      continue;
    }
    const key = canonicalKey(folded, context.keyCache);
    if (key !== null) {
      if (seen.has(key)) {
        changed = true;
        continue;
      }
      seen.add(key);
    }
    deduped.push(folded);
  }
  if (deduped.length <= 1) return deduped.length === 0 ? matchNothing() : deduped[0];

  const grouped = foldRelationGroups(deduped, context, model, {
    toManyOperator: 'some',
    combineToOne: orWhere,
    onEmptyToMany: matchNothing,
  });
  if (grouped.merged) changed = true;
  return changed ? orWhere(grouped.arms) : where;
};

const foldAt = (where: PrismaWhere, context: FoldContext, model: string): PrismaWhere => {
  const { map } = context;
  const keys = Object.keys(where);
  if (keys.length === 0) return where;
  if (keys.length === 1) {
    const key = keys[0];
    if (key === 'OR' && Array.isArray(where.OR)) return foldOr(where, context, model);
    if (key !== 'AND' && key !== 'NOT') {
      return fieldOf(map, model, key)?.kind === 'object'
        ? foldChildren(where, context, model)
        : where;
    }
  }

  let conjuncts = conjunctsOf(where);
  let mutated = false;

  // Prune dead absent-hop arms (`is: null`) beside siblings requiring those hops present.
  if (conjuncts.length > 1) {
    for (let again = true; again; ) {
      again = false;
      const present = new Set<string>();
      for (const conjunct of conjuncts) {
        for (const path of requiredPaths(conjunct, map, model)) present.add(path);
      }
      if (present.size === 0) break;
      const next: PrismaWhere[] = [];
      for (const conjunct of conjuncts) {
        const directAbsent = absentPath(conjunct, map, model);
        if (directAbsent !== null && present.has(directAbsent)) return matchNothing();
        if (isPlainWhereGroup(conjunct, 'OR')) {
          const kept = conjunct.OR.filter((arm) => {
            const path = absentPath(arm, map, model);
            return path === null || !present.has(path);
          });
          if (kept.length !== conjunct.OR.length) {
            if (kept.length === 0) return matchNothing();
            again = mutated = true;
            if (kept.length === 1 && isObject(kept[0])) {
              for (const inner of conjunctsOf(kept[0])) next.push(inner);
            } else {
              next.push(orWhere(kept));
            }
            continue;
          }
        }
        next.push(conjunct);
      }
      conjuncts = next;
    }
  }

  const probe = foldRelationGroups(conjuncts, context, model, {
    toManyOperator: 'none',
    combineToOne: andWhere,
    onEmptyToMany: matchAll,
    onResidual: mutated ? (conjunct) => foldChildren(conjunct, context, model) : undefined,
  });
  if (mutated) return andWhere(probe.arms);
  if (probe.merged) {
    // Fold any residual conjuncts that weren't part of a merged group.
    return andWhere(
      probe.arms.map((arm) => (conjuncts.includes(arm) ? foldChildren(arm, context, model) : arm)),
    );
  }
  const childFolded = foldChildren(where, context, model);
  if (childFolded === where) return where;
  return isMatchNothing(childFolded) || isMatchAll(childFolded)
    ? childFolded
    : foldAt(childFolded, context, model);
};
