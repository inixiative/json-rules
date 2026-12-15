import { modelOf, own, ownEntry } from '@inixiative/field-map';
import { type ClampCheckOptions, check, withoutOuterScopes } from '../check';
import { isRelationEntry } from '../fieldMap/entry.ts';
import type { FieldMapEntry, LensFieldMap } from '../fieldMap/types';
import { fieldEntry, type MapVisit, relationTargetOf } from '../fieldMap/walk.ts';
import { readOwnPath } from '../scope';
import { toPrisma } from '../toPrisma/index.ts';
import { inverseRelation } from '../toPrisma/relationUtils';
import type { PrismaWhere, ToPrismaOptions, WhereStep } from '../toPrisma/types.ts';
import { nestUnderPath } from '../toPrisma/utils';
import { allOf } from '../traverse';
import type { OrderBy, Row, SortDir } from '../types';
import { orderRecords } from '../window';
import { decimalValue } from './decimalValue.ts';
import {
  isFieldVisible,
  type Policy,
  resolvePolicy,
  resolveVisit,
  type VisitEffect,
} from './policy.ts';
import { compileOrRefuse, prismaRefusal } from './prismaRefusal.ts';
import { readPaths } from './readPaths.ts';
import { localReads, type SourcePlan, sourcePlansWith } from './sourceOptions.ts';
import type { Lens, LensNarrowing } from './types.ts';

/** A Prisma `select` tree: a column, or a relation with its own `select` and, to-many, `where` and
 *  `orderBy`. */
export type LensSelect = { [field: string]: true | LensRelationSelect };
/** What `toLensSelect` hands a `findMany`: the select, and the root rows' order when the lens
 *  gives one. */
export type LensQuery = { select: LensSelect; orderBy?: LensOrderBy };
export type LensRelationSelect = {
  select?: LensSelect;
  where?: PrismaWhere;
  orderBy?: LensOrderBy;
};
/** Prisma's `orderBy` for a node's rows: each key a column, nested under the to-one relations its
 *  path crosses; a nullable column sorts its NULLs last, as check() orders a window. */
export type LensOrderBy = Record<string, LensOrderKey>[];
export type LensOrderKey =
  | SortDir
  | { sort: SortDir; nulls: 'last' }
  | { [relation: string]: LensOrderKey };

// The column an order key ends on, through the to-one relations its path crosses.
const orderKeyEntry = (policy: Policy, at: MapVisit, field: string): FieldMapEntry | undefined =>
  fieldEntry(field, own(policy.lens.maps, at.mapName), at.modelName);

// A visit's rows in its order, as the database returns them under `toLensSelect`: a Decimal key
// orders as its number.
const inVisitOrder = <T>(policy: Policy, at: MapVisit, rows: readonly T[]): readonly T[] => {
  const order = resolveVisit(policy, at.mapName, at.modelName, at.relPath).orderBy;
  if (!order) return rows;
  return orderRecords(rows, order, (row, key) =>
    decimalValue(orderKeyEntry(policy, at, key), readOwnPath(row, key)),
  );
};

// A select tree with an order's own paths: the fetch carries them, shown or not, for projectRows
// to order by and cut. Only where the order applies — the root and a to-many relation's visit.
const withOrderPaths = (tree: PathTree, orderBy: OrderBy | null | undefined): PathTree =>
  orderBy
    ? withPaths(
        tree,
        orderBy.map((key) => key.field),
      )
    : tree;

// A visit's `orderBy` as Prisma reads it: each key nested under the relations its path crosses.
const prismaOrderBy = (policy: Policy, at: MapVisit, orderBy: OrderBy): LensOrderBy =>
  orderBy.map(({ field, dir }) => {
    const leaf: LensOrderKey = orderKeyEntry(policy, at, field)?.isRequired
      ? dir
      : { sort: dir, nulls: 'last' };
    return nestUnderPath(field, leaf) as Record<string, LensOrderKey>;
  });

/** What a clamp's compile reads: the clock, never a schema (the lens is it). */
export type LensSelectOptions = Omit<ToPrismaOptions, 'map' | 'mapName' | 'model' | 'lens'>;

/** `keepClampColumns`: keep the columns the lens's `where`s read, though it hides them. The rest is
 *  what each `where` is checked with. */
export type ProjectRowsOptions = ClampCheckOptions & { keepClampColumns?: boolean };

// The paths a visit must keep, as a tree of segments.
type PathTree = { [segment: string]: PathTree };

const addPaths = (tree: PathTree, paths: readonly string[]): PathTree => {
  for (const path of paths) {
    let at = tree;
    for (const segment of path.split('.')) at = ownEntry(at, segment, () => ({}));
  }
  return tree;
};

