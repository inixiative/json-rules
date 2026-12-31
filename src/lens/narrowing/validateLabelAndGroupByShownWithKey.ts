import { isEqualValue } from '../../equal.ts';
import {
  hiddenRelationPrefix,
  isFieldShown,
  lensPathEnd,
  normalizeGroupBy,
  resolveVisit,
  shownLabelOrGroupBy,
} from '../policy';
import type { SourceSpec } from '../types.ts';
import { reportIssue } from './reportIssue.ts';
import type { CheckedLayer, CheckedNode } from './types.ts';

/** A layer that declares a labelled source (directly, via `mapDefaults`, or by pointing at
 *  `mapDefaults` for the first time) shows both the sourced column and its label, or neither.
 *  A declared `groupBy` axis on a shown sourced column must also be shown. Later layers that only
 *  narrow or hide columns are not checked here: hiding the label shuts the source, hiding the key
 *  drops it, and hiding an axis drops the grouping. */
export const validateLabelAndGroupByShownWithKey = (
  layer: CheckedLayer,
  { composedVisits, isDefault }: CheckedNode,
  path: string,
  field: string,
  { label, groupBy, from }: SourceSpec,
): void => {
  const axes = normalizeGroupBy(groupBy);
  const declaresPointer = !isDefault && from === 'mapDefaults';
  if (label === undefined && axes === undefined && !declaresPointer) return;
  const { composed } = layer;
  for (const at of composedVisits) {
    const effect = resolveVisit(composed, at);
    const source = effect.sources.get(field);
    if (!source) continue;
    const fieldShown = isFieldShown(effect, field);
    const isNewPointer = declaresPointer && source.pointerLayerIndex === composed.layer?.index;

    const checksLabel =
      (label !== undefined && label === source.label) ||
      (isNewPointer && source.label !== undefined);
    if (checksLabel && source.label !== undefined) {
      const labelShown = shownLabelOrGroupBy(composed, at, source.label) !== undefined;
      if (fieldShown && !labelShown) {
        const crossed = hiddenRelationPrefix(composed, at, source.label);
        reportIssue(layer, path, {
          code: 'invalid_source',
          message: crossed
            ? `label '${source.label}' crosses '${crossed}', a relation the lens does not show there (not turned on, or omitted)`
            : `'${field}' is shown and its label '${source.label}' is hidden: show both or hide both`,
        });
      } else if (!fieldShown && lensPathEnd(composed, at, source.label) !== null) {
        reportIssue(layer, path, {
          code: 'invalid_source',
          message: `'${field}' is hidden and its label '${source.label}' is shown: show both or hide both`,
        });
      }
    }

    const checksGroupBy =
      fieldShown &&
      source.groupBy !== undefined &&
      ((axes !== undefined && isEqualValue(axes, source.groupBy)) || isNewPointer);
    if (checksGroupBy && source.groupBy !== undefined) {
      const crossed = source.groupBy
        .map((read) => hiddenRelationPrefix(composed, at, read))
        .find((relation) => relation !== null);
      if (crossed) {
        reportIssue(layer, path, {
          code: 'invalid_source',
          message: `groupBy '${source.groupBy}' crosses '${crossed}', a relation the lens does not show there (not turned on, or omitted)`,
        });
      } else if (shownLabelOrGroupBy(composed, at, source.groupBy) === undefined) {
        reportIssue(layer, path, {
          code: 'invalid_source',
          message: `groupBy '${source.groupBy}' reads a hidden column`,
        });
      }
    }
  }
};
