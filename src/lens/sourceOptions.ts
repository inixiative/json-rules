import { fieldOf, own, separatedKey } from '@inixiative/field-map';
import { endpointKey, findBridgeBetween } from '../fieldMap/endpointKey';
import { isRelationEntry } from '../fieldMap/entry';
import { resolveFieldMap } from '../fieldMap/resolveFieldMap';
import type { FieldMapEntry, LensFieldMap, SourceOption } from '../fieldMap/types';
import {
  conditionTouchesBridge,
  hitsBridge,
  type MapVisit,
  toManyHop,
  walkFieldPath,
} from '../fieldMap/walk';
import { formatPathSegments, pathSegments, readOwnPath } from '../scope';
import { inverseRelation } from '../toPrisma/relationUtils';
import { allOf, conjuncts } from '../traverse';
import type { Condition, Row } from '../types';
import { collectHopWheres, narrowAt, prefixConditionFields } from './narrowRule.ts';
import {
  anchorVisit,
  clampConditions,
  LensRefusal,
  labelColumn,
  type PathlessIssue,
  type Policy,
  type RelationHop,
  relationHops,
  resolvedVisits,
  resolveVisit,
} from './policy';
import { assertPrismaCompilable } from './prismaCompileRefusal.ts';
import { projectPathsWith } from './projectPaths.ts';
import { readPaths } from './readPaths.ts';
import type { Lens } from './types.ts';

/** A materialization path — a groupBy axis or a dotted label — descends to-one relations only
 *  (local or across a bridge) and must land on a scalar/enum column; `kind` names it in the message.
 *  The one check: validateNarrowing reports it, and every posture's source plan refuses on it. */
export const toOnePathIssue = (
  path: string,
  maps: Record<string, LensFieldMap>,
  { mapName, modelName }: Omit<MapVisit, 'relPath'>,
  kind: 'groupBy' | 'label',
): PathlessIssue | null => {
  const refuse = (why: string) => ({ code: 'invalid_source', message: `${kind} ${why}` });
  const segments = pathSegments(path);
  if (!segments.length) return refuse(`'${path}' names no column`);
  const { hops } = relationHops(maps, { mapName, modelName, relPath: [] }, segments);
  const toMany = toManyHop(hops.slice(0, segments.length - 1));
  if (toMany) return refuse(`cannot traverse to-many relation '${toMany.relPath.at(-1)}'`);
  if (hops.length === segments.length)
    return refuse(`must end on a scalar column, '${segments.at(-1)}' is a relation`);
  const at = hops.at(-1) ?? { mapName, modelName };
  const seg = segments[hops.length];
  const entry = fieldOf(own(maps, at.mapName), at.modelName, seg);
  if (!entry) return refuse(`segment '${seg}' not on model '${at.modelName}'`);
  if (isRelationEntry(entry)) return refuse(`relation '${seg}' has no resolvable target`);
  return hops.length === segments.length - 1 ? null : refuse(`segment '${seg}' is not a relation`);
};

/** The clamps on every relation a source's axes and dotted label cross, as conditions on its rows.
 *  The compile joins every hop a path names, so each carries its clamps whether or not the lens
 *  turns it on, once however many paths cross it. A path with a `toOnePathIssue` is refused, as
 *  validateNarrowing reports it. */
const traversalGuards = (
  policy: Policy,
  from: MapVisit,
  axes: readonly string[],
  label: string | undefined,
): Condition[] => {
  const { maps } = policy.lens;
  const crossed = new Map<string, RelationHop>();
  const cross = (kind: 'groupBy' | 'label', path: string): void => {
    const issue = toOnePathIssue(path, maps, from, kind);
    if (issue) throw new LensRefusal(`${kind} '${path}': ${issue.message}`, issue.code);
    for (const hop of relationHops(maps, from, path).hops) crossed.set(hop.prefix, hop);
  };
  for (const axis of axes) cross('groupBy', axis);
  if (label !== undefined && labelColumn(label) === null) cross('label', label);
  return collectHopWheres(policy, [...crossed.values()]);
};

/** Walk a dotted to-one path through nested row objects; undefined when unreachable.
 * Serves both materialization paths a source declares: a groupBy axis and a dotted label. */
export const groupAtPath = (row: Row, path: string): string | undefined => {
  const value = readOwnPath(row, path);
  return value == null || typeof value === 'object' ? undefined : String(value);
};

