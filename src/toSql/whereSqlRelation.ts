import { own } from '@inixiative/field-map';
import { resolveCaseInsensitive } from '../engineGlobals';
import {
  conditionRequired,
  pastScalarError,
  relationNotValue,
  toManyHopError,
  UsageError,
} from '../errors';
import { isExistenceTest } from '../field';
import { fieldShape } from '../fieldMap/shape';
import type { FieldMapEntry } from '../fieldMap/types';
import { type MapWalkResult, toManyHop, walkFieldPath } from '../fieldMap/walk';
import { holdsWhenAbsent } from '../lens/narrowRule';
import { negate, settleLiteral } from '../negate';
import { ArrayOperator } from '../operator';
import {
  ARRAY_CONDITION_OPERATORS,
  HOLDS_ON_NO_ROWS_OPERATORS,
  WHERE_SQL_ARRAY_OPERATORS,
  WHERE_SQL_OPERATORS,
} from '../operatorCatalog';
import { canonicalPath, formatPathSegments, parseScopeRef, pathSegments } from '../scope';
import { relationKeys } from '../toPrisma/relationUtils';
import { allOf, conditionShape, conjuncts } from '../traverse';
import type { ArrayRule, Condition, Rule } from '../types';
import { hasWindow } from '../window';
import { foldSqlArms } from './logical';
import type { RelationTable, WhereSqlContext } from './whereSql';

export const refuse = (what: string): Error =>
  new Error(
    `toWhereSql: ${what} has no SQL form here — it writes ${WHERE_SQL_OPERATORS.join(', ')}, all and any, and ${WHERE_SQL_ARRAY_OPERATORS.join(', ')} over a to-many relation.`,
  );

/** The caller's SQL for a path in a column map, refused when missing. */
export const readColumn = (
  source: Record<string, string>,
  name: string,
  field: string,
  hint?: string,
): string => {
  const path = canonicalPath(field);
  const sql = own(source, path);
  if (typeof sql !== 'string' || sql === '')
    throw new UsageError(`toWhereSql: no column for '${path}' in \`${name}\`${hint ?? ''}`);
  return sql;
};

/** The caller's `RelationTable` for `key`, or null when the relation is read on the caller's join. */
const readTable = (tables: Record<string, RelationTable>, key: string): RelationTable | null => {
  if (!Object.hasOwn(tables, key)) return null;
  const entry = tables[key];
  if (
    typeof entry !== 'object' ||
    entry === null ||
    typeof entry.from !== 'string' ||
    entry.from === '' ||
    typeof entry.columns !== 'object' ||
    entry.columns === null
  )
    throw new UsageError(
      `toWhereSql: \`tables['${key}']\` must be { from, columns } with a non-empty \`from\` table`,
    );
  return entry;
};

/** The key in `tables` a relation is named by, read from where a condition stands. */
export const tableKey = (
  { tablePrefix }: Pick<WhereSqlContext, 'tablePrefix'>,
  relationPath: string,
): string => canonicalPath(`${tablePrefix}${relationPath}`);

const tuple = (columns: string[]): string =>
  columns.length === 1 ? columns[0] : `(${columns.join(', ')})`;

const conjoin = (clauses: string[]): string =>
  clauses.length === 1 ? clauses[0] : clauses.map((c) => `(${c})`).join(' AND ');

/** Throws when a hop without a `tables` entry is read inside a subquery or a joined `any`. */
const refuseUntabledHop = (
  relationPath: string,
  joinedSubject: string,
  ctx: WhereSqlContext,
): never => {
  if (ctx.subqueryPath !== null)
    throw new Error(
      `toWhereSql: '${relationPath}' inside the subquery over '${ctx.subqueryPath}' has no join — name '${tableKey(ctx, relationPath)}' in \`tables\` for a subquery`,
    );
  throw new Error(
    `toWhereSql: ${joinedSubject} inside an any over the joined '${ctx.joinedRelation}' — a joined row's own relations have no join here; name '${tableKey(ctx, relationPath)}' in \`tables\` for a subquery`,
  );
};

