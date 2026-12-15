import { modelOf, own } from '@inixiative/field-map';
import { compileFieldLiteral } from '../compileLiteral';
import { DEFAULT_ZONE } from '../dateExpr';
import { engineGlobals, isSqlDialect, resolveCaseInsensitive, SqlDialect } from '../engineGlobals';
import {
  conditionRequired,
  pastScalarError,
  relationNotValue,
  toManyHopError,
  UsageError,
  unrecognizedCondition,
} from '../errors';
import { hasNoOperand, isExistenceTest } from '../field';
import { resolveFieldMap } from '../fieldMap/resolveFieldMap';
import { entryKind, fieldShape } from '../fieldMap/shape';
import type { FieldMapEntry, FieldMapSet, LensFieldMap } from '../fieldMap/types';
import { type MapWalkResult, toManyHop, walkFieldPath } from '../fieldMap/walk';
import { leafFitViolations } from '../lens/fieldFit';
import { holdsWhenAbsent } from '../lens/narrowRule';
import { negate, settleLiteral } from '../negate';
import { splitNull } from '../number';
import { ArrayOperator, Operator } from '../operator';
import {
  ARRAY_CONDITION_OPERATORS,
  HOLDS_ON_NO_ROWS_OPERATORS,
  NEGATED_OPERATORS,
  WHERE_SQL_ARRAY_OPERATORS,
  WHERE_SQL_OPERATORS,
} from '../operatorCatalog';
import { parseScopeRef, pathSegments } from '../scope';
import { relationKeys } from '../toPrisma/relationUtils';
import { allOf, conditionShape, conjuncts } from '../traverse';
import type { ArrayRule, Condition, Rule } from '../types';
import { hasWindow } from '../window';
import { noOperandSql, orNull } from './compare';

/** A relation the caller did not join: its SQL table (written after `FROM` as given) and its own
 *  column map (field name → SQL expression inside the subquery). */
export type RelationTable = {
  from: string;
  columns: Record<string, string>;
};

export type WhereSqlOptions = {
  /** Field path → the caller's SQL for that column, used as written, on the caller's row and any
   *  relation the caller joins. A joined to-one relation's existence reads `'<relation>.<key>'`;
   *  a joined to-many relation's rows read `'<relation>.<field>'`. */
  columns: Record<string, string>;
  /** Relation path → the table and columns for a relation the caller did not join, read in an
   *  uncorrelated subquery (`<key> IN (SELECT … FROM <from> WHERE …)`). Keyed by relation path
   *  from the model (nested hops join with `.`, e.g. `'group.owner'`); in `toLensWhereSql`, by
   *  path from the lens model in a path `where`, and `'<Model>.<relation>'` in a model default.
   *  Any relation absent from `tables` is read on the caller's join (`columns`). */
  tables?: Record<string, RelationTable>;
  /** The schema the condition reads: it types each literal by its column, finds a relation's key,
   *  and refuses what has no form here (a date, Json or list value, a bridge, a to-many hop). */
  map: LensFieldMap | FieldMapSet;
  mapName?: string;
  model: string;
};

/** The clamps a relation's rows carry in a subquery, by the relation's path from where the compile
 *  started: what `check()` reads through that hop under a lens. A bare condition has none. */
export type RelationClamps = (relationPath: string) => RelationClamp[];

/** One clamp on a relation's rows, and the clamps it reads its own relations through — from the
 *  relation's model. */
export type RelationClamp = { where: Condition; clamps: RelationClamps };

/** What a lens adds to a relation read: clamps for subqueries, and a gate for joined reads. */
export type RelationReads = {
  clamps: RelationClamps;
  vetJoined: (relationPath: string, read: ArrayOperator | 'field') => void;
};

type Context = {
  column: (path: string, hint?: string) => string;
  tables: Record<string, RelationTable>;
  /** Key prefix in `tables` (e.g. `''`, `'FanUsersGroup.'`, `'fanUser.'`). */
  tablePrefix: string;
  clamps: RelationClamps;
  vetJoined: (relationPath: string, read: ArrayOperator | 'field') => void;
  /** Inside a joined to-many `any`: the relation whose joined row this reads. */
  joinedRelation: string | null;
  /** Inside a subquery: the relation path whose table is the subquery's sole `FROM` target. */
  subqueryPath: string | null;
  map: LensFieldMap;
  model: string;
};

