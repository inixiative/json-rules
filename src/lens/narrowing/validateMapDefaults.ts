import { modelOf, own } from '@inixiative/field-map';
import { keysOf } from '../../unknownKeys';
import { refuseUnknownKeys } from '../../validation';
import { offPathVisit, type Policy, policyAbove, policyBelow, visitsOnSurface } from '../policy';
import type { NarrowingDefaults } from '../types.ts';
import { reportIssue } from './reportIssue.ts';
import type { CheckedLayer } from './types.ts';
import { validateEnumDefaults } from './validateEnumDefaults.ts';
import { validateNode } from './validateNode.ts';

const DEFAULTS_KEYS = keysOf<NarrowingDefaults>({ models: true, enums: true });

/** The layer's `mapDefaults`: each model's node, wherever the model is visited, and the values it
 *  leaves each enum. */
export const validateMapDefaults = (layer: CheckedLayer): void => {
  const { above, composed } = layer;
  const parentVisits = visitsOnSurface(above);
  const composedVisits = visitsOnSurface(composed);

  for (const [mapName, defaults] of Object.entries(layer.narrowing.mapDefaults ?? {})) {
    const fieldMap = own(above.lens.maps, mapName);
    if (!fieldMap) {
      reportIssue(layer, `mapDefaults.${mapName}`, { code: 'not_in_lens', message: 'not in lens' });
      continue;
    }
    refuseUnknownKeys(defaults, DEFAULTS_KEYS, "a map's defaults", `mapDefaults.${mapName}`, layer);
    validateEnumDefaults(layer, mapName, defaults.enums ?? {}, fieldMap.enums);

    for (const [modelName, node] of Object.entries(defaults.models ?? {})) {
      const path = `mapDefaults.${mapName}.models.${modelName}`;
      const model = modelOf(fieldMap, modelName);
      if (!model) {
        reportIssue(layer, path, { code: 'not_in_lens', message: 'not in fieldMap' });
        continue;
      }
      const isOfModel = (at: { mapName: string; modelName: string }) =>
        at.mapName === mapName && at.modelName === modelName;
      validateNode(layer, {
        node,
        path,
        inherited: defaultsAbove(layer, mapName, modelName),
        mapName,
        modelName,
        relPath: [],
        fields: model.fields,
        isDefault: true,
        isToOne: false,
        // The menu shows a model alike everywhere: one visit off every path stands for them all.
        parentVisits: layer.isFirst
          ? [offPathVisit({ mapName, modelName })]
          : parentVisits.filter(isOfModel),
        composedVisits: composedVisits.filter(isOfModel),
      });
    }
  }
};

// What the defaults above leave of a model, whatever path reaches it: their layers, less the paths,
// over a lens anchored at the model.
const defaultsAbove = (
  { above, ancestors }: CheckedLayer,
  mapName: string,
  model: string,
): Policy =>
  ancestors
    .filter((ancestor) => ancestor.at === undefined)
    .map((ancestor) => ({ ...ancestor, root: undefined }))
    .reduce(policyBelow, policyAbove({ parent: { ...above.lens, mapName, model } }));
