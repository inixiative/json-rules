import { type MapVisit, walkMaps } from '../../fieldMap/walk.ts';
import { OFF_PATH } from './layerNodes.ts';
import { resolveVisit } from './resolveVisit.ts';
import type { InForce, Policy } from './types.ts';
import { isFieldVisible } from './visitEffect.ts';

/** Whether some layer's mapDefaults declares the model's own source for `field` — what a
 *  `from: 'mapDefaults'` path source offers. It offers the model's rows whether or not the path
 *  reaches them, so the model's clamps are read off every path: one that reads a relation shown
 *  only along a path is refused. */
export const declaresModelSource = (
  policy: Policy,
  { mapName, modelName }: Omit<MapVisit, 'relPath'>,
  field: string,
): boolean => resolveVisit(policy, { mapName, modelName, relPath: OFF_PATH }).sources.has(field);

// Whether a path reads something hidden: a relation not shown, or a column a layer other than
// `exceptLayer` hides. One that doesn't resolve isn't hidden: the compile refuses it.
const readsHidden = (
  policy: Policy,
  from: MapVisit,
  path: string,
  exceptLayer: number,
): boolean => {
  for (const { at, field, entry } of walkMaps(policy.lens.maps, from, path))
    if (entry && !isFieldVisible(resolveVisit(policy, at), field, exceptLayer)) return true;
  return false;
};

/**
 * A source's label or axes at a visit, where the lens shows what they read: only relations shown
 * there, and only columns every layer but the one that set them shows. That layer may source a
 * column it hides itself; any other that hides it, an ancestor or a layer after, drops them, so
 * re-declaring an ancestor's label never revives what a layer in between hid.
 */
export const shownSourceRead = <T extends string | string[]>(
  policy: Policy,
  at: MapVisit,
  read: InForce<T> | undefined,
): T | undefined => {
  if (!read) return undefined;
  const paths: readonly string[] = typeof read.value === 'string' ? [read.value] : read.value;
  return paths.some((path) => readsHidden(policy, at, path, read.layer)) ? undefined : read.value;
};