const BARE_READS: RelationReads = {
  clamps: () => [],
  vetJoined: () => {},
};

/** The engine's `sql.dialect`, refused when it names none. */
const sqlDialect = (): SqlDialect => {
  const dialect = engineGlobals.get('sql.dialect');
  if (!isSqlDialect(dialect))
    throw new UsageError(
      `toWhereSql: sql.dialect '${String(dialect)}' is not a SQL dialect — ${Object.values(SqlDialect).join(', ')} are`,
    );
  return dialect;
};

const refuse = (what: string): Error =>
  new Error(
    `toWhereSql: ${what} has no SQL form here — it writes ${WHERE_SQL_OPERATORS.join(', ')}, all and any, and ${WHERE_SQL_ARRAY_OPERATORS.join(', ')} over a to-many relation.`,
  );

/**
 * A condition as a SQL predicate in the engine's `sql.dialect`, with every value written inline
 * and every field read from `columns` or `tables` — no parameters to fill, no correlated `EXISTS`.
 * Negations keep NULL rows, as on every rail. A relation named in `tables` (to-one or to-many) is
 * read in an uncorrelated `<key> IN (SELECT … FROM <from> WHERE …)` subquery; one absent from
 * `tables` is read on the caller's join (`columns`). Throws for any other operator or node, for
 * binds, bridges, column-to-column `path`s, a Json value or existence, and a date or list value
 * (their existence is fine: `IS NULL` compares no value).
 */
export const toWhereSql = (condition: Condition, options: WhereSqlOptions): string =>
  whereSql(condition, options, '');

