import { toManyHopError } from '../../errors';
import { isJsonEntry, isRelationEntry } from '../../fieldMap/entry';
import type { FieldMapEntry } from '../../fieldMap/types';
import { type MapVisit, relationTargetOf, toManyHop, walkMaps } from '../../fieldMap/walk.ts';
import { pathSegments } from '../../scope';
import { relationHops } from './relationHops.ts';
import { resolveVisit } from './resolveVisit.ts';
import type { Policy, VisitEffect } from './types.ts';

/** The first relation a path crosses from a visit that is not shown there (off, or omitted), as
 *  its dotted prefix; null when every relation it crosses is shown. Columns are not its concern. */
export const hiddenHop = (policy: Policy, from: MapVisit, path: string): string | null => {
  let at = from;
  for (const hop of relationHops(policy.lens.maps, from, path).hops) {
    const relation = hop.relPath[hop.relPath.length - 1];
    if (!resolveVisit(policy, at.mapName, at.modelName, at.relPath).relations.has(relation))
      return hop.prefix;
    at = { mapName: hop.map, modelName: hop.model, relPath: hop.relPath };
  }
  return null;
};

/** Whether a visit shows a field: a relation when it is turned on there, a column when the picks
 *  keep it; omitted, neither. */
export const isFieldVisible = (effect: VisitEffect, fieldName: string): boolean => {
  if (effect.omits.has(fieldName)) return false;
  if (effect.relationFields.has(fieldName)) return effect.relations.has(fieldName);
  if (effect.picks !== null && !effect.picks.has(fieldName)) return false;
  return true;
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

export const resolvePolicyPath = (
  policy: Policy,
  from: MapVisit,
  path: string,
): { resolution: LensPathResolution; effects: VisitEffect[] } => {
  const parts = pathSegments(path);
  const hops: LensPathHop[] = [];
  const effects: VisitEffect[] = [];
  for (const { index: i, field: fieldName, at, entry, next } of walkMaps(
    policy.lens.maps,
    from,
    path,
  )) {
    if (!entry) return { resolution: { outcome: 'missing', index: i, hops }, effects };
    const effect = resolveVisit(policy, at.mapName, at.modelName, at.relPath);
    // A clamp may cross any relation not omitted, turned on or not.
    const visible =
      policy.clamp && isRelationEntry(entry)
        ? !effect.omits.has(fieldName)
        : isFieldVisible(effect, fieldName);
    if (!visible) return { resolution: { outcome: 'hidden', index: i, hops }, effects };
    const hop: LensPathHop = {
      field: fieldName,
      entry,
      mapName: at.mapName,
      model: at.modelName,
      relPath: [...at.relPath],
    };
    hops.push(hop);
    effects.push(effect);
    const last = i === parts.length - 1;
    // A Json column declares no sub-fields; the evaluators resolve the remainder against the
    // value, so the path resolves at the column and carries the remainder.
    if (last || isJsonEntry(entry)) {
      return {
        resolution: {
          outcome: 'resolved',
          hops,
          terminal: hop,
          jsonSubPath: last ? [] : parts.slice(i + 1),
        },
        effects,
      };
    }
    if (!next) return { resolution: { outcome: 'pastScalar', index: i, hops }, effects };
  }
  return { resolution: { outcome: 'missing', index: parts.length, hops }, effects };
};

/** Where a path ends through the lens; null when it doesn't resolve or continues past a to-many
 *  relation (`unresolvedIssue` says which). */
export const lensPathEnd = (
  policy: Policy,
  from: MapVisit,
  fieldPath: string,
): {
  mapName: string;
  modelName: string;
  relPath: string[];
  hops: LensPathHop[];
  entry: FieldMapEntry;
  terminalEffect: VisitEffect;
  terminalFieldName: string;
  /** Segments consumed below a Json boundary — empty when the path ends on the declared entry. */
  jsonSubPath: string[];
} | null => {
  const { resolution, effects } = resolvePolicyPath(policy, from, fieldPath);
  if (resolution.outcome !== 'resolved' || toManyHop(resolution.hops.slice(0, -1))) return null;
  const { hops, terminal, jsonSubPath } = resolution;
  return {
    mapName: terminal.mapName,
    modelName: terminal.model,
    relPath: terminal.relPath,
    hops,
    entry: terminal.entry,
    terminalEffect: effects[effects.length - 1],
    terminalFieldName: terminal.field,
    jsonSubPath,
  };
};

export type LensWalk = NonNullable<ReturnType<typeof lensPathEnd>>;

/** The issue for a path `lensPathEnd` refuses: `message`, or — when it stops at a relation the lens
 *  doesn't turn on — how to turn it on, or — when it reads through a to-many relation — the
 *  arrayOperator form the compilers point at. */
export const unresolvedIssue = (
  policy: Policy,
  from: MapVisit,
  path: string,
  message: string,
): { code: 'not_in_lens'; message: string } => {
  const { resolution } = resolvePolicyPath(policy, from, path);
  const segments = pathSegments(path);
  if (resolution.outcome === 'resolved') {
    const toMany = toManyHop(resolution.hops.slice(0, -1));
    if (!toMany) return { code: 'not_in_lens', message };
    const prefix = segments.slice(0, resolution.hops.indexOf(toMany) + 1).join('.');
    return { code: 'not_in_lens', message: toManyHopError(path, { prefix }).message };
  }
  if (resolution.outcome !== 'hidden') return { code: 'not_in_lens', message };
  const at = resolution.hops.at(-1);
  const visit = at
    ? { mapName: at.mapName, modelName: at.model, relPath: [...at.relPath, at.field] }
    : from;
  const target = at && relationTargetOf(at.entry, at.mapName);
  const reached = target ? { ...target, relPath: visit.relPath } : from;
  const effect = resolveVisit(policy, reached.mapName, reached.modelName, reached.relPath);
  const field = segments[resolution.index];
  if (!effect.relationFields.has(field) || effect.omits.has(field))
    return { code: 'not_in_lens', message };
  return {
    code: 'not_in_lens',
    message: `'${segments.slice(0, resolution.index + 1).join('.')}' is a relation the lens does not turn on (turn it on with \`relations\`)`,
  };
};