// A copy of a tree with more paths in it.
const withPaths = (tree: PathTree, paths: readonly string[]): PathTree =>
  addPaths(mergeTrees({}, tree), paths);

const mergeTrees = (into: PathTree, from: PathTree): PathTree => {
  for (const [segment, below] of Object.entries(from))
    mergeTrees(
      ownEntry(into, segment, () => ({})),
      below,
    );
  return into;
};

// The columns a visit's clamps read, relative to its model.
const clampPaths = (effect: VisitEffect): string[] => effect.whereClauses.flatMap(readPaths);

// What each visit's sources read, by relation path: the value, its label and axes, and their
// condition at the visit — below it only: the fetched tree is the path above. A bridged source's
// reads are its local ones — a read across the bridge is that bridge's local `on` key — for the
// re-check over the rows with the far side loaded. The fetch and a re-check keep them as they keep
// clamp columns — hidden or not, never for a viewer — so materializeSources over fetched rows
// offers what the database does.
type SourceReads = ReadonlyMap<string, readonly string[]>;
const sourceReads = (policy: Policy, plans: readonly SourcePlan[]): SourceReads => {
  const out = new Map<string, string[]>();
  for (const plan of plans) {
    // A model source's rows aren't the fetched ones.
    if (plan.from) continue;
    const key = plan.path.split('.').slice(1).join('.');
    const reads = [
      plan.field,
      ...(plan.label === undefined ? [] : [plan.label]),
      ...(plan.groupBy ?? []),
      ...readPaths(plan.rowWhere),
    ];
    out.set(key, [
      ...(out.get(key) ?? []),
      ...(plan.bridged === undefined
        ? reads
        : localReads(policy.lens, plan.visit.mapName, plan.visit.model, reads)),
    ]);
  }
  return out;
};
const readsAt = (reads: SourceReads, at: MapVisit): readonly string[] =>
  reads.get(at.relPath.join('.')) ?? [];

// The columns a visit's clamps read, with any already asked for below it.
const clampTree = (policy: Policy, at: MapVisit, below: PathTree | undefined): PathTree =>
  withPaths(below ?? {}, clampPaths(resolveVisit(policy, at.mapName, at.modelName, at.relPath)));

// A visit the lens shows (`declared`: its visible columns, the relations turned on), or one only a
// clamp reads (`paths`: the columns the clamp reads).
type Mode = 'declared' | 'paths';

const rootVisit = (policy: Policy): MapVisit => ({
  mapName: policy.lens.mapName,
  modelName: policy.lens.model,
  relPath: [],
});

const childVisit = (
  at: MapVisit,
  field: string,
  target: { mapName: string; modelName: string },
) => ({
  ...target,
  relPath: [...at.relPath, field],
});

const clampWhere = (
  policy: Policy,
  at: MapVisit,
  effect: VisitEffect,
  options: LensSelectOptions,
): PrismaWhere | undefined => {
  if (!effect.whereClauses.length) return undefined;
  const clamp = allOf(effect.whereClauses);
  const refusal = prismaRefusal(
    policy,
    effect.whereClauses,
    at,
    `toLensSelect: the clamp on '${at.relPath.join('.')}'`,
    false,
  );
  if (refusal) throw refusal;
  if (policy.inspect) return undefined;
  const plan = compileOrRefuse(`toLensSelect: the clamp on '${at.relPath.join('.')}'`, () =>
    toPrisma(clamp, { ...options, map: policy.lens, mapName: at.mapName, model: at.modelName }),
  );
  const { where } = plan.steps[0] as WhereStep;
  return Object.keys(where).length ? where : undefined;
};

// The one column a relation that shows none is fetched by, for its presence: its key — the join
// key on the related row, else that row's `id` — even a hidden one, as a clamp's columns are; never
// another column. The fetch carries it for the re-check; a viewer's projection drops it. A model
// with no key is not fetched, and presence on it can't be re-checked from fetched rows.
const keyColumn = (
  map: LensFieldMap | undefined,
  model: string,
  field: string,
  entry: FieldMapEntry,
): string | undefined => {
  const target = modelOf(map, entry.type)?.fields ?? {};
  const column = (name: string | undefined): string | undefined => {
    const found = name === undefined ? undefined : own(target, name);
    return found && !isRelationEntry(found) ? name : undefined;
  };
  const inverse = map ? inverseRelation(map, model, field, entry) : null;
  return column(entry.toFields?.[0]) ?? column(inverse?.entry.fromFields?.[0]) ?? column('id');
};

