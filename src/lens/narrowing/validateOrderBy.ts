import { orderByIssues } from '../policy';
import { reportIssue } from './reportIssue.ts';
import type { CheckedLayer, CheckedNode } from './types.ts';
import { visitsToCheck } from './visitsToCheck.ts';

// A node's row order, checked at every visit it applies to on the parent's surface (a `where`'s
// rule: never this layer's own picks / omits).
export const validateOrderBy = (layer: CheckedLayer, checkedNode: CheckedNode): void => {
  const { orderBy } = checkedNode.node;
  if (orderBy === undefined) return;
  const path = `${checkedNode.path}.orderBy`;
  if (checkedNode.isToOne)
    reportIssue(layer, path, {
      code: 'wrong_kind',
      message: 'a to-one relation has no rows to order',
    });
  for (const at of visitsToCheck(layer, checkedNode))
    for (const issue of orderByIssues(orderBy, layer.above, at, path))
      reportIssue(layer, issue.path, issue);
};
