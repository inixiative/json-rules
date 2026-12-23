import type { MapVisit } from '../../fieldMap/walk.ts';
import type { SourceEntry } from '../types.ts';
import { readClamp } from './readClamp.ts';
import { normalizeGroupBy, normalizeSource } from './sourceSpec.ts';
import type { InForce, PolicyLayer, VisitSource } from './types.ts';

// A later value replaces the one in force; restated, it stays with the layer that set it.
const valueInForce = <T>(
  above: InForce<T> | undefined,
  value: T | undefined,
  layerIndex: number,
): InForce<T> | undefined => {
  if (value === undefined) return above;
  const restated = above && JSON.stringify(above.value) === JSON.stringify(value);
  return restated ? above : { value, layerIndex };
};

/** A column's source with one more layer's entry in it: every `where` applies, the last label and
 *  axes win, and the first pointer at the model's own source is the one that counts. */
export const layerSource = (
  above: VisitSource | undefined,
  entry: SourceEntry,
  layer: PolicyLayer,
  at: MapVisit,
): VisitSource => {
  const { where, label, groupBy, from } = normalizeSource(entry);
  return {
    wheres: [
      ...(above?.wheres ?? []),
      ...(where === undefined ? [] : [readClamp(where, layer, at)]),
    ],
    label: valueInForce(above?.label, label, layer.index),
    groupBy: valueInForce(above?.groupBy, normalizeGroupBy(groupBy), layer.index),
    pointerLayerIndex:
      above?.pointerLayerIndex ?? (from === 'mapDefaults' ? layer.index : undefined),
  };
};