const selectAt = (
  policy: Policy,
  at: MapVisit,
  mode: Mode,
  extra: PathTree,
  options: LensSelectOptions,
  reads: SourceReads,
): LensSelect => {
  const fields = modelOf(own(policy.lens.maps, at.mapName), at.modelName)?.fields ?? {};
  const effect = resolveVisit(policy, at.mapName, at.modelName, at.relPath);
  const paths =
    mode === 'paths' ? extra : withPaths(extra, [...clampPaths(effect), ...readsAt(reads, at)]);
  const select: LensSelect = {};
  for (const [field, entry] of Object.entries(fields)) {
    const visible = mode !== 'paths' && isFieldVisible(effect, field);
    const below = own(paths, field);
    // A bridge is another source: nothing a Prisma select can open.
    if ((!visible && below === undefined) || entry.kind === 'bridge') continue;
    if (entry.kind !== 'object') {
      select[field] = true;
      continue;
    }
    // A relation turned on opens as a shown visit; any other only for the columns a clamp reads.
    const childMode: Mode = visible ? 'declared' : 'paths';
    // A relation that is off, and that no clamp reads, is not fetched.
    if (childMode === 'paths' && below === undefined) continue;
    const child = childVisit(at, field, { mapName: at.mapName, modelName: entry.type });
    const shownList =
      entry.isList && childMode !== 'paths'
        ? resolveVisit(policy, child.mapName, child.modelName, child.relPath)
        : null;
    const orderBy = shownList?.orderBy;
    const childSelect = selectAt(
      policy,
      child,
      childMode,
      withOrderPaths(below ?? {}, orderBy),
      options,
      reads,
    );
    // A clamp reads a list whole, as the database does: one it reads is fetched unnarrowed.
    const where =
      shownList && below === undefined ? clampWhere(policy, child, shownList, options) : undefined;
    // Prisma can't select nothing: a relation that shows no column is fetched by its key alone.
    // A relation that shows no column is fetched by its key alone, or — with no key — not at all.
    const key = Object.keys(childSelect).length
      ? undefined
      : keyColumn(own(policy.lens.maps, at.mapName), at.modelName, field, entry);
    const shown = key === undefined ? childSelect : { [key]: true as const };
    if (!Object.keys(shown).length) continue;
    select[field] = {
      select: shown,
      ...(where && { where }),
      ...(orderBy && { orderBy: prismaOrderBy(policy, child, orderBy) }),
    };
  }
  return select;
};

/**
 * Prisma `findMany` args for the rows a lens shows, at its base model: each shown visit's visible
 * columns and the relations turned on there (one that is off is not fetched), and the
 * columns every `where` on the way reads, through any relation. A to-many relation carries its visit's clamps compiled as its `where`, so
 * related rows come pre-narrowed, unless a clamp reads that list (it reads it whole); a to-one relation can't (Prisma
 * takes no `where` there), so `projectRows` drops one its clamp hides. The root's own clamps are the
 * query's `where`: `toPrisma(rule, { lens })`. Bridges are not selected. A to-many relation's clamp
 * that needs a counting step, or has a window toPrisma can't compile, is refused before anything
 * compiles.
 */
export const toLensSelect = (
  lensOrNarrowing: Lens | LensNarrowing,
  options: LensSelectOptions = {},
): LensQuery => toLensSelectWith(resolvePolicy(lensOrNarrowing), options);

export const toLensSelectWith = (
  policy: Policy,
  options: LensSelectOptions = {},
  plans: readonly SourcePlan[] = sourcePlansWith(policy),
): LensQuery => {
  const root = rootVisit(policy);
  const order = resolveVisit(policy, root.mapName, root.modelName, root.relPath).orderBy;
  const select = selectAt(
    policy,
    root,
    'declared',
    withOrderPaths({}, order),
    options,
    sourceReads(policy, plans),
  );
  // Prisma can't select nothing: a root that shows no column is fetched by its `id`, hidden or not
  // (a viewer's projection drops it). A root model with no `id` stays as it is.
  if (!Object.values(select).some((selected) => selected === true)) {
    const id = own(
      modelOf(own(policy.lens.maps, policy.lens.mapName), policy.lens.model)?.fields,
      'id',
    );
    if (id && !isRelationEntry(id)) select.id = true;
  }
  return { select, ...(order && { orderBy: prismaOrderBy(policy, root, order) }) };
};

