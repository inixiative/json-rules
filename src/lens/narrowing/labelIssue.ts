import { own } from '@inixiative/field-map';
import { isRelationEntry } from '../../fieldMap/entry';
import { labelColumn, type PathlessIssue } from '../policy';
import { toOnePathIssue } from '../sourceOptions.ts';
import type { SourceSpec } from '../types.ts';
import type { CheckedLayer, CheckedNode } from './types.ts';

/** Why a source's `label` can't be read. It is a column beside the sourced one, or a path to one
 *  through to-one relations. */
export const labelIssue = (
  { above }: CheckedLayer,
  checkedNode: CheckedNode,
  { label }: SourceSpec,
): PathlessIssue | null => {
  if (label === undefined) return null;
  const column = labelColumn(label);
  if (column === null) return toOnePathIssue(label, above.lens.maps, checkedNode, 'label');
  const entry = own(checkedNode.fields, column);
  if (!entry) return { code: 'not_in_lens', message: `label column '${label}' not on model` };
  if (isRelationEntry(entry))
    return { code: 'wrong_kind', message: `label '${label}' is a relation, not a column` };
  return null;
};
