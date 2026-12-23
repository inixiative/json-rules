import type { LensFieldMap } from '../../fieldMap/types';
import { type MapVisit, walkMaps } from '../../fieldMap/walk.ts';
import { formatPathSegments, pathSegments } from '../../scope';
import type { Lens } from '../types.ts';

/** A relation a path crosses: the visit it reaches, its dotted prefix, and whether it's to-many. */
export type RelationHop = MapVisit & { prefix: string; isList: boolean };

/**
 * The relations a path crosses from a visit, read from the field maps — clamps apply to a relation
 * whether or not it is visible, so this walk does not gate. It stops at the first segment that
 * isn't a relation; `end` is the visit the last segment reaches when every segment is one.
 * `prefix` is prepended to each hop's dotted prefix (a `$`-scope ref).
 */
export const relationHops = (
  maps: Record<string, LensFieldMap>,
  from: MapVisit,
  path: string | readonly string[],
  prefix = '',
): { hops: RelationHop[]; end: MapVisit | null } => {
  const segments = typeof path === 'string' ? pathSegments(path) : path;
  const hops: RelationHop[] = [];
  for (const { index, field, at, entry, next } of walkMaps(maps, from, segments)) {
    if (!entry || !next) break;
    hops.push({
      ...next,
      relPath: [...at.relPath, field],
      prefix: `${prefix}${formatPathSegments(segments.slice(0, index + 1))}`,
      isList: entry.isList === true,
    });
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
export const visitsOnPath = (lens: Lens, relationPath: string | readonly string[]): MapVisit[] => [
  anchorVisit(lens),
  ...relationHops(lens.maps, anchorVisit(lens), relationPath).hops,
];
