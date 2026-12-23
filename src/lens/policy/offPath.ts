import type { MapVisit } from '../../fieldMap/walk.ts';
import type { Lens } from '../types.ts';
import { visitsOnPath } from './relationHops.ts';

/** A model read on its own, off every path from the anchor: only its own defaults narrow it. */
export const offPathVisit = ({ mapName, modelName }: Omit<MapVisit, 'relPath'>): MapVisit => ({
  mapName,
  modelName,
  relPath: ['__offpath__'],
});

/** Whether no path from the anchor leads to a visit: a model read on its own, or one reached from
 *  it. The maps say so, not the name in its path, which a relation could hold. */
export const isOffPath = (lens: Lens, { relPath }: MapVisit): boolean =>
  visitsOnPath(lens, relPath).length <= relPath.length;
