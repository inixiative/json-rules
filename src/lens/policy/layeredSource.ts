import type { MapVisit } from '../../fieldMap/walk.ts';
import type { SourceEntry } from '../types.ts';
import { readClamp } from './readClamp.ts';
import { normalizeGroupBy, normalizeSource } from './sourceSpec.ts';
import type { InForce, PolicyLayer, VisitSource } from './types.ts';

// A later value replaces the one in force; restated, it stays with the layer that set it.
const settle = <T>(
  inForce: InForce<T> | undefined,
  value: T | undefined,
  layer: number,
): InForce<T> | undefined => {
  if (value === undefined) return inForce;
  const restated = inForce && JSON.stringify(inForce.value) === JSON.stringify(value);
  return restated ? inForce : { value, layer };
};

/** A column's source with one more layer's entry in it: every `where` applies, the last label and
 *  axes win, and the first pointer at the model's own source is the one that counts. */
export const layeredSource = (
  above: VisitSource | undefined,
  entry: SourceEntry,
  layer: PolicyLayer,
  at: MapVisit,
): VisitSource => {
  const { where, label, groupBy, from } = normalizeSource(entry);
  const pointsHere = from === 'mapDefaults' ? layer.index : undefined;
  return {
    wheres: [
      ...(above?.wheres ?? []),
      ...(where === undefined ? [] : [readClamp(where, layer, at)]),
    ],
    label: settle(above?.label, label, layer.index),
    groupBy: settle(above?.groupBy, normalizeGroupBy(groupBy), layer.index),
    pointsFrom: above?.pointsFrom ?? pointsHere,
  };
};