/** Resolve every axis for a row — all-or-nothing: any unreachable axis leaves the
 * option ungrouped. A partial key would make partition pins unpredictable. */
export const groupsAtPaths = (row: Row, paths: readonly string[]): string[] | undefined => {
  const out: string[] = [];
  for (const path of paths) {
    const value = groupAtPath(row, path);
    if (value === undefined) return undefined;
    out.push(value);
  }
  return out;
};

/** Dedup key — options are unique per (groups, value), not per value. */
export const optionKey = (groups: readonly string[] | undefined, value: string): string =>
  JSON.stringify([groups ?? null, value]);

/** Merge one occurrence into the accumulator; the least non-null label wins, so every rail —
 *  whatever order its rows come in — labels a value alike. */
const accumulateOption = (
  byKey: Map<string, SourceOption>,
  value: string,
  label: string | undefined,
  groups: string[] | undefined,
): void => {
  const key = optionKey(groups, value);
  const existing = byKey.get(key);
  if (existing === undefined) {
    byKey.set(key, {
      value,
      ...(label !== undefined ? { label } : {}),
      ...(groups !== undefined ? { groups } : {}),
    });
  } else if (label !== undefined && (existing.label === undefined || label < existing.label)) {
    byKey.set(key, { ...existing, label });
  }
};

/** One fetched row's options: each non-null scalar value of `field` (one per element of a
 *  scalar list), carrying the row's label and groups. */
export const accumulateRow = (
  byKey: Map<string, SourceOption>,
  row: Row,
  field: string,
  label: unknown,
  groups: string[] | undefined,
): void => {
  const raw = own(row, field);
  const rowLabel = label == null ? undefined : String(label);
  for (const value of Array.isArray(raw) ? raw : [raw]) {
    if (value == null || typeof value === 'object') continue;
    accumulateOption(byKey, String(value), rowLabel, groups);
  }
};

// Fixed locale: host-locale sorting would make option order machine-dependent.
// Ungrouped options are their own leading tier — an empty-string DB label is a
// real group and must never interleave with "no group". Grouped options order by
// their axes lexicographically, then label/value.
export const sortOptions = (byKey: Map<string, SourceOption>): SourceOption[] =>
  [...byKey.values()].sort((a, b) => {
    const tier = (a.groups === undefined ? 0 : 1) - (b.groups === undefined ? 0 : 1);
    if (tier !== 0) return tier;
    const ga = a.groups ?? [];
    const gb = b.groups ?? [];
    for (let i = 0; i < Math.max(ga.length, gb.length); i++) {
      const cmp = (ga[i] ?? '').localeCompare(gb[i] ?? '', 'en', { numeric: true });
      if (cmp !== 0) return cmp;
    }
    // Two options with one label order by value, so no rail's row order shows through.
    return (
      (a.label ?? a.value).localeCompare(b.label ?? b.value, 'en', { numeric: true }) ||
      a.value.localeCompare(b.value, 'en', { numeric: true })
    );
  });

// The local column a read across a bridge needs: the near endpoint's `on` key, under the local
// relations the read crosses before the bridge ('org.crm:Account.tier' → 'org.crmId'). A supplied
// bridge needs none (null): its far row comes on the record.
const bridgeKey = (
  lens: Lens,
  map: LensFieldMap,
  mapName: string,
  model: string,
  read: string,
): string | null => {
  const { hops } = walkFieldPath(read, map, model);
  const parts = pathSegments(read);
  const near = hops.at(-1)?.entry.type ?? model;
  const farKey = parts[hops.length];
  const found = findBridgeBetween(lens.bridges, mapName, near, farKey);
  if (found)
    return 'on' in found.near
      ? formatPathSegments([...parts.slice(0, hops.length), found.near.on])
      : null;
  throw new LensRefusal(`'${read}' crosses no bridge the lens declares on ${near}`, 'not_in_lens');
};

/** Reads on a source's model as the database holding its side sees them: a read across a bridge
 *  becomes that bridge's local `on` key — what a re-check needs fetched to load the far side. */
export const localReads = (
  lens: Lens,
  mapName: string,
  model: string,
  reads: readonly string[],
): string[] => {
  const map = resolveFieldMap(lens, mapName, 'toPrisma') as LensFieldMap;
  return [
    ...new Set(
      reads.flatMap((read) => {
        const local = hitsBridge(read, map, model)
          ? bridgeKey(lens, map, mapName, model, read)
          : read;
        return local === null ? [] : [local];
      }),
    ),
  ];
};