// A relation's value, each related row through `cut`: a list keeps the rows it returns, a single
// row is what it returns (null when hidden).
const mapRelation = (value: unknown, cut: (row: Row) => Row | null): unknown => {
  if (value === null || value === undefined) return value;
  if (Array.isArray(value))
    return value.flatMap((row) => {
      const kept = typeof row === 'object' && row !== null ? cut(row as Row) : null;
      return kept === null ? [] : [kept];
    });
  return typeof value === 'object' ? cut(value as Row) : null;
};

// The paths in `tree`, copied from a row as they are — a clamp's columns, under no visit of their own.
const pickPaths = (policy: Policy, at: MapVisit, row: Row, tree: PathTree): Row => {
  const out: Row = {};
  const model = modelOf(own(policy.lens.maps, at.mapName), at.modelName);
  for (const [field, below] of Object.entries(tree)) {
    if (!Object.hasOwn(row, field)) continue;
    const entry = own(model?.fields, field);
    const target = entry ? relationTargetOf(entry, at.mapName) : null;
    out[field] = target
      ? mapRelation(row[field], (r) => pickPaths(policy, childVisit(at, field, target), r, below))
      : decimalValue(entry, row[field]);
  }
  return out;
};

const cutRow = (
  policy: Policy,
  at: MapVisit,
  row: Row,
  extra: PathTree,
  keepClamps: boolean,
  options: ClampCheckOptions,
  reads: SourceReads,
): Row | null => {
  const effect = resolveVisit(policy, at.mapName, at.modelName, at.relPath);
  if (!effect.whereClauses.every((where) => check(where, row, options) === true)) return null;
  const fields = modelOf(own(policy.lens.maps, at.mapName), at.modelName)?.fields ?? {};
  const keep = keepClamps ? withPaths(extra, [...clampPaths(effect), ...readsAt(reads, at)]) : {};
  const out: Row = {};
  for (const [field, entry] of Object.entries(fields)) {
    if (!Object.hasOwn(row, field)) continue;
    const below = own(keep, field);
    const target = relationTargetOf(entry, at.mapName);
    if (!target) {
      if (isFieldVisible(effect, field) || below !== undefined)
        out[field] = decimalValue(entry, row[field]);
      continue;
    }
    const child = childVisit(at, field, target);
    if (isFieldVisible(effect, field)) {
      // A row its clamp hides is still there for a re-check when the database would read it — a
      // to-one row, or a list row a clamp reads — as its clamp columns alone, so the narrowed
      // rule's clamp fails on it while an unnarrowed clamp still counts it.
      const readWhole = !Array.isArray(row[field]) || below !== undefined;
      // A to-many relation's rows come back in its order, as toLensSelect fetches them.
      const related = row[field];
      out[field] = mapRelation(
        Array.isArray(related) ? inVisitOrder(policy, child, related) : related,
        (r) =>
          cutRow(policy, child, r, below ?? {}, keepClamps, options, reads) ??
          (keepClamps && readWhole
            ? pickPaths(policy, child, r, clampTree(policy, child, below))
            : null),
      );
    } else if (below !== undefined) {
      out[field] = mapRelation(row[field], (r) => pickPaths(policy, child, r, below));
    }
  }
  return out;
};

/**
 * Rows cut to what a lens shows, recursively from its base model: hidden columns, and relations
 * hidden or off, removed, and every row a visit's `where` hides gone — a root or list row dropped, a to-one row
 * null. A `Decimal` column's value (a Decimal.js-like object or a numeric string) comes back a number.
 * `keepClampColumns` also keeps the columns those `where`s read (hidden or not), and a hidden to-one row, or a hidden row of a list a clamp
 * reads, as those columns alone, so a later `check(narrowRule(rule, lens), row)` re-tests the
 * clamps as the database does for any rule the lens admits. Its output carries hidden values: it's for that re-check, never for
 * a viewer. The rest of `options` is what each
 * `where` is checked with (`now`, `bindings`). Plain JSON in and out; the input is not mutated.
 */
export const projectRows = (
  lensOrNarrowing: Lens | LensNarrowing,
  rows: readonly Row[],
  { keepClampColumns = false, ...options }: ProjectRowsOptions = {},
): Row[] => {
  const policy = resolvePolicy(lensOrNarrowing);
  const root = rootVisit(policy);
  // A viewer's rows carry nothing a source reads.
  const reads = keepClampColumns
    ? sourceReads(policy, sourcePlansWith(policy))
    : new Map<string, string[]>();
  const clampOptions = withoutOuterScopes(options);
  return inVisitOrder(policy, root, rows).flatMap((row) => {
    const kept = cutRow(policy, root, row, {}, keepClampColumns, clampOptions, reads);
    return kept === null ? [] : [kept];
  });
};
