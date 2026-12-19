import { fieldOf } from '@inixiative/field-map';
import { isPlainObject } from 'lodash-es';
import { normalizeBooleanArms } from '../../algebra';
import type { LensFieldMap } from '../../fieldMap/types';
import { canonicalKey } from '../../traverse';
import {
  andWhere,
  isLogicalKey,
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
  TO_MANY_FILTER_KEYS,
} from './parse';
import { pruneAbsentHops } from './pruneAbsentHops';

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
  if (isLogicalKey(key)) {
    if (Array.isArray(value)) {
      let changed = false;
      const next = value.map((arm) => {
        const folded = isPlainObject(arm) ? foldAt(arm as PrismaWhere, context, model) : arm;
        if (folded !== arm) changed = true;
        return folded;
      });
      return changed ? next : value;
    }
    return isPlainObject(value) ? foldAt(value as PrismaWhere, context, model) : value;
  }
  const entry = fieldOf(context.map, model, key);
  if (entry?.kind !== 'object' || !isPlainObject(value)) return value;
  const record = value as PrismaWhere;
  if (entry.isList) {
    return mapEntries(record, (operator, inner) => {
      if (TO_MANY_FILTER_KEYS.includes(operator) && isPlainObject(inner)) {
        return foldAt(inner as PrismaWhere, context, entry.type);
      }
      return inner;
    });
  }
  const keys = Object.keys(record);
  if (keys.length === 0) return value;
  if (keys.length === 1 && (keys[0] === 'is' || keys[0] === 'isNot')) {
    return mapEntries(record, (_, inner) =>
      isPlainObject(inner) ? foldAt(inner as PrismaWhere, context, entry.type) : inner,
    );
  }
  const folded = foldAt(record, context, entry.type);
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
    if (
      key === 'AND' &&
      next !== where &&
      Array.isArray(next.AND) &&
      next.AND.every(isPlainObject)
    ) {
      return andWhere(next.AND as PrismaWhere[]);
    }
    if (key === 'NOT' && isPlainObject(next.NOT)) {
      const inner = next.NOT as PrismaWhere;
      if (isMatchAll(inner)) return matchNothing();
      if (isMatchNothing(inner)) return matchAll();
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
  if (raw.length === 0 || raw.some((arm) => !isPlainObject(arm))) return where;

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
  const normalizedArms = normalized.arms;
  if (normalized.changed) changed = true;
  if (normalizedArms.length === 0) return matchNothing();
  if (normalizedArms.length === 1) return normalizedArms[0];

  const grouped = foldRelationGroups(normalizedArms, context, model, {
    toManyOperator: 'some',
    combineToOne: orWhere,
    onEmptyToMany: matchNothing,
    foldInner: foldAt,
  });
  if (grouped.merged) changed = true;
  return changed ? orWhere(grouped.arms) : where;
};

const refold = (next: PrismaWhere, context: FoldContext, model: string): PrismaWhere =>
  isMatchNothing(next) || isMatchAll(next) ? next : foldAt(next, context, model);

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
    const result = pruneAbsentHops(arms, map, model);
    if (result === 'contradiction') return matchNothing();
    arms = result.arms;
    pruned = result.pruned;
  }

  const grouped = foldRelationGroups(arms, context, model, {
    toManyOperator: 'none',
    combineToOne: andWhere,
    onEmptyToMany: matchAll,
    foldInner: foldAt,
    onUnmerged: (arm) => foldChildren(arm, context, model),
    forceUnmerged: pruned,
  });
  if (pruned || grouped.merged) return refold(andWhere(grouped.arms), context, model);

  const childFolded = foldChildren(where, context, model);
  return childFolded === where ? where : refold(childFolded, context, model);
};
