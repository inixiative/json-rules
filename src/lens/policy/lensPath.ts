import { toManyHopError } from '../../errors';
import { isJsonEntry } from '../../fieldMap/entry';
import type { FieldMapEntry } from '../../fieldMap/types';
import { type MapVisit, toManyHop, walkMaps } from '../../fieldMap/walk.ts';
import { pathSegments } from '../../scope';
import { relationHops } from './relationHops.ts';
import { resolveVisit } from './resolveVisit.ts';
import type { Policy, VisitEffect } from './types.ts';
import { isFieldVisible, isOmitted } from './visitEffect.ts';

/** The first relation a path crosses from a visit that is not shown there (off, or omitted), as
 *  its dotted prefix; null when every relation it crosses is shown. Columns are not its concern. */
export const hiddenHop = (policy: Policy, from: MapVisit, path: string): string | null => {
  let at = from;
  for (const hop of relationHops(policy.lens.maps, from, path).hops) {
    if (!resolveVisit(policy, at).relations.has(hop.relPath[at.relPath.length])) return hop.prefix;
    at = hop;
  }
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

/** A path's resolution, with the effect of each visit it read: the last is where it stopped. */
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
    if (!isFieldVisible(effect, field)) return stop('hidden', index);
    const relPath = [...at.relPath];
    const hop: LensPathHop = { field, entry, mapName: at.mapName, model: at.modelName, relPath };
    hops.push(hop);
    // A Json column declares no sub-fields: the path resolves at the column, and the evaluators
    // read the rest against its value.
    if (index === segments.length - 1 || isJsonEntry(entry)) {
      const jsonSubPath = segments.slice(index + 1);
      return { resolution: { outcome: 'resolved', hops, terminal: hop, jsonSubPath }, effects };
    }
    if (!next) return stop('pastScalar', index);
  }
  return stop('missing', segments.length);
};

/** Where a path ends through the lens: the visit it is read at, the field there and its entry. */
export type LensWalk = MapVisit & {
  field: string;
  entry: FieldMapEntry;
  effect: VisitEffect;
  hops: LensPathHop[];
  /** Segments consumed below a Json boundary — empty when the path ends on the declared entry. */
  jsonSubPath: string[];
};

/** Where a path ends through the lens; null when it doesn't resolve or continues past a to-many
 *  relation (`unresolvedIssue` says which). */
export const lensPathEnd = (policy: Policy, from: MapVisit, path: string): LensWalk | null => {
  const { resolution, effects } = resolvePolicyPath(policy, from, path);
  if (resolution.outcome !== 'resolved' || toManyHop(resolution.hops.slice(0, -1))) return null;
  const { hops, terminal, jsonSubPath } = resolution;
  const { mapName, model: modelName, relPath, field, entry } = terminal;
  return {
    mapName,
    modelName,
    relPath,
    field,
    entry,
    effect: effects[hops.length - 1],
    hops,
    jsonSubPath,
  };
};

/** The issue for a path `lensPathEnd` refuses: `message`, or — when it stops at a relation the lens
 *  doesn't turn on — how to turn it on, or — when it reads through a to-many relation — the
 *  arrayOperator form the compilers point at. */
export const unresolvedIssue = (
  policy: Policy,
  from: MapVisit,
  path: string,
  message: string,
): { code: 'not_in_lens'; message: string } => {
  const code = 'not_in_lens';
  const { resolution, effects } = resolvePolicyPath(policy, from, path);
  const segments = pathSegments(path);
  if (resolution.outcome === 'resolved') {
    const toMany = toManyHop(resolution.hops.slice(0, -1));
    if (!toMany) return { code, message };
    const prefix = segments.slice(0, resolution.hops.indexOf(toMany) + 1).join('.');
    return { code, message: toManyHopError(path, { prefix }).message };
  }
  if (resolution.outcome !== 'hidden') return { code, message };
  const stopped = effects[resolution.index];
  const field = segments[resolution.index];
  if (!stopped.relationFields.has(field) || isOmitted(stopped, field)) return { code, message };
  const relation = segments.slice(0, resolution.index + 1).join('.');
  return {
    code,
    message: `'${relation}' is a relation the lens does not turn on (turn it on with \`relations\`)`,
  };
};