/** One sourced field to materialize: where it sits, its label and axes, and its eligibility —
 *  its source where(s), the guards of every relation they or the label / axes cross, and, for a
 *  value-gated field, the values the lens allows. */
export type SourcePlan = {
  path: string;
  at: MapVisit;
  field: string;
  from?: 'mapDefaults';
  label?: string;
  groupBy?: string[];
  /** What a row of the source's model must meet to offer its value: the visit's own clamps and
   *  the eligibility, the path above carried down — what the option query compiles. */
  where: Condition;
  /** The same at the visit itself, for a row reached down the path: a fetched tree supplies the
   *  path and the clamps above, so this leaves them out — what materializeSources checks. */
  rowWhere: Condition;
  /** The first path the source reads across a bridge (its where — the clamps carried across one
   *  included —, label or an axis), if any: no database holds both sides. */
  bridged?: string;
  /** Present exactly when `bridged` is: the conjuncts of `where` that read across a bridge (`true`
   *  when only the label or an axis does). The option query folds them to an over-fetch; a
   *  candidate row holding the far side inline meets them or offers nothing. */
  recheck?: Condition;
};

/** What a source reads on a row at its visit: what a fetch keeps for it, and what a row must hold. */
export const planReads = ({ field, rowWhere, label, groupBy }: SourcePlan): string[] => [
  formatPathSegments([field]),
  ...readPaths(rowWhere),
  ...(label === undefined ? [] : [label]),
  ...(groupBy ?? []),
];

// The way back over a relation, as the far model names it: the inverse its map declares, or across a
// bridge the far model's bridge field.
const inverseHop = (
  { maps }: Lens,
  from: MapVisit,
  { entry, mapName, modelName, relPath }: RelationHop,
): { field: string; entry: FieldMapEntry } | null => {
  const relation = relPath[relPath.length - 1];
  if (entry.kind !== 'bridge')
    return inverseRelation(maps[from.mapName], from.modelName, relation, entry);
  const field = endpointKey({ fieldMap: from.mapName, model: from.modelName });
  const back = fieldOf(own(maps, mapName), modelName, field);
  return back ? { field, entry: back } : null;
};

/**
 * What one relation carries down to its rows: the clamps of the visit it starts from, and what that
 * visit carries itself (`above`), through the relation's inverse — a to-one inverse by prefixing
 * their fields, a to-many one through `any`. A path source's rows must be reached down the path, so
 * the inverse is carried where no clamp sits too. A relation whose map declares no inverse links
 * nothing where no clamp sits: the query offers the rows the clamps admit, reached or not. A clamp
 * no inverse can carry is refused, never an empty list; `source` names what it was carried to.
 */
const carriedOver = (
  policy: Policy,
  from: MapVisit,
  hop: RelationHop,
  above: Condition | null,
  pointerLayerIndex: number | undefined,
  source: string,
): Condition | null => {
  const declared = clampConditions(resolveVisit(policy, from), pointerLayerIndex);
  const clamps = above === null ? declared : [...declared, above];
  const isPointer = pointerLayerIndex !== undefined;
  if (!clamps.length && isPointer) return null;
  const inverse = inverseHop(policy.lens, from, hop);
  if (!inverse) {
    if (!clamps.length) return null;
    throw new LensRefusal(
      `${source}: '${hop.relPath.at(-1)}' on ${from.modelName} declares no inverse, so the clamps above can't be carried down to it`,
      'unsupported_clamp',
    );
  }
  const field = formatPathSegments([inverse.field]);
  if (inverse.entry.isList)
    return { field, arrayOperator: 'any', condition: allOf(clamps) } as Condition;
  const present: Condition = { field, operator: 'exists' };
  if (!clamps.length) return present;
  try {
    return allOf([present, prefixConditionFields(allOf(clamps), field)]);
  } catch (error) {
    if (!(error instanceof LensRefusal)) throw error;
    throw new LensRefusal(
      `${source}: the clamps above can't be carried down to it — ${error.message}`,
      error.code,
    );
  }
};

