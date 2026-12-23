import type { FieldMapEntry, LensFieldMap } from '../../fieldMap/types';
import { type MapVisit, walkMaps } from '../../fieldMap/walk.ts';
import { formatPathSegments, pathSegments } from '../../scope';
import type { Lens } from '../types.ts';

/** A relation a path crosses: the visit it reaches, its entry, and the path up to it. */
export type RelationHop = MapVisit & { entry: FieldMapEntry; prefix: string };

/**
 * The relations a path crosses from a visit, read from the field maps — clamps apply to a relation
 * whether or not it is visible, so this walk does not gate. It stops at the first segment that
 * isn't a relation; `end` is the visit the last segment reaches when every segment is one.
 * `scopePrefix` starts each hop's `prefix` (a `$`-scope ref).
 */
export const relationHops = (
  maps: Record<string, LensFieldMap>,
  from: MapVisit,
  path: string | readonly string[],
  scopePrefix = '',
): { hops: RelationHop[]; end: MapVisit | null } => {
  const segments = typeof path === 'string' ? pathSegments(path) : path;
  const hops: RelationHop[] = [];
  for (const { index, entry, next } of walkMaps(maps, from, segments)) {
    if (!entry || !next) break;
    const prefix = `${scopePrefix}${formatPathSegments(segments.slice(0, index + 1))}`;
    hops.push({ ...next, entry, prefix });
  }
  return { hops, end: hops.length === segments.length ? (hops.at(-1) ?? null) : null };
};

/** Where every relation path starts: the lens's own model. */
export const anchorVisit = (lens: Lens): MapVisit => ({
  mapName: lens.mapName,
  modelName: lens.model,
  relPath: [],
});

/** The visits down a relation path from the lens's anchor, the anchor first. */
export const visitsOnPath = (lens: Lens, relationPath: string | readonly string[]): MapVisit[] => {
  const visits = [anchorVisit(lens)];
  for (const { next } of walkMaps(lens.maps, visits[0], relationPath)) if (next) visits.push(next);
  return visits;
};
