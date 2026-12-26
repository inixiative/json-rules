import { isEqualValue } from '../../equal.ts';
import { normalizeGroupBy, resolveVisit } from '../policy';
import { toOnePathIssue } from '../sourceOptions.ts';
import type { SourceSpec } from '../types.ts';
import { reportIssue } from './reportIssue.ts';
import type { CheckedLayer, CheckedNode } from './types.ts';

/** A source's `groupBy`: paths through to-one relations, and the axes in force if a layer above set
 *  some. */
export const validateGroupBy = (
  layer: CheckedLayer,
  checkedNode: CheckedNode,
  path: string,
  field: string,
  { groupBy }: SourceSpec,
): void => {
  const axes = normalizeGroupBy(groupBy);
  if (!axes) return;
  for (const axis of axes)
    reportIssue(layer, path, toOnePathIssue(axis, layer.above.lens.maps, checkedNode, 'groupBy'));

  // Every layer's `where` applies to one option set: other axes would silently regroup the options
  // the parent shows.
  for (const at of checkedNode.parentVisits) {
    const ancestorAxes = resolveVisit(layer.above, at).sources.get(field)?.groupBy;
    if (ancestorAxes && !isEqualValue(ancestorAxes, axes))
      reportIssue(layer, path, {
        code: 'not_visible',
        message: `groupBy [${axes}] conflicts with an ancestor layer's groupBy [${ancestorAxes}]`,
      });
  }
};
