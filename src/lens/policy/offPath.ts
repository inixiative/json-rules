import { KEY_SEPARATOR } from '@inixiative/field-map';
import type { MapVisit } from '../../fieldMap/walk.ts';

const OFF_PATH_SEGMENT = `${KEY_SEPARATOR}offpath`;

/** A model read on its own, off every path from the anchor: only its own defaults narrow it. Its
 *  path is one no map can spell, as no name holds the separator keys are joined on. */
export const offPathVisit = ({ mapName, modelName }: Omit<MapVisit, 'relPath'>): MapVisit => ({
  mapName,
  modelName,
  relPath: [OFF_PATH_SEGMENT],
});

export const isOffPathVisit = (at: MapVisit): boolean => at.relPath[0] === OFF_PATH_SEGMENT;
