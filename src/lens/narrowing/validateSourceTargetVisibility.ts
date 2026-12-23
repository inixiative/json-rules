import type { MapVisit } from '../../fieldMap/walk.ts';
import type { ValidationIssue } from '../../validation';
import {
  hiddenRelationPrefix,
  normalizeGroupBy,
  normalizeSource,
  type Policy,
  resolveVisit,
  shownLabelOrGroupBy,
} from '../policy';
import type { ModelDefaultNarrowing, ModelNarrowing } from '../types.ts';

// A label or axis is client-visible option data: at every visit the node applies to, it may cross
// only relations the lens shows there, and read only what every layer but the one that set it shows
// (`shownLabelOrGroupBy`, the rule projectLens enforces). That layer stays free to source a column it
// hides — visibility ≠ materialization within one layer.
export const validateSourceTargetVisibility = (
  narrowing: ModelNarrowing | ModelDefaultNarrowing,
  policy: Policy,
  visits: readonly MapVisit[],
  position: string,
  errors: ValidationIssue[],
): void => {
  const reported = new Set<string>();
  for (const at of visits) {
    const effect = resolveVisit(policy, at);
    for (const [field, entry] of Object.entries(narrowing.sources ?? {})) {
      const spec = normalizeSource(entry);
      for (const kind of ['label', 'groupBy'] as const) {
        if (spec[kind] === undefined || reported.has(`${field}|${kind}`)) continue;
        // The value in force is what's checked; only the node that set it is at fault.
        const declared = kind === 'label' ? spec.label : normalizeGroupBy(spec.groupBy);
        const inForce = effect.sources.get(field)?.[kind];
        if (JSON.stringify(declared) !== JSON.stringify(inForce?.value)) continue;
        const paths = [declared ?? []].flat();
        const off = paths
          .map((path) => hiddenRelationPrefix(policy, at, path))
          .find((hop) => hop !== null);
        if (off) {
          reported.add(`${field}|${kind}`);
          errors.push({
            path: `${position}.sources.${field}`,
            code: 'invalid_source',
            message: `${kind} '${String(spec[kind])}' crosses '${off}', a relation the lens does not show there (not turned on, or omitted)`,
          });
          continue;
        }
        if (shownLabelOrGroupBy<string | string[]>(policy, at, inForce) !== undefined) continue;
        reported.add(`${field}|${kind}`);
        errors.push({
          path: `${position}.sources.${field}`,
          code: 'invalid_source',
          message: `${kind} '${String(spec[kind])}' reads a column hidden by another layer`,
        });
      }
    }
  }
};
