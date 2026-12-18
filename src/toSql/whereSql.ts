import { modelOf } from '@inixiative/field-map';
import { normalizeBooleanArms } from '../algebra';
import { compileFieldLiteral } from '../compileLiteral';
import { DEFAULT_ZONE } from '../dateExpr';
import { engineGlobals, isSqlDialect, SqlDialect } from '../engineGlobals';
import { relationNotValue, UsageError, unrecognizedCondition } from '../errors';
import { hasNoOperand, isExistenceTest } from '../field';
import { resolveFieldMap } from '../fieldMap/resolveFieldMap';
import { entryKind, fieldShape, isRootRequiredColumn } from '../fieldMap/shape';
import type { FieldMapSet, LensFieldMap } from '../fieldMap/types';
import type { MapWalkResult } from '../fieldMap/walk';
import { leafFitViolations } from '../lens/fieldFit';
import { holdsWhenAbsent } from '../lens/narrowRule';
import { splitNull } from '../number';
import { type ArrayOperator, Operator } from '../operator';
import { NEGATED_OPERATORS } from '../operatorCatalog';
import { pathSegments } from '../scope';
import { relationKeys } from '../toPrisma/relationUtils';
import { conditionShape } from '../traverse';
import type { ArrayRule, Condition, Rule } from '../types';
import { noOperandSql, orNull } from './compare';
import {
  buildAll,
  buildArray,
  buildToOneSubquery,
  fieldRead,
  readColumn,
  refuse,
  toOneInnerArm,
  vetToOnePrefix,
} from './whereSqlRelation';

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

export type WhereSqlContext = {
  build: (condition: Condition, ctx: WhereSqlContext) => string;
  dialect: SqlDialect;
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

/** toWhereSql reading `columns` and `tables` under `prefix` (a relation path's visit, or
 *  `'<Model>.'` for a model default), with lens clamps and join vetting from `reads`. */
export const whereSql = (
  condition: Condition,
  options: WhereSqlOptions,
  prefix: string,
  reads: RelationReads = BARE_READS,
): string => {
  const dialect = sqlDialect();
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
    build: buildWhere,
    dialect,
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

const buildWhere = (condition: Condition, ctx: WhereSqlContext): string => {
  if (typeof condition === 'boolean') return condition ? 'TRUE' : 'FALSE';
  const node = condition as Record<string, unknown>;
  switch (conditionShape(condition)) {
    case 'all':
      if (!Array.isArray(node.all)) throw unrecognizedCondition(condition);
      return buildAll(condition, ctx);
    case 'any': {
      if (!Array.isArray(node.any)) throw unrecognizedCondition(condition);
      const compiled = (node.any as Condition[]).map((c) => buildWhere(c, ctx));
      const normalized = normalizeBooleanArms(compiled, {
        isAbsorber: (arm) => arm === 'TRUE',
        isIdentity: (arm) => arm === 'FALSE',
        sameKindChildren: () => null,
        keyOf: (arm) => arm,
      });
      if (normalized === 'absorbed') return 'TRUE';
      if (normalized.arms.length === 0) return 'FALSE';
      if (normalized.arms.length === 1) return normalized.arms[0];
      return `(${normalized.arms.join(' OR ')})`;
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

const buildField = (rule: Rule, ctx: WhereSqlContext): string => {
  const { walk, hops, hit } = fieldRead(rule, ctx);
  const subqueriedHop = vetToOnePrefix(rule.field, hops, hit, ctx);
  if (subqueriedHop)
    return buildToOneSubquery(
      subqueriedHop,
      [toOneInnerArm(rule, subqueriedHop)],
      holdsWhenAbsent(rule),
      ctx,
    );

  const field = columnOf(rule, walk, ctx);
  // MySQL casts a value of another type (`score = TRUE`, `enum = 1`), matching rows check() doesn't.
  const [misfit] = walk.kind === 'direct' ? leafFitViolations(rule, entryKind(walk.entry)) : [];
  if (misfit) throw new Error(`toWhereSql: ${misfit.message}`);
  if (rule.operator === Operator.exists) return `${field} IS NOT NULL`;
  if (rule.operator === Operator.notExists) return `${field} IS NULL`;
  // No operand at all is an authoring error on every rail, never a NULL test.
  if (rule.value === undefined) throw new Error('No value, path or bind specified');
  const value = compileFieldLiteral(rule, rule.value, walk, 'toWhereSql', () => DEFAULT_ZONE);
  const nullable = ctx.joinedRelation !== null || !isRootRequiredColumn(walk);
  const withNull = (expr: string): string => (nullable ? orNull(field, expr) : expr);
  if (hasNoOperand(rule, value))
    return noOperandSql(field, { negated: NEGATED_OPERATORS.includes(rule.operator), nullable });
  const lit = (v: unknown): string => literal(v, rule.field, ctx.dialect);

  switch (rule.operator) {
    case Operator.equals:
      return value === null ? `${field} IS NULL` : `${field} = ${lit(value)}`;
    case Operator.notEquals:
      return value === null ? `${field} IS NOT NULL` : withNull(`${field} <> ${lit(value)}`);
    case Operator.in: {
      const { values, hasNull } = splitNull(value);
      if (!values.length) return hasNull ? `${field} IS NULL` : 'FALSE';
      const anyOf = `${field} IN (${values.map(lit).join(', ')})`;
      return hasNull ? withNull(anyOf) : anyOf;
    }
    default: {
      // notIn
      const { values, hasNull } = splitNull(value);
      if (!values.length) return hasNull ? `${field} IS NOT NULL` : 'TRUE';
      const noneOf = `${field} NOT IN (${values.map(lit).join(', ')})`;
      if (!hasNull) return withNull(noneOf);
      return nullable ? `(${noneOf} AND ${field} IS NOT NULL)` : noneOf;
    }
  }
};

/** The caller's SQL for a rule's field (on the root, a joined relation, or inside a subquery): its
 *  column, or for a joined to-one relation, the related row's key — NULL when there is no row. A
 *  date's or list's existence compiles (`IS NULL` compares no value); their VALUE, and anything
 *  Json, has no form here. */
const columnOf = (rule: Rule, walk: MapWalkResult, ctx: WhereSqlContext): string => {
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

/** A value as a SQL literal in the engine's `sql.dialect`. A string doubles `'` everywhere;
 *  MySQL's default mode also reads a backslash as an escape, so it is doubled there. */
const literal = (value: unknown, field: string, dialect: SqlDialect): string => {
  if (typeof value === 'string') {
    const quoted = value.replace(/'/g, "''");
    return `'${dialect === SqlDialect.mysql ? quoted.replace(/\\/g, '\\\\') : quoted}'`;
  }
  if (typeof value === 'number' && Number.isFinite(value)) return String(value);
  if (typeof value === 'bigint') return String(value);
  if (typeof value === 'boolean') return value ? 'TRUE' : 'FALSE';
  throw refuse(
    `the value ${value instanceof Date ? 'a Date' : JSON.stringify(value)} for '${field}'`,
  );
};