/** The clamps of every visit above a source's own, as conditions on the source's rows. A pointer's
 *  rows needn't be reached down the path, and it drops the clamps of the layer that points
 *  (`pointerLayerIndex`). What a level carries is the same for every source below it that points
 *  from the same layer, or from none: `carriedTo` keeps it. */
const ancestorClamps = (
  policy: Policy,
  relPath: readonly string[],
  pointerLayerIndex: number | undefined,
  carriedTo: Map<string, Condition | null>,
): Condition[] => {
  const source = `source at '${formatPathSegments(relPath)}'`;
  let from = anchorVisit(policy.lens);
  let carried: Condition | null = null;
  for (const hop of relationHops(policy.lens.maps, from, relPath).hops) {
    const level = separatedKey(String(pointerLayerIndex), ...hop.relPath);
    const kept = carriedTo.get(level);
    carried =
      kept === undefined
        ? carriedOver(policy, from, hop, carried, pointerLayerIndex, source)
        : kept;
    carriedTo.set(level, carried);
    from = hop;
  }
  return carried === null ? [] : [carried];
};

/** Every sourced field the lens projects, planned once for both materializers. Each source where
 *  is narrowed as a rule is under the whole lens — every relation it crosses carries its clamps,
 *  inside an array condition too — so an option never comes through a row the lens hides. A path
 *  source carries the clamps above it; one that offers its model's own source (`from:
 *  'mapDefaults'`) reads that model as the lens narrows it — nothing carried from the path above
 *  by the layer that points; every other layer still carries its own. */
export const sourcePlansWith = (policy: Policy): SourcePlan[] => {
  const projection = projectPathsWith(policy);
  const carriedTo = new Map<string, Condition | null>();
  return resolvedVisits(policy).flatMap(({ path, at, effect }) => {
    const visit = projection[path];
    return Object.keys(visit.sources).map((field) => {
      const label = own(visit.sourceLabels, field);
      const groupBy = own(visit.sourceGroupBys, field);
      const source = effect.sources.get(field);
      const wheres = (source?.wheres ?? []).map(({ where }) => narrowAt(where, policy, at));
      // Relations below the path keep every layer's narrowing, a pointer's included.
      const guards = traversalGuards(policy, at, groupBy ?? [], label);
      const values = own(visit.fields, field)?.values;
      const allowed: Condition[] = values
        ? [{ field: formatPathSegments([field]), operator: 'in', value: [...values] }]
        : [];
      // A pointer drops what the path above carries in the layer that points, and only there:
      // every layer before or after it still carries, and later layers' clamps still read through
      // the pointing layer, so no layer's narrowing is lost.
      const pointerLayerIndex = source?.pointerLayerIndex;
      const above = ancestorClamps(policy, at.relPath, pointerLayerIndex, carriedTo);
      const eligibility = [...above, ...wheres, ...guards, ...allowed];
      const where = allOf([...visit.whereClauses, ...eligibility]);
      const rowWhere = allOf([...visit.whereClauses, ...wheres, ...guards, ...allowed]);
      // Only a lens with bridges can read across one.
      const fieldMap = policy.lens.bridges?.length
        ? resolveFieldMap(policy.lens, at.mapName, 'toPrisma')
        : undefined;
      const bridged = fieldMap
        ? [...readPaths(where), ...(label === undefined ? [] : [label]), ...(groupBy ?? [])].find(
            (read) => hitsBridge(read, fieldMap, at.modelName),
          )
        : undefined;
      // What the database can't decide: the conjuncts that read across a bridge (each compiles to
      // an over-fetch), or `true` when only the label or an axis does.
      const recheck =
        bridged !== undefined && fieldMap
          ? allOf(conjuncts(where).filter((c) => conditionTouchesBridge(c, fieldMap, at.modelName)))
          : undefined;
      // The option query compiles it: a shape it has no form for is refused here, so validation
      // and every materializer refuse it alike.
      assertPrismaCompilable(
        policy.lens,
        [...visit.whereClauses, ...eligibility],
        at,
        `source '${field}' at '${path}'`,
        true,
      );
      return {
        path,
        at,
        field,
        ...(pointerLayerIndex !== undefined && { from: 'mapDefaults' as const }),
        ...(label !== undefined && { label }),
        ...(groupBy !== undefined && { groupBy }),
        where,
        rowWhere,
        ...(bridged !== undefined && { bridged }),
        ...(recheck !== undefined && { recheck }),
      };
    });
  });
};
