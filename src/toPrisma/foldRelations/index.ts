import { fieldOf } from '@inixiative/field-map';
import { normalizeBooleanArms } from '../../algebra';
import type { LensFieldMap } from '../../fieldMap/types';
import { canonicalKey } from '../../traverse';
import {
  andWhere,
  isMatchAll,
  isMatchNothing,
  isPlainWhereGroup,
  matchAll,
  matchNothing,
  orWhere,
} from '../logical';
import type { PrismaWhere } from '../types';
import { foldRelationGroups } from './groups';
import {
  asToManyFilter,
  asToOneFilter,
  conjunctsOf,
  type FoldContext,
  isObject,
  TO_MANY_FILTER_KEYS,
} from './parse';
import { pruneDeadAbsentHops } from './pruneAbsentHops';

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
    return mapEntries(value, (operator, inner) => {
      if (TO_MANY_FILTER_KEYS.includes(operator) && isObject(inner)) {
        return foldAt(inner, context, entry.type);
      }
      return inner;
    });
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
  const rawKeys = Object.keys(where);
  if (rawKeys.length === 1 && rawKeys[0] === 'OR' && Array.isArray(where.OR)) {
    return foldOr(where, context, model);
  }
  const next = mapEntries(where, (key, value) => foldChild(key, value, context, model));
  const keys = Object.keys(next);
  if (keys.length === 1) {
    const key = keys[0];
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

const foldOr = (where: PrismaWhere, context: FoldContext, model: string): PrismaWhere => {
  const raw = where.OR as unknown[];
  if (raw.length === 0 || raw.some((arm) => !isObject(arm))) return where;

  let changed = false;
  const foldedArms = (raw as PrismaWhere[]).map((arm) => {
    const folded = foldAt(arm, context, model);
    if (folded !== arm) changed = true;
    return folded;
  });
  const normalized = normalizeBooleanArms(foldedArms, {
    isAbsorber: isMatchAll,
    isIdentity: isMatchNothing,
    sameKindChildren: (arm) => (isPlainWhereGroup(arm, 'OR') ? arm.OR : null),
    oppositeChildren: (arm) => (isPlainWhereGroup(arm, 'AND') ? arm.AND : null),
    keyOf: (arm) => canonicalKey(arm, context.keyCache),
  });
  if (normalized === 'absorbed') return matchAll();
  const deduped = normalized.arms;
  if (normalized.changed) changed = true;
  if (deduped.length === 0) return matchNothing();
  if (deduped.length === 1) return deduped[0];

  const grouped = foldRelationGroups(deduped, context, model, {
    toManyOperator: 'some',
    combineToOne: orWhere,
    onEmptyToMany: matchNothing,
    foldInner: foldAt,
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
      if (fieldOf(map, model, key)?.kind === 'object') return foldChildren(where, context, model);
      return where;
    }
  }

  let arms = conjunctsOf(where);
  let pruned = false;
  if (arms.length > 1) {
    const result = pruneDeadAbsentHops(arms, map, model);
    if (result === 'contradiction') return matchNothing();
    arms = result.arms;
    pruned = result.pruned;
  }

  const grouped = foldRelationGroups(arms, context, model, {
    toManyOperator: 'none',
    combineToOne: andWhere,
    onEmptyToMany: matchAll,
    foldInner: foldAt,
    onResidual: (arm) => foldChildren(arm, context, model),
    forceResidual: pruned,
  });
  if (pruned || grouped.merged) {
    const next = andWhere(grouped.arms);
    if (isMatchNothing(next) || isMatchAll(next)) return next;
    return foldAt(next, context, model);
  }

  const childFolded = foldChildren(where, context, model);
  if (childFolded === where) return where;
  if (isMatchNothing(childFolded) || isMatchAll(childFolded)) return childFolded;
  return foldAt(childFolded, context, model);
};