type SubqueryRows = {
  rows: WhereSqlContext;
  clamps: string[];
  some: (where: string[]) => string;
  no: (where: string[]) => string;
};

/**
 * Uncorrelated key-membership subquery helper shared by to-one and to-many relations:
 * `some(where)` = `<here> IN (SELECT <there> FROM <from> WHERE …)`
 * `no(where)` = `(<some(where)>) IS NOT TRUE`
 *
 * Returns null when `tables` does not name `relationPath` (the caller reads it on a join).
 * `herePrefix` is non-empty when earlier hops before `relationPath` are joined (`'a.'` for `'a.b'`).
 */
const subqueryRows = (
  relationPath: string,
  fromModel: string,
  entry: FieldMapEntry,
  herePrefix: string,
  ctx: WhereSqlContext,
): SubqueryRows | null => {
  const key = tableKey(ctx, relationPath);
  const table = readTable(ctx.tables, key);
  if (!table) return null;
  const keys = relationKeys(ctx.map, fromModel, entry);
  if (!keys) throw refuse(`'${relationPath}', whose relation keys the map does not declare`);
  const tableColumns = `tables['${key}'].columns`;
  const here = tuple(
    keys.map(({ here: col }) => ctx.column(`${herePrefix}${formatPathSegments([col])}`)),
  );
  const there = keys
    .map(({ there: col }) => readColumn(table.columns, tableColumns, formatPathSegments([col])))
    .join(', ');
  const rows: WhereSqlContext = {
    ...ctx,
    model: entry.type,
    column: (field, hint) => readColumn(table.columns, tableColumns, field, hint),
    tablePrefix: `${key}.`,
    clamps: (path) => ctx.clamps(`${relationPath}.${path}`),
    joinedRelation: null,
    subqueryPath: ctx.subqueryPath === null ? relationPath : `${ctx.subqueryPath}.${relationPath}`,
  };
  const clamps = ctx
    .clamps(relationPath)
    .map(({ where, clamps: innerClamps }) => ctx.build(where, { ...rows, clamps: innerClamps }));
  const some = (where: string[]): string =>
    `${here} IN (SELECT ${there} FROM ${table.from}${where.length ? ` WHERE ${conjoin(where)}` : ''})`;
  return {
    rows,
    clamps,
    some,
    no: (where: string[]): string => `(${some(where)}) IS NOT TRUE`,
  };
};

/**
 * Negates an inner condition inside a subquery (`all(c)` or an unclamped absent-holding to-one).
 * Unwraps trivial single-arm/empty `all`/`any` wrappers so a single scalar leaf always emits its
 * null-safe complement (`negate(leaf, settleLiteral)`) instead of `(leaf) IS NOT TRUE`: both agree
 * on Postgres and MySQL 8.4, and Omni's subquery rewriter leaves complements intact while rewriting
 * `(bare leaf) IS NOT TRUE` to `NOT leaf` (dropping NULLs).
 */
const buildNegatedInner = (condition: Condition, ctx: WhereSqlContext): string => {
  if (typeof condition === 'boolean') return condition ? 'FALSE' : 'TRUE';
  const shape = conditionShape(condition);
  if (shape === 'all' || shape === 'any') {
    const arms = (condition as Record<string, unknown>)[shape];
    if (Array.isArray(arms)) {
      if (arms.length === 0) return shape === 'all' ? 'FALSE' : 'TRUE';
      if (arms.length === 1) return buildNegatedInner(arms[0] as Condition, ctx);
    }
  }
  if (shape === 'field') {
    const rule = condition as Rule;
    // Compile first so every refusal and missing-column error reports the original rule as written.
    const compiled = ctx.build(rule, ctx);
    const walk = walkFieldPath(rule.field, ctx.map, ctx.model);
    if (walk.hops.length === 0 && walk.kind === 'direct' && fieldShape(walk) !== 'relation')
      return ctx.build(negate(rule, settleLiteral), ctx);
    return `(${compiled}) IS NOT TRUE`;
  }
  return `(${ctx.build(condition, ctx)}) IS NOT TRUE`;
};