/** The caller's SQL for `path` in a column map, refused when missing. */
const readColumn = (
  source: Record<string, string>,
  name: string,
  path: string,
  hint?: string,
): string => {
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

const tableFor = (ctx: Context, relationPath: string): RelationTable | null =>
  readTable(ctx.tables, `${ctx.tablePrefix}${relationPath}`);

const tuple = (columns: string[]): string =>
  columns.length === 1 ? columns[0] : `(${columns.join(', ')})`;

const conjoin = (clauses: string[]): string =>
  clauses.length === 1 ? clauses[0] : clauses.map((c) => `(${c})`).join(' AND ');

/** Throws when a hop without a `tables` entry is read inside a subquery or a joined `any`. */
const refuseUntabledHop = (relationPath: string, joinedSubject: string, ctx: Context): never => {
  if (ctx.subqueryPath !== null)
    throw new Error(
      `toWhereSql: '${relationPath}' inside the subquery over '${ctx.subqueryPath}' has no join — name '${ctx.tablePrefix}${relationPath}' in \`tables\` for a subquery`,
    );
  throw new Error(
    `toWhereSql: ${joinedSubject} inside an any over the joined '${ctx.joinedRelation}' — a joined row's own relations have no join here; name '${ctx.tablePrefix}${relationPath}' in \`tables\` for a subquery`,
  );
};

/** toWhereSql reading `columns` and `tables` under `prefix` (a relation path's visit, or
 *  `'<Model>.'` for a model default), with lens clamps and join vetting from `reads`. */
export const whereSql = (
  condition: Condition,
  options: WhereSqlOptions,
  prefix: string,
  reads: RelationReads = BARE_READS,
): string => {
  sqlDialect();
  const { columns, tables = {}, map: schema, mapName, model } = options ?? ({} as WhereSqlOptions);
  if (typeof columns !== 'object' || columns === null)
    throw new UsageError('toWhereSql: `columns` maps each field path to its SQL');
  if (typeof tables !== 'object' || tables === null)
    throw new UsageError(
      'toWhereSql: `tables` maps each subqueried relation path to { from, columns }',
    );
  if (!schema || !model)
    throw new UsageError(
      'toWhereSql: `map` and `model` are required — a literal is typed by its column, and a date, Json or list value is refused by it',
    );
  const map = resolveFieldMap(schema, mapName, 'toWhereSql') as LensFieldMap;
  if (!modelOf(map, model)) throw new UsageError(`toWhereSql: the map has no model '${model}'`);
  return buildWhere(condition, {
    map,
    model,
    column: (field, hint) => readColumn(columns, 'columns', `${prefix}${field}`, hint),
    tables,
    tablePrefix: prefix,
    clamps: reads.clamps,
    vetJoined: reads.vetJoined,
    joinedRelation: null,
    subqueryPath: null,
  });
};

type SubqueryRows = {
  rows: Context;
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
  ctx: Context,
): SubqueryRows | null => {
  const table = tableFor(ctx, relationPath);
  if (!table) return null;
  const keys = relationKeys(ctx.map, fromModel, entry);
  if (!keys) throw refuse(`'${relationPath}', whose relation keys the map does not declare`);
  const tableKey = `${ctx.tablePrefix}${relationPath}`;
  const tableColumns = `tables['${tableKey}'].columns`;
  const here = tuple(keys.map(({ here: col }) => ctx.column(`${herePrefix}${col}`)));
  const there = keys
    .map(({ there: col }) => readColumn(table.columns, tableColumns, col))
    .join(', ');
  const rows: Context = {
    map: ctx.map,
    model: entry.type,
    column: (field, hint) => readColumn(table.columns, tableColumns, field, hint),
    tables: ctx.tables,
    tablePrefix: `${tableKey}.`,
    clamps: (path) => ctx.clamps(`${relationPath}.${path}`),
    vetJoined: ctx.vetJoined,
    joinedRelation: null,
    subqueryPath: ctx.subqueryPath === null ? relationPath : `${ctx.subqueryPath}.${relationPath}`,
  };
  const clamps = ctx
    .clamps(relationPath)
    .map(({ where, clamps: innerClamps }) => buildWhere(where, { ...rows, clamps: innerClamps }));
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
const buildNegatedInner = (condition: Condition, ctx: Context): string => {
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
    const compiled = buildField(rule, ctx);
    const walk = walkFieldPath(rule.field, ctx.map, ctx.model);
    if (walk.hops.length === 0 && walk.kind === 'direct' && fieldShape(walk) !== 'relation')
      return buildWhere(negate(rule, settleLiteral), ctx);
    return `(${compiled}) IS NOT TRUE`;
  }
  return `(${buildWhere(condition, ctx)}) IS NOT TRUE`;
};

const buildWhere = (condition: Condition, ctx: Context): string => {
  if (typeof condition === 'boolean') return condition ? 'TRUE' : 'FALSE';
  const node = condition as Record<string, unknown>;
  switch (conditionShape(condition)) {
    case 'all': {
      const arms = node.all as Condition[];
      if (!arms.length) return 'TRUE';
      const grouped = buildGroupedToOneAll(condition, ctx);
      if (grouped !== null) return grouped;
      return `(${arms.map((c) => buildWhere(c, ctx)).join(' AND ')})`;
    }
    case 'any': {
      const arms = node.any as Condition[];
      return arms.length ? `(${arms.map((c) => buildWhere(c, ctx)).join(' OR ')})` : 'FALSE';
    }
    case 'field':
      return buildField(condition as Rule, ctx);
    case 'if':
      throw refuse('if / then / else');
    case 'array':
      return buildArray(condition as ArrayRule, ctx);
    case 'aggregate':
      throw refuse('aggregate');
    case 'date':
      throw refuse(`dateOperator '${String(node.dateOperator)}'`);
    default:
      throw unrecognizedCondition(condition);
  }
};

/**
 * An array rule on a to-many relation of the model.
 * - Named in `tables`: uncorrelated key membership (`some` / `no`), carrying the relation's clamps
 *   from layers above, as `check()` reads them under a lens.
 * - Absent from `tables`: reads the row the caller's LEFT JOIN brings (clamps in the join ON).
 *   `notEmpty` is `<key> IS NOT NULL`; `any(c)` is `(<key> IS NOT NULL AND c)`. Operators that
 *   hold with no rows (`empty`, `none`, `all`) require a subquery (`tables`).
 */
const buildArray = (rule: ArrayRule, ctx: Context): string => {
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
    const each = (): string => buildWhere(rule.condition as Condition, rows);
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
      `toWhereSql: arrayOperator '${operator}' on '${field}', a relation the caller joins, holds when it has no rows — that takes an anti-join, not the caller's join. Only notEmpty and any(condition) read a joined relation; name '${ctx.tablePrefix}${field}' in \`tables\` for a subquery`,
    );
  ctx.vetJoined(field, operator);
  const rows: Context = {
    map: ctx.map,
    model: walk.entry.type,
    column: (path, hint) => ctx.column(`${field}.${path}`, hint),
    tables: ctx.tables,
    tablePrefix: `${ctx.tablePrefix}${field}.`,
    clamps: (path) => ctx.clamps(`${field}.${path}`),
    vetJoined: ctx.vetJoined,
    joinedRelation: field,
    subqueryPath: null,
  };
  const missingHint = ` (or name '${ctx.tablePrefix}${field}' in \`tables\` for a subquery)`;
  const present = `${rows.column(keys[0].there, missingHint)} IS NOT NULL`;
  if (operator !== ArrayOperator.any) return present;
  return `(${present} AND ${buildWhere(rule.condition as Condition, rows)})`;
};

