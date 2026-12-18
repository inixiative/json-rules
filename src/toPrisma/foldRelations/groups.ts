import { isMatchNothing, orWhere } from '../logical';
import type { PrismaWhere } from '../types';
import {
  asToManyFilter,
  asToOneFilter,
  type FoldContext,
  type ToManyFilter,
  type ToOneFilter,
  wrapToOne,
} from './parse';

export type FoldGroupOptions = {
  toManyOperator: 'some' | 'none';
  combineToOne: (inners: PrismaWhere[]) => PrismaWhere;
  onEmptyToMany: () => PrismaWhere;
  foldInner: (where: PrismaWhere, context: FoldContext, model: string) => PrismaWhere;
  onResidual?: (arm: PrismaWhere) => PrismaWhere;
  forceResidual?: boolean;
};

/** Merge sibling to-one and to-many (`some` in OR / `none` in AND) filters into one relation clause. */
export const foldRelationGroups = (
  arms: PrismaWhere[],
  context: FoldContext,
  model: string,
  options: FoldGroupOptions,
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

  let hasMerge = false;
  for (const group of toOneGroups.values()) {
    if (group.length > 1) {
      hasMerge = true;
      break;
    }
  }
  if (!hasMerge) {
    for (const group of toManyGroups.values()) {
      if (group.inners.length > 1) {
        hasMerge = true;
        break;
      }
    }
  }
  if (!hasMerge && !options.forceResidual) return { arms, merged: false };

  const emittedToOne = new Set<string>();
  const emittedToMany = new Set<string>();
  const out: PrismaWhere[] = [];
  for (const { arm, toOne, toMany } of parsed) {
    const toOneGroup = toOne ? toOneGroups.get(toOne.key) : undefined;
    if (toOne && toOneGroup && toOneGroup.length > 1) {
      if (emittedToOne.has(toOne.key)) continue;
      emittedToOne.add(toOne.key);
      const inner = options.foldInner(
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
      const inner = options.foldInner(orWhere(toManyGroup.inners), context, toManyGroup.target);
      if (isMatchNothing(inner)) {
        out.push(options.onEmptyToMany());
      } else {
        out.push({ [toMany.key]: { [options.toManyOperator]: inner } });
      }
      continue;
    }
    out.push(options.onResidual ? options.onResidual(arm) : arm);
  }
  return { arms: out, merged: hasMerge };
};
