import { keysOf } from '../../unknownKeys';
import { refuseUnknownKeys } from '../../validation';
import type { ModelNarrowing } from '../types.ts';
import { collectRefusals } from './collectRefusals.ts';
import { nodeBelow } from './nodeBelow.ts';
import { reportIssue } from './reportIssue.ts';
import type { CheckedLayer, CheckedNode } from './types.ts';
import { validateEnumSelection } from './validateEnumSelection.ts';
import { validateOrderBy } from './validateOrderBy.ts';
import { validateSelection } from './validateSelection.ts';
import { validateSource } from './validateSource.ts';
import { validateWhere } from './validateWhere.ts';

const NODE_KEYS = keysOf<ModelNarrowing>({
  picks: true,
  omits: true,
  enumPicks: true,
  enumOmits: true,
  where: true,
  sources: true,
  relations: true,
  orderBy: true,
});

/** One node of the layer, then the relation objects under it. */
export const validateNode = (layer: CheckedLayer, checkedNode: CheckedNode): void => {
  const { node, path, isDefault, relPath } = checkedNode;
  const onRootRow = !isDefault && relPath.length === layer.above.anchor.relPath.length;
  refuseUnknownKeys(node, NODE_KEYS, 'a node', path, layer);
  validateSelection(layer, checkedNode);
  validateEnumSelection(layer, checkedNode);
  collectRefusals(layer, () =>
    validateWhere(layer, checkedNode, node.where, `${path}.where`, onRootRow),
  );
  collectRefusals(layer, () => validateOrderBy(layer, checkedNode));
  for (const [field, entry] of Object.entries(node.sources ?? {}))
    collectRefusals(layer, () => validateSource(layer, checkedNode, field, entry));

  for (const [relation, relationObject] of Object.entries(node.relations ?? {})) {
    const below = nodeBelow(layer, checkedNode, relation, relationObject);
    if ('issue' in below) reportIssue(layer, `${path}.relations`, below.issue);
    else validateNode(layer, below.checkedNode);
  }
};