/**
 * An array rule on a to-many relation of the model.
 * - Named in `tables`: uncorrelated key membership (`some` / `no`), carrying the relation's clamps
 *   from layers above, as `check()` reads them under a lens.
 * - Absent from `tables`: reads the row the caller's LEFT JOIN brings (clamps in the join ON).
 *   `notEmpty` is `<key> IS NOT NULL`; `any(c)` is `(<key> IS NOT NULL AND c)`. Operators that
 *   hold with no rows (`empty`, `none`, `all`) require a subquery (`tables`).
 */
export const buildArray = (rule: ArrayRule, ctx: WhereSqlContext): string => {
  const { arrayOperator: operator, field } = rule;
  if (!WHERE_SQL_ARRAY_OPERATORS.includes(operator)) throw refuse(`arrayOperator '${operator}'`);
  if (hasWindow(rule)) throw refuse(`a window (filter / orderBy / take / skip) on '${field}'`);
  if (!field) throw refuse(`the fieldless arrayOperator '${operator}'`);
  const walk = walkFieldPath(field, ctx.map, ctx.model);
  if (walk.kind === 'fallback')
    throw new Error(`toWhereSql: '${field}' is not a field the map declares on ${ctx.model}`);
  if (walk.kind === 'bridge') throw refuse(`'${field}', which crosses a bridge`);
  if (walk.hops.length)
    throw refuse(
      `arrayOperator '${operator}' on '${field}', behind the relation '${walk.hops[0].prefix}'`,
    );
  if (walk.kind !== 'direct' || fieldShape(walk) !== 'relations')
    throw refuse(`arrayOperator '${operator}' on '${field}', which is not a to-many relation`);
  if (ARRAY_CONDITION_OPERATORS.includes(operator) && rule.condition === undefined)
    throw conditionRequired(operator);

  const subquery = subqueryRows(field, walk.model, walk.entry, '', ctx);
  if (subquery) {
    const { rows, clamps, some, no } = subquery;
    const each = (): string => ctx.build(rule.condition as Condition, rows);
    switch (operator) {
      case ArrayOperator.any:
        return some([...clamps, each()]);
      case ArrayOperator.none:
        return no([...clamps, each()]);
      case ArrayOperator.all:
        return no([...clamps, buildNegatedInner(rule.condition as Condition, rows)]);
      case ArrayOperator.empty:
        return no(clamps);
      default:
        return some(clamps);
    }
  }

  // No `tables` entry: read the caller's joined row.
  if (ctx.subqueryPath !== null || ctx.joinedRelation !== null)
    refuseUntabledHop(field, `arrayOperator '${operator}' on '${field}'`, ctx);
  const keys = relationKeys(ctx.map, walk.model, walk.entry);
  if (!keys) throw refuse(`'${field}', whose relation keys the map does not declare`);
  if (HOLDS_ON_NO_ROWS_OPERATORS.includes(operator))
    throw new Error(
      `toWhereSql: arrayOperator '${operator}' on '${field}', a relation the caller joins, holds when it has no rows — that takes an anti-join, not the caller's join. Only notEmpty and any(condition) read a joined relation; name '${tableKey(ctx, field)}' in \`tables\` for a subquery`,
    );
  ctx.vetJoined(field, operator);
  const rows: WhereSqlContext = {
    ...ctx,
    model: walk.entry.type,
    column: (path, hint) => ctx.column(`${field}.${path}`, hint),
    tablePrefix: `${ctx.tablePrefix}${field}.`,
    clamps: (path) => ctx.clamps(`${field}.${path}`),
    joinedRelation: field,
    subqueryPath: null,
  };
  const missingHint = ` (or name '${tableKey(ctx, field)}' in \`tables\` for a subquery)`;
  const present = `${rows.column(formatPathSegments([keys[0].there]), missingHint)} IS NOT NULL`;
  if (operator !== ArrayOperator.any) return present;
  return `(${present} AND ${ctx.build(rule.condition as Condition, rows)})`;
};

