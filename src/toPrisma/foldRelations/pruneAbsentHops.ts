import { isPlainObject } from 'lodash-es';
import type { LensFieldMap } from '../../fieldMap/types';
import { isPlainWhereGroup, orWhere } from '../logical';
import type { PrismaWhere } from '../types';
import { absentToOnePath, conjunctsOf, guaranteedPresentToOnePaths } from './parse';

/** Prune dead absent-hop (`is: null`) OR arms beside siblings requiring those hops present. */
export const pruneAbsentHops = (
  initialArms: PrismaWhere[],
  map: LensFieldMap,
  model: string,
): { arms: PrismaWhere[]; pruned: boolean } | 'contradiction' => {
  let arms = initialArms;
  let pruned = false;
  for (let again = true; again; ) {
    again = false;
    const present = new Set<string>();
    for (const arm of arms) {
      for (const path of guaranteedPresentToOnePaths(arm, map, model)) present.add(path);
    }
    if (present.size === 0) break;

    const next: PrismaWhere[] = [];
    for (const arm of arms) {
      const directAbsent = absentToOnePath(arm, map, model);
      if (directAbsent !== null && present.has(directAbsent)) return 'contradiction';
      if (isPlainWhereGroup(arm, 'OR')) {
        const kept = arm.OR.filter((sub) => {
          const path = absentToOnePath(sub, map, model);
          return path === null || !present.has(path);
        });
        if (kept.length !== arm.OR.length) {
          if (kept.length === 0) return 'contradiction';
          again = pruned = true;
          if (kept.length === 1 && isPlainObject(kept[0])) {
            for (const inner of conjunctsOf(kept[0] as PrismaWhere)) next.push(inner);
          } else {
            next.push(orWhere(kept));
          }
          continue;
        }
      }
      next.push(arm);
    }
    arms = next;
  }
  return { arms, pruned };
};
