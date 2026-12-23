import type { LensFieldMap } from '../../fieldMap/types';
import { type MapVisit, walkMaps } from '../../fieldMap/walk.ts';
import { formatPathSegments, pathSegments } from '../../scope';

/** A relation a path crosses: the visit it reaches, its dotted prefix, and whether it's to-many. */
export type RelationHop = {
  map: string;
  model: string;
  relPath: string[];
  prefix: string;
  isList: boolean;
};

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
): {
  hops: RelationHop[];
  end: MapVisit | null;
} => {
  const parts = typeof path === 'string' ? pathSegments(path) : path;
  const hops: RelationHop[] = [];
  let end: MapVisit | null = null;
  for (const { index: i, field, at, entry, next } of walkMaps(maps, from, path)) {
    if (!entry || !next) break;
    const relPath = [...at.relPath, field];
    hops.push({
      map: next.mapName,
      model: next.modelName,
      relPath,
      prefix: `${prefix}${formatPathSegments(parts.slice(0, i + 1))}`,
      isList: entry.isList === true,
    });
    if (i === parts.length - 1) end = { ...next, relPath: [...relPath] };
  }
  return { hops, end };
};