type ToOneHop = {
  path: string;
  depth: number;
  from: string;
  entry: FieldMapEntry;
  herePrefix: string;
  isTerminal: boolean;
};

/** Returns the refusal error for a field rule's unsupported shape, or null when supported. */
const fieldRuleProblem = (rule: Rule): Error | null => {
  if (!WHERE_SQL_OPERATORS.includes(rule.operator)) return refuse(`operator '${rule.operator}'`);
  if (rule.bind !== undefined) return refuse(`bind '${rule.bind}' on '${rule.field}'`);
  if (rule.path !== undefined)
    return refuse(`comparing '${rule.field}' with the column '${rule.path}'`);
  if (rule.offset !== undefined) return refuse(`an offset on '${rule.field}'`);
  if (rule.coerceType !== undefined) return refuse(`coerceType on '${rule.field}'`);
  if (resolveCaseInsensitive(rule.caseInsensitive))
    return refuse(`a case-insensitive comparison on '${rule.field}'`);
  if (parseScopeRef(rule.field)) return refuse(`the scoped field '${rule.field}'`);
  return null;
};

/** Returns the refusal error for a walk's unsupported path, or null when supported. */
const fieldWalkProblem = (field: string, walk: MapWalkResult, model: string): Error | null => {
  if (walk.kind === 'fallback')
    return new Error(`toWhereSql: '${field}' is not a field the map declares on ${model}`);
  if (walk.kind === 'past-scalar') return pastScalarError(field, walk.column);
  if (walk.kind === 'bridge') return refuse(`'${field}', which crosses a bridge`);
  const toMany = toManyHop(walk.hops);
  if (toMany) return toManyHopError(field, toMany);
  return null;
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
      path: segments.join('.'),
      depth: segments.length,
      from: walk.model,
      entry: walk.entry,
      herePrefix: walk.hops.length ? `${walk.hops[walk.hops.length - 1].prefix}.` : '',
      isTerminal: true,
    });
  }
  return hops;
};

/** Lowers a field rule onto the model reached by `hop`, or null when a terminal hop is not an
 *  existence test (the caller throws `relationNotValue`). */
const toOneInnerArm = (rule: Rule, hop: ToOneHop): Condition | null => {
  if (hop.isTerminal) return isExistenceTest(rule) ? !holdsWhenAbsent(rule) : null;
  return { ...rule, field: pathSegments(rule.field).slice(hop.depth).join('.') };
};

/**
 * Vets every joined hop before `hit` (or all hops when `hit === -1`), refusing untabled hops
 * inside a subquery or joined `any`. Returns the subqueried hop when `hit !== -1`, else null.
 */