export type ToOneHop = {
  path: string;
  depth: number;
  from: string;
  entry: FieldMapEntry;
  herePrefix: string;
  isTerminal: boolean;
};

export type FieldRead = {
  rule: Rule;
  walk: MapWalkResult;
  hops: ToOneHop[];
  /** Index of the first hop named in `tables`, or -1 when every hop is read on a join. */
  hit: number;
};

/** All to-one hops along a validated walk (each intermediate hop plus a terminal to-one). */
const toOneHops = (field: string, walk: MapWalkResult): ToOneHop[] => {
  const hops: ToOneHop[] = walk.hops.map((hop, i) => ({
    path: hop.prefix,
    depth: i + 1,
    from: hop.from,
    entry: hop.entry,
    herePrefix: i === 0 ? '' : `${walk.hops[i - 1].prefix}.`,
    isTerminal: false,
  }));
  if (walk.kind === 'direct' && fieldShape(walk) === 'relation') {
    const segments = pathSegments(field);
    hops.push({
      path: formatPathSegments(segments),
      depth: segments.length,
      from: walk.model,
      entry: walk.entry,
      herePrefix: walk.hops.length ? `${walk.hops[walk.hops.length - 1].prefix}.` : '',
      isTerminal: true,
    });
  }
  return hops;
};

/** Validates a field rule's shape and map path (throwing on any refusal) and locates the first
 *  subqueried to-one hop along its path. */
export const fieldRead = (rule: Rule, ctx: WhereSqlContext): FieldRead => {
  if (!WHERE_SQL_OPERATORS.includes(rule.operator)) throw refuse(`operator '${rule.operator}'`);
  if (rule.bind !== undefined) throw refuse(`bind '${rule.bind}' on '${rule.field}'`);
  if (rule.path !== undefined)
    throw refuse(`comparing '${rule.field}' with the column '${rule.path}'`);
  if (rule.offset !== undefined) throw refuse(`an offset on '${rule.field}'`);
  if (rule.coerceType !== undefined) throw refuse(`coerceType on '${rule.field}'`);
  if (resolveCaseInsensitive(rule.caseInsensitive))
    throw refuse(`a case-insensitive comparison on '${rule.field}'`);
  if (parseScopeRef(rule.field)) throw refuse(`the scoped field '${rule.field}'`);

  const walk = walkFieldPath(rule.field, ctx.map, ctx.model);
  if (walk.kind === 'fallback')
    throw new Error(`toWhereSql: '${rule.field}' is not a field the map declares on ${ctx.model}`);
  if (walk.kind === 'past-scalar') throw pastScalarError(rule.field, walk.column);
  if (walk.kind === 'bridge') throw refuse(`'${rule.field}', which crosses a bridge`);
  const toMany = toManyHop(walk.hops);
  if (toMany) throw toManyHopError(rule.field, toMany);

  const hops = toOneHops(rule.field, walk);
  return {
    rule,
    walk,
    hops,
    hit: hops.findIndex((hop) => readTable(ctx.tables, tableKey(ctx, hop.path)) !== null),
  };
};

/** Lowers a field rule onto the model reached by `hop`, throwing `relationNotValue` on a
 *  non-existence test against a terminal relation. */
export const toOneInnerArm = (rule: Rule, hop: ToOneHop): Condition => {
  if (hop.isTerminal) {
    if (!isExistenceTest(rule)) throw relationNotValue(rule.field);
    return !holdsWhenAbsent(rule);
  }
  return { ...rule, field: formatPathSegments(pathSegments(rule.field).slice(hop.depth)) };
};

/**
 * Vets every joined hop before `hit` (or all hops when `hit === -1`), refusing untabled hops
 * inside a subquery or joined `any`. Returns the subqueried hop when `hit !== -1`, else null.
 */
