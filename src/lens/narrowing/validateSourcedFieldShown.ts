import { isFieldShown, lensPathEnd, resolveVisit } from '../policy';
import { reportIssue } from './reportIssue.ts';
import type { CheckedLayer, CheckedNode } from './types.ts';

/** A source written on a path shows its field wherever it shows its label: the label alone offers
 *  nothing. The label is the layer's own, or the one its pointer takes; a later layer may hide the
 *  field of a source above it. A model default is written for no path in particular, so where a path
 *  shows only its label it is no mistake. */
export const validateSourcedFieldShown = (
  layer: CheckedLayer,
  { composedVisits: [at], isDefault }: CheckedNode,
  path: string,
  field: string,
): void => {
  if (isDefault || !at) return;
  const { composed } = layer;
  const effect = resolveVisit(composed, at);
  const { label, pointerLayerIndex } = effect.sources.get(field) ?? {};
  if (!label || isFieldShown(effect, field)) return;
  if (![label.layerIndex, pointerLayerIndex].includes(composed.layer?.index)) return;
  if (!lensPathEnd(composed, at, label.value)) return;
  reportIssue(layer, path, {
    code: 'invalid_source',
    message: `'${field}' is hidden and its label '${label.value}' is shown, so the source offers nothing: show '${field}' or hide '${label.value}'`,
  });
};
