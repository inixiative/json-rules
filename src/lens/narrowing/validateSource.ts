import { own } from '@inixiative/field-map';
import { isRelationEntry } from '../../fieldMap/entry';
import { refuseUnknownKeys } from '../../validation';
import { modelSourceIssue, normalizeSource, SOURCE_SPEC_KEYS, sourceEntryIssue } from '../policy';
import type { SourceEntry } from '../types.ts';
import { labelIssue } from './labelIssue.ts';
import { reportIssue } from './reportIssue.ts';
import { reservedNameIssue } from './reservedNameIssue.ts';
import { sourcePointerIssue } from './sourcePointerIssue.ts';
import type { CheckedLayer, CheckedNode } from './types.ts';
import { validateGroupBy } from './validateGroupBy.ts';
import { validateLabelAndGroupByShown } from './validateLabelAndGroupByShown.ts';
import { validateSourcedFieldShown } from './validateSourcedFieldShown.ts';
import { validateWhere } from './validateWhere.ts';

/** One entry of a node's `sources`: a column, and a spec its options can be fetched by. */
export const validateSource = (
  layer: CheckedLayer,
  checkedNode: CheckedNode,
  field: string,
  entry: SourceEntry,
): void => {
  const path = `${checkedNode.path}.sources.${field}`;
  const sourced = own(checkedNode.fields, field);
  if (!sourced) {
    const message = `field '${field}' not on model`;
    reportIssue(layer, `${checkedNode.path}.sources`, { code: 'not_in_lens', message });
    return;
  }
  if (isRelationEntry(sourced)) {
    const message = `'${field}' is a relation: a source offers a column's values`;
    reportIssue(layer, path, { code: 'wrong_kind', message });
    return;
  }
  const malformed = sourceEntryIssue(entry);
  reportIssue(layer, path, malformed);
  if (malformed) return;

  const spec = normalizeSource(entry);
  refuseUnknownKeys(spec, SOURCE_SPEC_KEYS, 'a source', path, layer);
  reportIssue(layer, path, sourcePointerIssue(checkedNode, spec));
  reportIssue(layer, path, labelIssue(layer, checkedNode, spec));
  reportIssue(layer, path, reservedNameIssue(field, spec));
  validateWhere(layer, checkedNode, spec.where, path);
  if (spec.from === 'mapDefaults' && !checkedNode.isDefault)
    reportIssue(layer, path, modelSourceIssue(layer.composed, checkedNode, field));
  // Last, since a clamp refused in this layer or above it ends them.
  validateGroupBy(layer, checkedNode, path, field, spec);
  validateLabelAndGroupByShown(layer, checkedNode, path, field, spec);
  validateSourcedFieldShown(layer, checkedNode, path, field);
};
