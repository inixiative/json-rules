import { fieldOf, modelOf, own, separatedKey } from '@inixiative/field-map';
import { relationNotValue } from '../errors';
import { isExistenceTest } from '../field';
import { Operator } from '../operator';
import { NULL_MATCHING_EXISTENCE_OPERATORS } from '../operatorCatalog';
import { pathSegments } from '../scope';
import { someCondition } from '../traverse';
import type { Condition, Rule } from '../types';
import { parseEndpointKey } from './endpointKey.ts';
import { isJsonEntry, isRelationEntry } from './entry';
import type { FieldMapEntry, LensFieldMap } from './types';

/** A model a walk stands on, and the relation path that reached it. */
export type MapVisit = { mapName: string; modelName: string; relPath: readonly string[] };

/** One segment of a walk: the entry it names at `at` (undefined when undeclared), and the model a
 *  relation entry leads to. */
export type MapStep = {
  index: number;
  field: string;
  at: MapVisit;
  entry: FieldMapEntry | undefined;
  next: { mapName: string; modelName: string } | null;
};

/** The model a relation entry leads to, in this map or across a bridge; null for a column. */
export const relationTargetOf = (
  entry: FieldMapEntry,
  currentMap: string,
): { mapName: string; modelName: string } | null => {
  if (entry.kind === 'object') return { mapName: currentMap, modelName: entry.type };
  if (entry.kind === 'bridge') return parseEndpointKey(entry.type, currentMap);
  return null;
};

/**
 * The one walk of a dotted path through field maps: each segment read at the model the previous
 * relation reached. It ends after an undeclared segment or a column; callers stop earlier where
 * their semantics do (a bridge, a hidden field, a Json boundary).
 */
export function* walkMaps(
  maps: Record<string, LensFieldMap>,
  from: MapVisit,
  path: string,
): Generator<MapStep> {
  const parts = pathSegments(path);
  let at: MapVisit = from;
  for (let index = 0; index < parts.length; index++) {
    const field = parts[index];
    const entry = fieldOf(own(maps, at.mapName), at.modelName, field);
    const next = entry ? relationTargetOf(entry, at.mapName) : null;
    yield { index, field, at, entry, next };
    if (!next) return;
    at = { ...next, relPath: [...at.relPath, field] };
  }
}

/** A relation the walk crossed on the way to the terminal segment. */
export type MapHop = { field: string; prefix: string; entry: FieldMapEntry; from: string };

/** The first to-many relation among the hops a path crosses before its end: a plain path that
 *  continues past one reads no single row, so every rail refuses it. */
export const toManyHop = <Hop extends { entry: FieldMapEntry }>(
  hops: readonly Hop[],
): Hop | undefined => hops.find((hop) => hop.entry.isList === true);

/**
 * A dot-notation field path walked through a LensFieldMap — the one walk both compilers use:
 * - `direct`      the path ends on a declared field (`entry`), a column of `model` or a relation
 * - `json-path`   it reaches a Json column (`column`) and continues as a JSON path
 * - `bridge`      it crosses a bridge to another source
 * - `past-scalar` it continues past a non-Json column, which has no sub-fields
 * - `fallback`    a segment isn't declared; the compilers read the path as written
 * `hops` are the relations crossed before the terminal segment, outermost first.
 */
export type MapWalkResult =
  | { kind: 'direct'; hops: MapHop[]; entry: FieldMapEntry; model: string; column: string }
  | {
      kind: 'json-path';
      hops: MapHop[];
      entry: FieldMapEntry;
      model: string;
      column: string;
      stopIndex: number;
      jsonPath: string[];
    }
  | { kind: 'bridge'; hops: MapHop[] }
  | { kind: 'past-scalar'; hops: MapHop[]; column: string }
  | { kind: 'fallback'; hops: MapHop[] };

export const walkFieldPath = (
  field: string,
  map: LensFieldMap,
  rootModel: string,
): MapWalkResult => {
  const parts = pathSegments(field);
  const hops: MapHop[] = [];
  let model = rootModel;
  let prefix = '';
  for (let i = 0; i < parts.length; i++) {
    const column = parts[i];
    const entry = fieldOf(map, model, column);
    if (!entry) return { kind: 'fallback', hops };
    if (entry.kind === 'bridge') return { kind: 'bridge', hops };
    const last = i === parts.length - 1;
    if (entry.kind === 'object') {
      if (!modelOf(map, entry.type)) return { kind: 'fallback', hops };
      if (last) return { kind: 'direct', hops, entry, model, column };
      prefix = prefix ? `${prefix}.${column}` : column;
      hops.push({ field: column, prefix, entry, from: model });
      model = entry.type;
      continue;
    }
    if (last) return { kind: 'direct', hops, entry, model, column };
    if (isJsonEntry(entry))
      return {
        kind: 'json-path',
        hops,
        entry,
        model,
        column,
        stopIndex: i + 1,
        jsonPath: parts.slice(i + 1),
      };
    return { kind: 'past-scalar', hops, column };
  }
  return { kind: 'fallback', hops };
};

/** A field's walk, when a map and model are given. */
export const walkWith = (
  field: string,
  map: LensFieldMap | undefined,
  model: string | undefined,
): MapWalkResult | undefined => (map && model ? walkFieldPath(field, map, model) : undefined);

/** Memoized `walkFieldPath` keyed by `(model, field)` inside a call-scoped cache map. */
export const walkFieldCached = (
  cache: Map<string, MapWalkResult | undefined>,
  field: string,
  map: LensFieldMap,
  model: string,
): MapWalkResult | undefined => {
  const key = separatedKey(model, field);
  if (cache.has(key)) return cache.get(key);
  const walked = walkFieldPath(field, map, model);
  cache.set(key, walked);
  return walked;
};

