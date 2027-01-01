import { fieldOf, jsonTagOf, modelOf, own, separatedKey } from '@inixiative/field-map';
import { relationNotValue } from '../errors';
import { isExistenceTest, isNullMatchingExistenceTest } from '../field';
import { Operator } from '../operator';
import { formatPathSegments, pathSegments } from '../scope';
import { someCondition } from '../traverse';
import type { Condition, Rule } from '../types';
import { parseEndpointKey } from './endpointKey.ts';
import { isJsonEntry, isRelationEntry } from './entry';
import type { FieldMapEntry, LensFieldMap } from './types';

/** A model a walk stands on, and the relation path that reached it. */
export type MapVisit = { mapName: string; modelName: string; relPath: readonly string[] };

/** One segment of a walk: the entry it names at `at` (undefined when undeclared), and the visit a
 *  relation entry leads to. */
export type MapStep = {
  index: number;
  field: string;
  at: MapVisit;
  entry: FieldMapEntry | undefined;
  next: MapVisit | null;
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

/** The visit a field of another leads to; null for a column. */
export const visitBelow = (
  { mapName, relPath }: Pick<MapVisit, 'mapName' | 'relPath'>,
  field: string,
  entry: FieldMapEntry,
): MapVisit | null => {
  const target = relationTargetOf(entry, mapName);
  return target && { ...target, relPath: [...relPath, field] };
};

/**
 * The one walk of a dotted path through field maps: each segment read at the model the previous
 * relation reached. It ends after an undeclared segment or a column; callers stop earlier where
 * their semantics do (a bridge, a hidden field, a Json boundary). A visit's `relPath` is walked by
 * its segments: joined, a name with a dot in it would read as two.
 */
export function* walkMaps(
  maps: Record<string, LensFieldMap>,
  from: MapVisit,
  path: string | readonly string[],
): Generator<MapStep> {
  const parts = typeof path === 'string' ? pathSegments(path) : path;
  let at: MapVisit = from;
  for (let index = 0; index < parts.length; index++) {
    const field = parts[index];
    const entry = fieldOf(own(maps, at.mapName), at.modelName, field);
    const next = entry ? visitBelow(at, field, entry) : null;
    yield { index, field, at, entry, next };
    if (!next) return;
    at = next;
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
      jsonPath: string[];
    }
  | { kind: 'bridge'; hops: MapHop[] }
  | { kind: 'past-scalar'; hops: MapHop[]; column: string }
  | { kind: 'fallback'; hops: MapHop[] };

/** A walk that ends on a declared field, or inside a Json one. */
export type DeclaredWalk = Extract<MapWalkResult, { kind: 'direct' | 'json-path' }>;

/** The column a walk ends on, then the keys it reads inside it. */
export const columnSegments = (walk: DeclaredWalk): string[] =>
  walk.kind === 'json-path' ? [walk.column, ...walk.jsonPath] : [walk.column];

export const walkFieldPath = (
  field: string,
  map: LensFieldMap,
  rootModel: string,
): MapWalkResult => {
  const parts = pathSegments(field);
  const hops: MapHop[] = [];
  const from = { mapName: '', modelName: rootModel, relPath: [] };
  for (const { index: i, field: column, at, entry } of walkMaps({ '': map }, from, field)) {
    const model = at.modelName;
    if (!entry) return { kind: 'fallback', hops };
    if (entry.kind === 'bridge') return { kind: 'bridge', hops };
    const last = i === parts.length - 1;
    if (entry.kind === 'object') {
      if (!modelOf(map, entry.type)) return { kind: 'fallback', hops };
      if (last) return { kind: 'direct', hops, entry, model, column };
      const prefix = formatPathSegments(parts.slice(0, i + 1));
      hops.push({ field: column, prefix, entry, from: model });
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
  const columns: FieldMapEntry[] = [];
  for (const fkName of entry.fromFields) {
    const fk = fieldOf(map, fromModel, fkName);
    if (!fk || isRelationEntry(fk) || fk.isList || isJsonEntry(fk)) return null;
    columns.push(fk);
  }
  return columns;
};

const nextForwardFkPath = (
  walk: MapWalkResult | undefined,
  map: LensFieldMap,
  allowRelation: boolean,
): string | null => {
  if (walk?.kind !== 'direct' || toManyHop(walk.hops)) return null;
  const isRelation = walk.entry.kind === 'object';
  let fromModel: string;
  let relation: FieldMapEntry;
  let prefix: string | undefined;
  if (isRelation) {
    if (!allowRelation) return null;
    fromModel = walk.model;
    relation = walk.entry;
    prefix = walk.hops.at(-1)?.prefix;
  } else {
    if (walk.hops.length === 0 || isRelationEntry(walk.entry) || walk.entry.isList) return null;
    const lastHop = walk.hops[walk.hops.length - 1];
    if (lastHop.entry.toFields?.[0] !== walk.column) return null;
    fromModel = lastHop.from;
    relation = lastHop.entry;
    prefix = walk.hops.at(-2)?.prefix;
  }
  const fks = forwardFkColumns(map, fromModel, relation);
  if (fks?.length !== 1) return null;
  if (!isRelation && (fks[0].kind !== walk.entry.kind || fks[0].type !== walk.entry.type)) {
    return null;
  }
  const fkName = relation.fromFields?.[0];
  if (!fkName) return null;
  return formatPathSegments([...(prefix ? pathSegments(prefix) : []), fkName]);
};

/**
 * Under enforced DB FK referential integrity, unwrap a `direct` walk across any chain of
 * single-column forward FKs to the terminal owning FK column so SQL and Prisma query the FK
 * directly without joining the related table:
 * - target-key walk: `org.id` → `orgId`, `a.org.id` → `a.orgId`
 * - relation walk (when `allowRelation` is true, for existence tests): `org` → `orgId`
 */
export const forwardFkWalk = (
  walk: MapWalkResult | undefined,
  map: LensFieldMap | undefined,
  options: {
    allowRelation?: boolean;
    walkField?: (field: string) => MapWalkResult | undefined;
  } = {},
): { path: string; walk: MapWalkResult } | null => {
  if (!map || walk?.kind !== 'direct') return null;
  const rootModel = walk.hops[0]?.from ?? walk.model;
  const walkField = options.walkField ?? ((field: string) => walkFieldPath(field, map, rootModel));
  let current: MapWalkResult | undefined = walk;
  let path: string | null = null;
  let allowRelation = options.allowRelation === true;
  for (;;) {
    const nextPath = nextForwardFkPath(current, map, allowRelation);
    if (!nextPath) break;
    const nextWalk = walkField(nextPath);
    if (!nextWalk) break;
    path = nextPath;
    current = nextWalk;
    allowRelation = false;
  }
  return path && current ? { path, walk: current } : null;
};

/** Walk `field` and unwrap across any chain of single-column forward FKs. */
export const walkFieldUnwrappingForwardFk = (
  field: string,
  map: LensFieldMap | undefined,
  model: string | undefined,
  walkField?: (field: string) => MapWalkResult | undefined,
): { path: string; walk: MapWalkResult | undefined } => {
  const walkPath = walkField ?? ((path: string) => walkWith(path, map, model));
  const walk = walkPath(field);
  const fk = forwardFkWalk(walk, map, { walkField: walkPath });
  return fk ?? { path: field, walk };
};

/** Rewrite a field rule targeting a forward-FK relation (existence) or target key onto its
 *  terminal local FK column; throws `relationNotValue` on non-existence ops over a relation. */
export const rewriteForwardFkRule = (
  rule: Rule,
  walk: MapWalkResult | undefined,
  map: LensFieldMap | undefined,
  walkField?: (field: string) => MapWalkResult | undefined,
): Rule | null => {
  if (walk?.kind !== 'direct') return null;
  if (walk.entry.kind === 'object') {
    if (!isExistenceTest(rule)) throw relationNotValue(rule.field);
    const fk = forwardFkWalk(walk, map, { allowRelation: true, walkField });
    if (!fk) return null;
    const op = isNullMatchingExistenceTest(rule) ? Operator.notExists : Operator.exists;
    return { field: fk.path, operator: op };
  }
  const fk = forwardFkWalk(walk, map, { walkField });
  return fk ? { ...rule, field: fk.path } : null;
};

/** The model a path of relations leads to; null when a segment isn't a declared relation. */
export const relationTarget = (field: string, map: LensFieldMap, model: string): string | null => {
  const walk = walkFieldPath(field, map, model);
  return walk.kind === 'direct' && walk.entry.kind === 'object' ? walk.entry.type : null;
};

/** What a joined endpoint's `on` holds: one key, or a list of them. It is a path as a rule's field
 *  is, through to-one relations and into a Json column. Undefined where it names no value. Only the
 *  map says that a value is a list, so a path inside a Json column holds one key. */
export const joinHolds = (
  map: LensFieldMap,
  model: string,
  on: string,
): 'key' | 'list' | undefined => {
  const walk = walkFieldPath(on, map, model);
  if ((walk.kind !== 'direct' && walk.kind !== 'json-path') || toManyHop(walk.hops)) return;
  if (isRelationEntry(walk.entry)) return;
  if (walk.kind === 'json-path') return 'key';
  const { entry } = walk;
  return entry.isList || (entry.kind === 'scalar' && jsonTagOf(entry)?.isList) ? 'list' : 'key';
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
