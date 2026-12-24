import { isEqualValue } from '../../equal.ts';
import {
  hiddenRelationPrefix,
  normalizeGroupBy,
  resolveVisit,
  shownLabelOrGroupBy,
} from '../policy';
import type { SourceSpec } from '../types.ts';
import { reportIssue } from './reportIssue.ts';
import type { CheckedLayer, CheckedNode } from './types.ts';

// A label or axis is client-visible option data: at every visit the node applies to, it may cross
// only relations the lens shows there, and read only what every layer but the one that set it shows
// (`shownLabelOrGroupBy`, the rule projectLens enforces). That layer stays free to source a column it
// hides — visibility ≠ materialization within one layer.
export const validateLabelAndGroupByShown = (
  layer: CheckedLayer,
  { composedVisits }: CheckedNode,
  path: string,
  field: string,
  { label, groupBy }: SourceSpec,
): void => {
  if (label === undefined && groupBy === undefined) return;
  const { composed } = layer;
  for (const at of composedVisits) {
    const source = resolveVisit(composed, at).sources.get(field);
    for (const [kind, declared, inForce] of [
      ['label', label, source?.label],
      ['groupBy', normalizeGroupBy(groupBy), source?.groupBy],
    ] as const) {
      // Only the value in force is checked: another node of the layer may have replaced this one.
      if (declared === undefined || !isEqualValue(declared, inForce?.value)) continue;
      const crossed = [declared]
        .flat()
        .map((read) => hiddenRelationPrefix(composed, at, read))
        .find((relation) => relation !== null);
      if (crossed)
        reportIssue(layer, path, {
          code: 'invalid_source',
          message: `${kind} '${declared}' crosses '${crossed}', a relation the lens does not show there (not turned on, or omitted)`,
        });
      else if (shownLabelOrGroupBy<string | string[]>(composed, at, inForce) === undefined)
        reportIssue(layer, path, {
          code: 'invalid_source',
          message: `${kind} '${declared}' reads a column hidden by another layer`,
        });
    }
  }
};
