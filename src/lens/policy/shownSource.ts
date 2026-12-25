import type { MapVisit } from '../../fieldMap/walk.ts';
import { shownLabelOrGroupBy } from './shownLabelOrGroupBy.ts';
import type { Policy, VisitSource } from './types.ts';

/** A column's source as a visit offers it. */
type ShownSource = Omit<VisitSource, 'label' | 'groupBy'> & { label?: string; groupBy?: string[] };

/** A label another layer hides shuts the source, as a `false` eligibility does: it offers nothing,
 *  never its values with no label, and stays declared. A hidden axis drops the grouping alone. */
export const shownSource = (policy: Policy, at: MapVisit, source: VisitSource): ShownSource => {
  const label = shownLabelOrGroupBy(policy, at, source.label);
  const isLabelHidden = source.label !== undefined && label === undefined;
  return {
    ...source,
    wheres: isLabelHidden ? [...source.wheres, { where: false, narrowed: false }] : source.wheres,
    label,
    groupBy: shownLabelOrGroupBy(policy, at, source.groupBy),
  };
};