const vetToOnePrefix = (
  field: string,
  hops: ToOneHop[],
  hit: number,
  ctx: Context,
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
const buildToOneSubquery = (
  hop: ToOneHop,
  innerArms: Condition[],
  holdsOnAbsent: boolean,
  ctx: Context,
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
    for (const p of predicates) buildWhere(p, rows);
    return holdsOnAbsent ? no([]) : 'FALSE';
  }
  if (!predicates.length) return some(clamps);
  const innerCondition = allOf(predicates);
  if (!holdsOnAbsent) return some([...clamps, buildWhere(innerCondition, rows)]);
  // Absent-holding: a missing row passes, while a clamp-hidden or failing row must be excluded.
  if (!clamps.length) return no([buildNegatedInner(innerCondition, rows)]);
  return no([`(${conjoin([...clamps, buildWhere(innerCondition, rows)])}) IS NOT TRUE`]);
};

/**
 * When every conjunct of an `all` is a field rule crossing the same subqueried to-one hop (e.g.
 * `all: [group exists, group.deletedAt notExists, group.origin notIn [...]]`), compiles the whole
 * conjunction into one subquery instead of one per arm. Only `all` is grouped (not `any`), so
 * Omni's subquery serializer never sees a multi-column `OR` inside a subquery.
 */
const buildGroupedToOneAll = (whole: Condition, ctx: Context): string | null => {
  const flat = conjuncts(whole);
  if (flat.length < 2) return null;
  let first: { field: string; hops: ToOneHop[]; hit: number } | null = null;
  const innerArms: Condition[] = [];
  for (const arm of flat) {
    if (conditionShape(arm) !== 'field') return null;
    const rule = arm as Rule;
    if (fieldRuleProblem(rule)) return null;
    const walk = walkFieldPath(rule.field, ctx.map, ctx.model);
    if (fieldWalkProblem(rule.field, walk, ctx.model)) return null;
    const hops = toOneHops(rule.field, walk);
    const hit = hops.findIndex((h) => tableFor(ctx, h.path) !== null);
    if (hit === -1) return null;
    const hop = hops[hit];
    if (first === null) first = { field: rule.field, hops, hit };
    else if (first.hops[first.hit].path !== hop.path) return null;
    const inner = toOneInnerArm(rule, hop);
    if (inner === null) return null;
    innerArms.push(inner);
  }
  const subqueriedHop = vetToOnePrefix(
    (first as NonNullable<typeof first>).field,
    (first as NonNullable<typeof first>).hops,
    (first as NonNullable<typeof first>).hit,
    ctx,
  ) as ToOneHop;
  return buildToOneSubquery(subqueriedHop, innerArms, holdsWhenAbsent(whole), ctx);
};

const buildField = (rule: Rule, ctx: Context): string => {
  const ruleError = fieldRuleProblem(rule);
  if (ruleError) throw ruleError;
  const walk = walkFieldPath(rule.field, ctx.map, ctx.model);
  const walkError = fieldWalkProblem(rule.field, walk, ctx.model);
  if (walkError) throw walkError;

  const hops = toOneHops(rule.field, walk);
  const hit = hops.findIndex((h) => tableFor(ctx, h.path) !== null);
  const subqueriedHop = vetToOnePrefix(rule.field, hops, hit, ctx);
  if (subqueriedHop) {
    const inner = toOneInnerArm(rule, subqueriedHop);
    if (inner === null) throw relationNotValue(rule.field);
    return buildToOneSubquery(subqueriedHop, [inner], holdsWhenAbsent(rule), ctx);
  }

  const field = columnOf(rule, walk, ctx);
  // MySQL casts a value of another type (`score = TRUE`, `enum = 1`), matching rows check() doesn't.
  const [misfit] = walk.kind === 'direct' ? leafFitViolations(rule, entryKind(walk.entry)) : [];
  if (misfit) throw new Error(`toWhereSql: ${misfit.message}`);
  if (rule.operator === Operator.exists) return `${field} IS NOT NULL`;
  if (rule.operator === Operator.notExists) return `${field} IS NULL`;
  // No operand at all is an authoring error on every rail, never a NULL test.
  if (rule.value === undefined) throw new Error('No value, path or bind specified');
  const value = compileFieldLiteral(rule, rule.value, walk, 'toWhereSql', () => DEFAULT_ZONE);
  if (hasNoOperand(rule, value))
    return noOperandSql(field, NEGATED_OPERATORS.includes(rule.operator));
  const lit = (v: unknown): string => literal(v, rule.field);

  switch (rule.operator) {
    case Operator.equals:
      return value === null ? `${field} IS NULL` : `${field} = ${lit(value)}`;
    case Operator.notEquals:
      return value === null ? `${field} IS NOT NULL` : orNull(field, `${field} <> ${lit(value)}`);
    case Operator.in: {
      const { values, hasNull } = splitNull(listOperand(rule, value));
      if (!values.length) return hasNull ? `${field} IS NULL` : 'FALSE';
      const anyOf = `${field} IN (${values.map(lit).join(', ')})`;
      return hasNull ? orNull(field, anyOf) : anyOf;
    }
    default: {
      // notIn
      const { values, hasNull } = splitNull(listOperand(rule, value));
      if (!values.length) return hasNull ? `${field} IS NOT NULL` : 'TRUE';
      const noneOf = `${field} NOT IN (${values.map(lit).join(', ')})`;
      return hasNull ? `(${noneOf} AND ${field} IS NOT NULL)` : orNull(field, noneOf);
    }
  }
};

