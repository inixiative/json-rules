import { isPlainObject } from 'lodash-es';
import { pruneAbsentArms } from '../../algebra';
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
  const result = pruneAbsentArms(initialArms, {
    presentPathsOf: (arm) => guaranteedPresentToOnePaths(arm, map, model),
    absentPathOf: (arm) => absentToOnePath(arm, map, model),
    disjunctsOf: (arm) => (isPlainWhereGroup(arm, 'OR') ? arm.OR : null),
    conjunctsOf: (arm) => (isPlainObject(arm) ? conjunctsOf(arm as PrismaWhere) : [arm]),
    rebuildDisjunction: orWhere,
  });
  return result === 'contradiction'
    ? 'contradiction'
    : { arms: result.arms, pruned: result.changed };
};
