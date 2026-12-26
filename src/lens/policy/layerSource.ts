import type { MapVisit } from '../../fieldMap/walk.ts';
import type { SourceEntry } from '../types.ts';
import { readClamp } from './readClamp.ts';
import { normalizeGroupBy, normalizeSource } from './sourceSpec.ts';
import type { PolicyLayer, VisitSource } from './types.ts';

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
    label: label ?? above?.label,
    blockedLabels: above?.blockedLabels ?? [],
    groupBy: normalizeGroupBy(groupBy) ?? above?.groupBy,
    pointerLayerIndex:
      above?.pointerLayerIndex ?? (from === 'mapDefaults' ? layer.index : undefined),
  };
};
