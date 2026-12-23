import { toManyHopError } from '../../errors';
import { isUntypedJsonEntry } from '../../fieldMap/entry';
import type { FieldMapEntry } from '../../fieldMap/types';
import { type MapVisit, toManyHop, walkMaps } from '../../fieldMap/walk.ts';
import { formatPathSegments, pathSegments } from '../../scope';
import { resolveVisit } from './resolveVisit.ts';
import type { Policy, VisitEffect } from './types.ts';
import { isFieldShown } from './visitEffect.ts';

/** The first relation a path crosses from a visit that is not shown there (off, or omitted), as
 *  its dotted prefix; null when every relation it crosses is shown. Columns are not its concern. */
export const hiddenRelationPrefix = (
  policy: Policy,
  from: MapVisit,
  path: string,
): string | null => {
  for (const { index, field, at, next } of walkMaps(policy.lens.maps, from, path))
    if (next && !resolveVisit(policy, at).shownRelations.has(field))
      return formatPathSegments(pathSegments(path).slice(0, index + 1));
  return null;
};

export type LensPathHop = {
  field: string;
  entry: FieldMapEntry;
  mapName: string;
  model: string;
  /** The relation path from the lens anchor to the model this hop reads. */
  relPath: string[];
};

/**
 * Where a dotted path lands through the lens, hop by hop. `hidden` is a field the model has but
 * the narrowing does not expose at this visit — a column it doesn't keep, or a relation it doesn't
 * turn on (or omits); `missing` is a field the model does not have (or a model the map does not
 * have); `pastScalar` is a segment after a scalar. A path that continues below a Json column
 * resolves at the column with the remainder in `jsonSubPath`.
 */
export type LensPathResolution =
  | { outcome: 'resolved'; hops: LensPathHop[]; terminal: LensPathHop; jsonSubPath: string[] }
  | { outcome: 'hidden' | 'missing' | 'pastScalar'; index: number; hops: LensPathHop[] };

/** A path's resolution, with the effect of the visit each declared segment is read at. */
export const resolvePolicyPath = (
  policy: Policy,
  from: MapVisit,
  path: string,
): { resolution: LensPathResolution; effects: VisitEffect[] } => {
  const segments = pathSegments(path);
  const hops: LensPathHop[] = [];
  const effects: VisitEffect[] = [];
  const stop = (outcome: 'hidden' | 'missing' | 'pastScalar', index: number) => ({
    resolution: { outcome, index, hops },
    effects,
  });
  for (const { index, field, at, entry, next } of walkMaps(policy.lens.maps, from, segments)) {
    if (!entry) return stop('missing', index);
    const effect = resolveVisit(policy, at);
    effects.push(effect);
    if (!isFieldShown(effect, field)) return stop('hidden', index);
    const relPath = [...at.relPath];
    const hop: LensPathHop = { field, entry, mapName: at.mapName, model: at.modelName, relPath };
    hops.push(hop);
    // A Json column declares no sub-fields: the path resolves at the column, and the evaluators
    // read the rest against its value.
    if (index === segments.length - 1 || isUntypedJsonEntry(entry)) {
      const jsonSubPath = segments.slice(index + 1);
      return { resolution: { outcome: 'resolved', hops, terminal: hop, jsonSubPath }, effects };
    }
    if (!next) return stop('pastScalar', index);
  }
  return stop('missing', segments.length);
};

/** Where a path ends through the lens: its last hop, and the effect of the visit it is read at. */
export type LensPathEnd = LensPathHop & {
  effect: VisitEffect;
  hops: LensPathHop[];
  /** Segments consumed below a Json boundary — empty when the path ends on the declared entry. */
  jsonSubPath: string[];
};

/** Where a path ends through the lens, or why it can't be read there: `message`, or — when it reads
 *  through a to-many relation — the arrayOperator form the compilers point at, or — when it stops
 *  at a relation the lens doesn't turn on — how to turn it on. */
export const readLensPath = (
  policy: Policy,
  from: MapVisit,
  path: string,
  message: string,
): { end: LensPathEnd } | { issue: { code: 'not_in_lens'; message: string } } => {
  const { resolution, effects } = resolvePolicyPath(policy, from, path);
  const segments = pathSegments(path);
  const upTo = (index: number): string => formatPathSegments(segments.slice(0, index + 1));
  const refuse = (why: string) => ({ issue: { code: 'not_in_lens' as const, message: why } });
  if (resolution.outcome === 'resolved') {
    const { hops, terminal, jsonSubPath } = resolution;
    const toMany = toManyHop(hops.slice(0, -1));
    if (toMany) return refuse(toManyHopError(path, { prefix: upTo(hops.indexOf(toMany)) }).message);
    return { end: { ...terminal, effect: effects[hops.length - 1], hops, jsonSubPath } };
  }
  if (resolution.outcome !== 'hidden') return refuse(message);
  const { index } = resolution;
  const { declaredRelations, hiding } = effects[index];
  const isOff =
    declaredRelations.has(segments[index]) &&
    !hiding.some(({ omits }) => omits?.includes(segments[index]));
  return refuse(
    isOff
      ? `'${upTo(index)}' is a relation the lens does not turn on (turn it on with \`relations\`)`
      : message,
  );
};

/** Where a path ends through the lens; null when `readLensPath` refuses it. */
export const lensPathEnd = (policy: Policy, from: MapVisit, path: string): LensPathEnd | null => {
  const read = readLensPath(policy, from, path, '');
  return 'end' in read ? read.end : null;
};
