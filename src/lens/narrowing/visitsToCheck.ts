import type { MapVisit } from '../../fieldMap/walk.ts';
import type { CheckedLayer, CheckedNode } from './types.ts';

/** The visits a node's `where`s and `orderBy` are checked at: a later layer's, each one the
 *  composed lens shows; the first narrowing's, its one visit on the menu, which shows a model alike
 *  everywhere. */
export const visitsToCheck = (
  { isFirst }: CheckedLayer,
  { parentVisits, composedVisits }: CheckedNode,
): readonly MapVisit[] => (isFirst ? parentVisits : composedVisits);
