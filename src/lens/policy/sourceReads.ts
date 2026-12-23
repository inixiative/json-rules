import type { MapVisit } from '../../fieldMap/walk.ts';
import { hiddenHop, resolvePolicyPath } from './lensPath.ts';
import { OFF_PATH, resolveVisit } from './resolveVisit.ts';
import { declaredKey } from './sourceSpec.ts';
import type { Policy, VisitEffect } from './types.ts';

/** Whether some layer's mapDefaults declares the model's own source for `field` — what a
 *  `from: 'mapDefaults'` path source offers. */
export const declaresModelSource = (
  policy: Policy,
  mapName: string,
  modelName: string,
  field: string,
): boolean => resolveVisit(policy, mapName, modelName, OFF_PATH).sources.has(field);

/**
 * Whether a source's label or axes, as in force at a visit, cross only relations the lens declares
 * there and read only columns every layer but their earliest declaration shows. The declaring
 * layer may source a column it hides itself; any other layer that hides it — an ancestor, or a
 * layer after — drops it, so re-declaring an ancestor's label never revives what a layer in
 * between hid. A path that doesn't resolve stays, for the compile to refuse.
 */
export const sourceReadsVisible = (
  policy: Policy,
  effect: VisitEffect,
  at: MapVisit,
  field: string,
  kind: 'label' | 'groupBy',
): boolean => {
  const value =
    kind === 'label' ? effect.sourceLabels.get(field) : effect.sourceGroupBys.get(field);
  if (value === undefined) return true;
  const from = effect.sourceDeclaredAt.get(declaredKey(field, kind, value));
  const shown = (reader: Policy, path: string): boolean =>
    resolvePolicyPath(reader, at, path).resolution.outcome !== 'hidden';
  // Skipping a layer's hiding only shows more: what every layer shows needs no second read.
  const all: Policy = { ...policy, clamp: true };
  const others: Policy = {
    ...all,
    skipHidingOf: from === undefined ? undefined : policy.chain[from],
  };
  return (typeof value === 'string' ? [value] : value).every(
    (path) => hiddenHop(policy, at, path) === null && (shown(all, path) || shown(others, path)),
  );
};
