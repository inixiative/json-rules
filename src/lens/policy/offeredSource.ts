import type { MapVisit } from '../../fieldMap/walk.ts';
import { shownLabelOrGroupBy } from './shownLabelOrGroupBy.ts';
import type { Policy, VisitSource } from './types.ts';

/** A column's source as a visit offers it: a label a layer hides shuts the source, as a `false`
 *  eligibility does, so it offers nothing and stays declared. A hidden axis drops grouping alone. */
export const offeredSource = (policy: Policy, at: MapVisit, source: VisitSource): VisitSource => {
  const label = shownLabelOrGroupBy(policy, at, source.label);
  const isLabelHidden = source.label !== undefined && label === undefined;
  return {
    ...source,
    wheres: isLabelHidden ? [...source.wheres, { where: false, narrowed: false }] : source.wheres,
    label,
    groupBy: shownLabelOrGroupBy(policy, at, source.groupBy),
  };
};
