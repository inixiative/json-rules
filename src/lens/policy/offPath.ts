import { KEY_SEPARATOR } from '@inixiative/field-map';
import type { MapVisit } from '../../fieldMap/walk.ts';
import type { Lens } from '../types.ts';
import { visitsOnPath } from './relationHops.ts';

/** A model read on its own, off every path from the anchor: only its own defaults narrow it. Its
 *  path is one no map can spell, as no name holds the separator keys are joined on. */
export const offPathVisit = ({ mapName, modelName }: Omit<MapVisit, 'relPath'>): MapVisit => ({
  mapName,
  modelName,
  relPath: [`${KEY_SEPARATOR}offpath`],
});

/** Whether no path from the anchor leads to a visit: a model read on its own, or one reached from
 *  it. */
export const isOffPath = (lens: Lens, { relPath }: MapVisit): boolean =>
  visitsOnPath(lens, relPath).length <= relPath.length;
