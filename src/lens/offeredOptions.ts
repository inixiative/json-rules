import type { SourceOption } from '../fieldMap/types';
import type { MapVisit } from '../fieldMap/walk.ts';
import { andCondition } from '../traverse';
import { accumulateOption, sortOptions } from './optionSet.ts';
import { lensPathEnd, type Policy, shownSource, type VisitSource } from './policy';
import type { SourceValues } from './projectPaths.ts';

/** The options fetched for a field, as its source offers them at a visit, whatever lens fetched
 *  them: none where the source is shut or they carry a hidden label it isn't labelled by, and
 *  ungrouped where a layer hides an axis. A field with no source takes them as they are, as a
 *  source with no axes takes their groups. */
export const offeredOptions = (
  policy: Policy,
  at: MapVisit,
  source: VisitSource | undefined,
  { options, label }: SourceValues,
): readonly SourceOption[] => {
  if (!source) return options;
  const shown = shownSource(policy, at, source);
  if (andCondition(shown.wheres.map(({ narrowed }) => narrowed)) === false) return [];
  if (label !== undefined && label !== shown.label && !lensPathEnd(policy, at, label)) return [];
  const isAxisHidden = source.groupBy !== undefined && shown.groupBy === undefined;
  if (!isAxisHidden || !options.some(({ groups }) => groups)) return options;
  const byKey = new Map<string, SourceOption>();
  for (const option of options) accumulateOption(byKey, option.value, option.label, undefined);
  return sortOptions(byKey);
};
