import type { SourceOption } from '../fieldMap/types';
import type { MapVisit } from '../fieldMap/walk.ts';
import { andCondition } from '../traverse';
import { accumulateOption, sortOptions } from './optionSet.ts';
import {
  lensPathEnd,
  offeredSource,
  type Policy,
  shownLabelOrGroupBy,
  type VisitSource,
} from './policy';
import type { SourceValues } from './projectPaths.ts';

/** The options fetched for a field, as a visit offers them, whatever lens fetched them: none where
 *  the source is shut or they carry a hidden label, and ungrouped where any fetched or declared
 *  axis is hidden. */
export const offeredOptions = (
  policy: Policy,
  at: MapVisit,
  source: VisitSource | undefined,
  { options, label, groupBy }: SourceValues,
): readonly SourceOption[] => {
  if (label !== undefined && !lensPathEnd(policy, at, label)) return [];
  const offered = source && offeredSource(policy, at, source);
  if (offered && andCondition(offered.wheres.map(({ narrowed }) => narrowed)) === false) return [];
  const isAxisHidden =
    (groupBy !== undefined && shownLabelOrGroupBy(policy, at, [...groupBy]) === undefined) ||
    (source?.groupBy !== undefined && offered?.groupBy === undefined);
  if (!isAxisHidden || !options.some(({ groups }) => groups)) return options;
  const byKey = new Map<string, SourceOption>();
  for (const option of options) accumulateOption(byKey, option.value, option.label, undefined);
  return sortOptions(byKey);
};