/** The declared entry a field path ends on, when the map declares it. */
export const fieldEntry = (
  field: string,
  map: LensFieldMap | undefined,
  model: string | undefined,
): FieldMapEntry | undefined => {
  const walk = walkWith(field, map, model);
  return walk?.kind === 'direct' ? walk.entry : undefined;
};

/**
 * The dotted prefixes of an already-computed walk that end on an OPTIONAL to-one relation,
 * outermost first — every hop at which the path can be absent as a whole. Same licensing
 * authority as `isRequired` on a column.
 */
export const optionalToOneHops = (walk: MapWalkResult): string[] => {
  if (walk.hops.length === 0) return [];
  const out: string[] = [];
  for (const hop of walk.hops) {
    if (!hop.entry.isList && hop.entry.isRequired === false) out.push(hop.prefix);
  }
  return out;
};

/**
 * The declared scalar/enum FK column entries on `fromModel` for a forward to-one relation
 * (`fromFields` matching `toFields`, every FK column declared non-relation, non-list, non-Json).
 * Null when the relation is a list, a reverse relation, or lacks matching declared FK columns.
 */
export const forwardFkColumns = (
  map: LensFieldMap,
  fromModel: string,
  entry: FieldMapEntry,
): FieldMapEntry[] | null => {
  if (entry.kind !== 'object' || entry.isList) return null;
  if (!entry.fromFields?.length || entry.fromFields.length !== entry.toFields?.length) return null;
  const cols: FieldMapEntry[] = [];
  for (const fkName of entry.fromFields) {
    const fk = fieldOf(map, fromModel, fkName);
    if (!fk || isRelationEntry(fk) || fk.isList || isJsonEntry(fk)) return null;
    cols.push(fk);
  }
  return cols;
};

/**
 * Under enforced DB FK referential integrity, rewrite a `direct` walk across a single-column
 * forward FK into the owning model's local FK path so SQL and Prisma query the FK column directly
 * without joining the related table:
 * - relation walk (for existence tests): `org` → `orgId`, `a.org` → `a.orgId`
 * - target-key walk: `org.id` → `orgId`, `a.org.id` → `a.orgId`
 */
export const forwardFkPath = (
  walk: MapWalkResult | undefined,
  map: LensFieldMap | undefined,
): string | null => {
  if (!map || walk?.kind !== 'direct' || toManyHop(walk.hops)) return null;
  const isRel = walk.entry.kind === 'object';
  let ownerModel: string;
  let rel: FieldMapEntry;
  let prefix: string | undefined;
  if (isRel) {
    ownerModel = walk.model;
    rel = walk.entry;
    prefix = walk.hops.at(-1)?.prefix;
  } else {
    if (walk.hops.length === 0 || isRelationEntry(walk.entry) || walk.entry.isList) return null;
    const lastHop = walk.hops[walk.hops.length - 1];
    if (lastHop.entry.toFields?.[0] !== walk.column) return null;
    ownerModel = lastHop.from;
    rel = lastHop.entry;
    prefix = walk.hops.at(-2)?.prefix;
  }
  const fks = forwardFkColumns(map, ownerModel, rel);
  if (fks?.length !== 1) return null;
  if (!isRel && (fks[0].kind !== walk.entry.kind || fks[0].type !== walk.entry.type)) return null;
  const fkName = rel.fromFields?.[0];
  if (!fkName) return null;
  return prefix ? `${prefix}.${fkName}` : fkName;
};

/** Rewrite a field rule targeting a forward-FK relation (existence) or target key onto its local
 *  FK column; throws `relationNotValue` on non-existence ops over a relation. */
export const rewriteForwardFkRule = (
  rule: Rule,
  walk: MapWalkResult | undefined,
  map: LensFieldMap | undefined,
): Rule | null => {
  if (walk?.kind !== 'direct') return null;
  if (walk.entry.kind === 'object') {
    if (!isExistenceTest(rule)) throw relationNotValue(rule.field);
    const fk = forwardFkPath(walk, map);
    if (!fk) return null;
    const op = NULL_MATCHING_EXISTENCE_OPERATORS.includes(rule.operator)
      ? Operator.notExists
      : Operator.exists;
    return { field: fk, operator: op };
  }
  const fk = forwardFkPath(walk, map);
  return fk ? { ...rule, field: fk } : null;
};

/** The model a path of relations leads to; null when a segment isn't a declared relation. */
export const relationTarget = (field: string, map: LensFieldMap, model: string): string | null => {
  const walk = walkFieldPath(field, map, model);
  return walk.kind === 'direct' && walk.entry.kind === 'object' ? walk.entry.type : null;
};

/** Whether a field path crosses a bridge. */
export const hitsBridge = (field: string, map: LensFieldMap, model: string): boolean =>
  walkFieldPath(field, map, model).kind === 'bridge';

/**
 * Whether a bridge appears anywhere in a condition, a relation node's `condition` / `filter`
 * read at its target model. Bridge predicates compile to an over-fetch sentinel (`TRUE` / `{}`),
 * which is safe under AND / OR but not under the `NOT(if) OR then` of an implication — so an
 * implication that touches one over-fetches whole.
 */
export const conditionTouchesBridge = (
  condition: Condition,
  map: LensFieldMap | undefined,
  model: string | undefined,
): boolean =>
  !!map &&
  !!model &&
  someCondition<string>(
    condition,
    (node, at) =>
      typeof node.field === 'string' && node.field !== '' && hitsBridge(node.field, map, at),
    (node, at) =>
      (typeof node.field === 'string' ? relationTarget(node.field, map, at) : at) ?? false,
    model,
  );