/** The caller's SQL for a rule's field (on the root, a joined relation, or inside a subquery): its
 *  column, or for a joined to-one relation, the related row's key — NULL when there is no row. A
 *  date's or list's existence compiles (`IS NULL` compares no value); their VALUE, and anything
 *  Json, has no form here. */
const columnOf = (rule: Rule, walk: MapWalkResult, ctx: Context): string => {
  const shape = fieldShape(walk);
  const existence = isExistenceTest(rule);
  if (shape === 'relation' && walk.kind === 'direct') {
    if (!existence) throw relationNotValue(rule.field);
    const keys = relationKeys(ctx.map, walk.model, walk.entry);
    if (!keys) throw refuse(`'${rule.field}', whose relation keys the map does not declare`);
    return ctx.column(`${pathSegments(rule.field).join('.')}.${keys[0].there}`);
  }
  if (shape === 'relations')
    throw new Error(
      `toWhereSql: '${rule.field}' is a to-many relation — its rows take an arrayOperator rule: { field: '${rule.field}', arrayOperator: 'notEmpty' } for a row, 'empty' for none (with '${ctx.tablePrefix}${rule.field}' in \`tables\`)`,
    );
  // A Json column's existence is not `IS NULL` either: a stored JSON null is a value to SQL and
  // null to check() (toSql writes NULLIF(col, 'null'::jsonb); toPrisma, AnyNull).
  if (shape === 'json' || shape === 'json-path') throw refuse(`the Json value '${rule.field}'`);
  if (existence) return ctx.column(rule.field);
  if (shape === 'instant') throw refuse(`the date '${rule.field}'`);
  if (shape === 'list') throw refuse(`the list '${rule.field}'`);
  return ctx.column(rule.field);
};

const listOperand = (rule: Rule, value: unknown): unknown[] => {
  if (!Array.isArray(value))
    throw new Error(`toWhereSql: '${rule.operator}' on '${rule.field}' takes a list of values`);
  return value;
};

/** A value as a SQL literal in the engine's `sql.dialect`. A string doubles `'` everywhere;
 *  MySQL's default mode also reads a backslash as an escape, so it is doubled there. */
const literal = (value: unknown, field: string): string => {
  if (typeof value === 'string') {
    const quoted = value.replace(/'/g, "''");
    return `'${sqlDialect() === SqlDialect.mysql ? quoted.replace(/\\/g, '\\\\') : quoted}'`;
  }
  if (typeof value === 'number' && Number.isFinite(value)) return String(value);
  if (typeof value === 'bigint') return String(value);
  if (typeof value === 'boolean') return value ? 'TRUE' : 'FALSE';
  throw refuse(
    `the value ${value instanceof Date ? 'a Date' : JSON.stringify(value)} for '${field}'`,
  );
};