export const vetToOnePrefix = (
  field: string,
  hops: ToOneHop[],
  hit: number,
  ctx: WhereSqlContext,
): ToOneHop | null => {
  const joinedCount = hit === -1 ? hops.length : hit;
  if (joinedCount > 0) {
    if (ctx.subqueryPath !== null || ctx.joinedRelation !== null)
      refuseUntabledHop(hops[0].path, `'${field}' reads the relation '${hops[0].path}'`, ctx);
    ctx.vetJoined(hops[joinedCount - 1].path, 'field');
  }
  return hit === -1 ? null : hops[hit];
};

/** Compiles a to-one subquery for `hop`, given the inner condition(s) on `rows` and whether the
 *  overall outer predicate holds when the related row is absent. */
export const buildToOneSubquery = (
  hop: ToOneHop,
  innerArms: Condition[],
  holdsOnAbsent: boolean,
  ctx: WhereSqlContext,
): string => {
  const { rows, clamps, some, no } = subqueryRows(
    hop.path,
    hop.from,
    hop.entry,
    hop.herePrefix,
    ctx,
  ) as SubqueryRows;
  const predicates = innerArms.filter((a) => typeof a !== 'boolean');
  if (innerArms.some((a) => a === false)) {
    // Compile every predicate arm so refusals and missing columns still surface.
    for (const p of predicates) ctx.build(p, rows);
    return holdsOnAbsent ? no([]) : 'FALSE';
  }
  if (!predicates.length) return some(clamps);
  const innerCondition = allOf(predicates);
  if (!holdsOnAbsent) return some([...clamps, ctx.build(innerCondition, rows)]);
  // Absent-holding: a missing row passes, while a clamp-hidden or failing row must be excluded.
  if (!clamps.length) return no([buildNegatedInner(innerCondition, rows)]);
  return no([`(${conjoin([...clamps, ctx.build(innerCondition, rows)])}) IS NOT TRUE`]);
};

/**
 * Compiles an `all` condition, partitioning conjuncts that cross the same subqueried to-one hop
 * into one subquery (preserving first-seen arm order). Mixed `all`s like
 * `[deletedAt notExists, group exists, group.deletedAt notExists]` compile the root column beside
 * one grouped subquery on `group`. Only `all` is grouped (not `any`), so Omni's subquery
 * serializer never sees a multi-column `OR` inside a subquery.
 */
export const buildAll = (whole: Condition, ctx: WhereSqlContext): string => {
  const flat = conjuncts(whole);
  if (!flat.length) return 'TRUE';
  type Slot =
    | { kind: 'other'; condition: Condition }
    | { kind: 'toOne'; path: string; reads: FieldRead[] };
  const slots: Slot[] = [];
  const byHop = new Map<string, Extract<Slot, { kind: 'toOne' }>>();

  for (const arm of flat) {
    if (conditionShape(arm) === 'field') {
      const read = fieldRead(arm as Rule, ctx);
      if (read.hit !== -1) {
        const path = read.hops[read.hit].path;
        let group = byHop.get(path);
        if (!group) {
          group = { kind: 'toOne', path, reads: [] };
          byHop.set(path, group);
          slots.push(group);
        }
        group.reads.push(read);
        continue;
      }
    }
    slots.push({ kind: 'other', condition: arm });
  }

  const parts = slots.map((slot) => {
    if (slot.kind === 'other') return ctx.build(slot.condition, ctx);
    const [{ rule, hops, hit }] = slot.reads;
    const hop = vetToOnePrefix(rule.field, hops, hit, ctx) as ToOneHop;
    const innerArms = slot.reads.map((r) => toOneInnerArm(r.rule, r.hops[r.hit]));
    const groupCondition = allOf(slot.reads.map((r) => r.rule));
    return buildToOneSubquery(hop, innerArms, holdsWhenAbsent(groupCondition), ctx);
  });
  return foldSqlArms(parts, 'AND');
};
