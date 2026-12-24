import { modelOf, own } from '@inixiative/field-map';
import { anchorVisit, policyBelow } from '../policy';
import { reportIssue } from './reportIssue.ts';
import type { CheckedLayer } from './types.ts';
import { validateNode } from './validateNode.ts';

/** The layer's `root`: the paths it narrows from the lens's own model. */
export const validateRoot = (layer: CheckedLayer): void => {
  const { narrowing, above } = layer;
  if (!narrowing.root) return;
  const { maps, mapName, model: modelName } = above.lens;
  const fieldMap = own(maps, mapName);
  const model = modelOf(fieldMap, modelName);
  if (!model) {
    const message = fieldMap
      ? `lens model '${modelName}' not in fieldMap`
      : `lens map '${mapName}' not in lens`;
    reportIssue(layer, 'root', { code: 'not_in_lens', message });
    return;
  }
  const anchor = anchorVisit(above.lens);
  validateNode(layer, {
    node: narrowing.root,
    path: 'root',
    inherited: policyBelow(above, { ...narrowing, root: undefined }),
    ...anchor,
    fields: model.fields,
    isDefault: false,
    isToOne: false,
    parentVisits: [anchor],
    composedVisits: [anchor],
  });
};
