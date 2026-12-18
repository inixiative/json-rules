import { columnCompareProblem } from '../columnCompare';
import { compileFieldLiteral } from '../compileLiteral';
import { resolveCaseInsensitive } from '../engineGlobals';
import { enumMatches } from '../enumMatch';
import { assertNotFuzzy, noCompiledForm, relationNotValue } from '../errors';
import { hasNoOperand, isExistenceTest, listMembership, lowerStrings } from '../field';
import {
  acceptsEmptyString,
  comparesText,
  isRootRequiredColumn,
  readsText,
} from '../fieldMap/shape';
import { fieldEntry, forwardFkPath } from '../fieldMap/walk';
import { isOrderedValue, orderPair, readOrderedPair, readPair, splitNull } from '../number';
import { Operator } from '../operator';
import {
  ABSENT_MATCHING_NULL_OPERATORS,
  CONTAINS_OPERATORS,
  EQUALITY_OPERATORS,
  getValueShape,
  NEGATED_OPERATORS,
  NO_VALUE_OPERATORS,
  RANGE_OPERATORS,
  SET_OPERATORS,
} from '../operatorCatalog';
import { postgresSource, readPattern } from '../pattern';
import { parseScopeRef } from '../scope';
import type { Rule } from '../types';
import { hasPath } from '../valueSource';
import { compareSql, noOperandSql, orderedSql, orNull as orNullSql, rangeSql } from './compare';
import { emptinessSql } from './emptiness';
import { type FieldSql, resolveField, resolveFieldSql } from './join';
import { buildJsonComparison } from './json';
import { offsetNumber } from './offset';
import { nextParam } from './params';
import { escapeLikePattern } from './quoting';
import { buildCondition } from './recurse';
import type { BuilderState } from './types';
import { dateConfigOf, type ResolvedRhs, resolveSource } from './valueSource';
import { walkField } from './walk';

/** A field rule as SQL; `computed` compiles a computed left-hand side (an aggregate) in the column's place. */
export const buildFieldRule = (
  rule: Rule,
  state: BuilderState,
  computed?: { lhs: string; nullable?: boolean },
): string => {
  assertNotFuzzy(rule);
  const walk = computed ? undefined : walkField(rule.field, state);
  if (!computed && walk?.kind === 'direct') {
    if (walk.entry.kind === 'object') {
      if (!isExistenceTest(rule)) throw relationNotValue(rule.field);
      const fk = forwardFkPath(walk, state.map, 'relation');
      if (fk) {
        const op = ABSENT_MATCHING_NULL_OPERATORS.includes(rule.operator)
          ? Operator.notExists
          : Operator.exists;
        return buildFieldRule({ field: fk, operator: op }, state);
      }
    } else {
      const fk = forwardFkPath(walk, state.map, 'key');
      if (fk) return buildFieldRule({ ...rule, field: fk }, state);
    }
  }
  const entry = walk?.kind === 'direct' ? walk.entry : undefined;
  const resolved: FieldSql = computed
    ? { sql: computed.lhs, shape: 'scalar' }
    : resolveField(rule.field, state);
  // A to-one relation as a field exists or not: its key is not a value to compare.
  if (resolved.shape === 'relation' && !isExistenceTest(rule)) throw relationNotValue(rule.field);
  // A column can be NULL unless the map declares a non-Json root column NOT NULL; a computed
  // left-hand side is nullable only when its computation says so (a sum coalesces to 0, an
  // average over no values is NULL).
  const isJson = resolved.shape === 'json' || resolved.shape === 'json-path';
  const rootRequired = isRootRequiredColumn(walk) && !isJson && resolved.shape !== 'list';
  const nullable = computed ? (computed.nullable ?? false) : !rootRequired;
  // A column compared with a column: an enum on either side compares exactly, natively, or not at
  // all.
  const columnPath =
    hasPath(rule) && state.map && state.currentModel
      ? (parseScopeRef(rule.path) ?? { depth: 1, path: rule.path }).path
      : null;
  if (columnPath !== null) {
    const problem = columnCompareProblem(
      entry,
      fieldEntry(columnPath, state.map, state.currentModel),
      rule.operator,
    );
    if (problem)
      throw noCompiledForm(
        'toSql',
        `Comparing '${rule.field}' with the column '${rule.path}'`,
        problem,
      );
  }
  // An enum compares against its declared values (see enumMatches).
  if (resolved.shape === 'enum' && !NO_VALUE_OPERATORS.includes(rule.operator)) {
    const operand = knownOperand(rule, state);
    const matched =
      operand !== NOT_KNOWN && entry && !hasNoOperand(rule, operand)
        ? enumMatches(rule, operand, entry, state.map)
        : null;
    if (matched) {
      const listed = `${resolved.sql}::text = ANY(${nextParam(state, matched.values)})`;
      return matched.matchesNull && nullable ? orNullSql(resolved.sql, listed) : listed;
    }
  }
  // An enum's exact comparisons read its value as text, which a string parameter matches.
  const compared: FieldSql =
    resolved.shape === 'enum' && !NO_VALUE_OPERATORS.includes(rule.operator) && columnPath === null
      ? { ...resolved, sql: `${resolved.sql}::text` }
      : resolved;
  // A Json value against an operand known now compares as JSON.
  if (isJson && !NO_VALUE_OPERATORS.includes(rule.operator)) {
    const operand = knownOperand(rule, state);
    // A Json value compares by its type, which a per-row operand doesn't fix at compile time.
    if (operand === NOT_KNOWN)
      throw new Error(
        `The Json value '${rule.field}' compares against an operand known when compiling, not one read per row.`,
      );
    return buildJsonComparison(
      rule,
      resolveFieldSql(rule.field, state, { jsonb: true }),
      operand,
      state,
    );
  }
  // check() compares a Json value as JSON, never across types; SQL would compare its text.
  const refuseJsonOperand = (operand: ResolvedRhs): void => {
    if (
      operand.type === 'column' &&
      !operand.computed &&
      (operand.shape === 'json' || operand.shape === 'json-path')
    )
      throw noCompiledForm(
        'toSql',
        `'${rule.field}' compared with a Json value read per row`,
        'SQL would compare its text',
      );
  };
  if (RANGE_OPERATORS.includes(rule.operator)) {
    const ends = resolveRange(rule, state);
    ends?.forEach(refuseJsonOperand);
    return rangeSql(
      compared.sql,
      ends,
      { negated: NEGATED_OPERATORS.includes(rule.operator), nullable },
      state,
    );
  }
  const rhs = resolveComparison(rule, state);
  refuseJsonOperand(rhs);
  // A string operator reads text; a value moved by an offset is a number or a date.
  if (
    rhs.type === 'column' &&
    getValueShape(rule.operator, 'field') === 'string' &&
    !readsText(resolved.shape) &&
    resolved.shape !== 'list'
  )
    throw noCompiledForm('toSql', `'${rule.operator}' on '${rule.field}'`, 'it is not text');
  if (rhs.type === 'column' && rhs.computed && resolved.shape === 'text' && !computed)
    throw noCompiledForm(
      'toSql',
      `'${rule.field}' against a value moved by an offset`,
      'an offset moves a number or a date',
    );
  const field = compared.sql;
  const ordered = orderedSql(rule.operator, 'field');
  if (ordered) return compareSql(field, ordered.symbol, rhs, { negated: false, nullable }, state);
  // Nothing to compare against (see hasNoOperand): no row, or the NULL fields for a negation.
  if (rhs.type === 'value' && hasNoOperand(rule, rhs.value))
    return noOperandSql(field, { negated: NEGATED_OPERATORS.includes(rule.operator), nullable });
  const arithmetic = rhs.type === 'column' && rhs.computed === true;
  const lower =
    resolveCaseInsensitive(rule.caseInsensitive) &&
    (rhs.type === 'column'
      ? !arithmetic && readsText(resolved.shape) && readsText(rhs.shape)
      : comparesText(resolved.shape, rhs.value));
  const lc = (expr: string): string => (lower ? `LOWER(${expr})` : expr);
  const lowered = (values: unknown[]): unknown => (lower ? lowerStrings(values) : values);
  // Lowercase compile-time constant string params in JS (matching `in`/`notIn`), so Postgres sees a
  // bare param on the RHS (e.g. `LOWER("col") LIKE $1`) and can use functional B-tree prefix indexes.
  const textParam = (v: unknown): string =>
    nextParam(state, lower && typeof v === 'string' ? v.toLowerCase() : v);

  // A member read per row: a NULL one is nothing to look for, so only a NULL list is without it.
  // Postgres matches it only against a list of its own type: a text member in a String list.
  if (
    resolved.shape === 'list' &&
    rhs.type === 'column' &&
    CONTAINS_OPERATORS.includes(rule.operator)
  ) {
    if (entry?.type !== 'String' || !readsText(rhs.shape))
      throw noCompiledForm(
        'toSql',
        `'${rule.operator}' on the list '${rule.field}' with a member read per row ('${rule.path}')`,
        "Postgres matches a member of the list's own type only",
      );
    const has = resolveCaseInsensitive(rule.caseInsensitive)
      ? `EXISTS (SELECT 1 FROM unnest(${field}) AS e WHERE LOWER(e) = LOWER(${rhs.sql}))`
      : `array_position(${field}, ${rhs.sql}) IS NOT NULL`;
    if (rule.operator === Operator.contains) return `(${rhs.sql} IS NOT NULL AND ${has})`;
    return `(${field} IS NULL OR (${rhs.sql} IS NOT NULL AND NOT ${has}))`;
  }

  // A scalar list contains a member, as check() reads a list; NULL elements and a NULL list
  // contain nothing. Case-insensitively, its members compare lowered.
  if (resolved.shape === 'list' && rhs.type === 'value') {
    const listLower =
      resolveCaseInsensitive(rule.caseInsensitive) && comparesText('text', rhs.value);
    if (CONTAINS_OPERATORS.includes(rule.operator)) {
      if (listLower) {
        const member = nextParam(
          state,
          typeof rhs.value === 'string' ? rhs.value.toLowerCase() : rhs.value,
        );
        const has = `EXISTS (SELECT 1 FROM unnest(${field}) AS e WHERE LOWER(e) = ${member})`;
        return rule.operator === Operator.contains ? has : `NOT ${has}`;
      }
      if (entry?.kind !== 'enum') {
        const memberArr = nextParam(state, [rhs.value]);
        const has = `${field} @> ${memberArr}`;
        if (rule.operator === Operator.contains) return has;
        return isRootRequiredColumn(walk) ? `NOT (${has})` : orNullSql(field, `NOT (${has})`);
      }
      const member = nextParam(state, rhs.value);
      const has = `array_position(${field}, ${member}) IS NOT NULL`;
      return rule.operator === Operator.contains ? has : `NOT ${has}`;
    }
    if (SET_OPERATORS.includes(rule.operator) && Array.isArray(rhs.value))
      return buildCondition(listMembership(rule, rhs.value), state);
    if (withShapeString(rule.operator))
      throw new Error(
        `'${rule.operator}' does not apply to the list '${rule.field}'; test its members with contains.`,
      );
    if (listLower && EQUALITY_OPERATORS.includes(rule.operator) && Array.isArray(rhs.value)) {
      const loweredList = nextParam(state, lowerStrings(rhs.value));
      const same = `(${field} IS NOT NULL AND ARRAY(SELECT LOWER(e) FROM unnest(${field}) AS e) = ${loweredList})`;
      return rule.operator === Operator.equals ? same : orNullSql(field, `NOT ${same}`);
    }
  }

  // Extract both variants up front so TypeScript doesn't need to narrow inside each case
  const rhsVal = rhs.type === 'value' ? rhs.value : undefined;
  const rhsCol = rhs.type === 'column' ? rhs.sql : undefined;

  // A set, a pattern or a substring is bound when compiling (a substring escaped into a LIKE
  // pattern); one read per row has no SQL form.
  if (
    rhsCol !== undefined &&
    (SET_OPERATORS.includes(rule.operator) ||
      ['pattern', 'string'].includes(getValueShape(rule.operator, 'field')))
  )
    throw noCompiledForm(
      'toSql',
      `'${rule.operator}' against an operand read per row ('${rule.path}')`,
    );

  // Every negation carries the NULL rows explicitly (see ./compare).
  const orNull = (expr: string): string => (nullable ? orNullSql(field, expr) : expr);
  let rhsWalk = columnPath === null ? undefined : walkField(columnPath, state);
  const rhsFk = forwardFkPath(rhsWalk, state.map, 'key');
  if (rhsFk) rhsWalk = walkField(rhsFk, state);
  const rhsNullable = columnPath === null || !isRootRequiredColumn(rhsWalk);
  const bothRequired = !nullable && !rhsNullable;

  switch (rule.operator) {
    case Operator.equals:
      if (arithmetic) return `${field} = ${rhsCol}`;
      if (rhsCol !== undefined) {
        const op = bothRequired ? '=' : 'IS NOT DISTINCT FROM';
        return `${lc(field)} ${op} ${lc(rhsCol)}`;
      }
      if (rhsVal === null) return `${field} IS NULL`;
      return `${lc(field)} = ${textParam(rhsVal)}`;

    case Operator.notEquals:
      if (arithmetic) return orNull(`${field} <> ${rhsCol}`);
      if (rhsCol !== undefined) {
        const op = bothRequired ? '<>' : 'IS DISTINCT FROM';
        return `${lc(field)} ${op} ${lc(rhsCol)}`;
      }
      if (rhsVal === null) return `${field} IS NOT NULL`;
      return orNull(`${lc(field)} <> ${textParam(rhsVal)}`);

    case Operator.in: {
      const { values, hasNull } = splitNull(rhsVal);
      if (!values.length) return hasNull ? `${field} IS NULL` : 'FALSE';
      const anyOf = `${lc(field)} = ANY(${nextParam(state, lowered(values))})`;
      return hasNull ? orNull(anyOf) : anyOf;
    }

    case Operator.notIn: {
      const { values, hasNull } = splitNull(rhsVal);
      if (!values.length) return hasNull ? `${field} IS NOT NULL` : 'TRUE';
      const noneOf = `${lc(field)} <> ALL(${nextParam(state, lowered(values))})`;
      if (!hasNull) return orNull(noneOf);
      return nullable ? `(${noneOf} AND ${field} IS NOT NULL)` : noneOf;
    }

    case Operator.contains:
      return `${lc(field)} LIKE ${textParam(`%${escapeLikePattern(String(rhsVal))}%`)}`;

    case Operator.notContains:
      return orNull(`${lc(field)} NOT LIKE ${textParam(`%${escapeLikePattern(String(rhsVal))}%`)}`);

    case Operator.startsWith:
      return `${lc(field)} LIKE ${textParam(`${escapeLikePattern(String(rhsVal))}%`)}`;

    case Operator.endsWith:
      return `${lc(field)} LIKE ${textParam(`%${escapeLikePattern(String(rhsVal))}`)}`;

    case Operator.notStartsWith:
      return orNull(`${lc(field)} NOT LIKE ${textParam(`${escapeLikePattern(String(rhsVal))}%`)}`);

    case Operator.notEndsWith:
      return orNull(`${lc(field)} NOT LIKE ${textParam(`%${escapeLikePattern(String(rhsVal))}`)}`);

    case Operator.matches:
      return sqlMatch(field, rhsVal, false, state);

    case Operator.notMatches:
      return orNull(sqlMatch(field, rhsVal, true, state));

    case Operator.isEmpty:
    case Operator.notEmpty:
      return emptinessSql(
        rule.field,
        resolved,
        {
          empty: rule.operator === Operator.isEmpty,
          emptyString: acceptsEmptyString(rule.coerceType, entry),
        },
        state,
      );

    case Operator.exists:
      return `${field} IS NOT NULL`;

    case Operator.notExists:
      return `${field} IS NULL`;

    default:
      throw new Error(`Unknown operator: ${(rule as Rule).operator}`);
  }
};

/** The comparison operand: the rule's value source, coerced to the field, moved by its offset. */
const resolveComparison = (rule: Rule, state: BuilderState): ResolvedRhs => {
  if (NO_VALUE_OPERATORS.includes(rule.operator)) return { type: 'value', value: undefined };
  const rhs = coerce(rule, resolveSource(rule, state), state);
  return rule.offset === undefined ? rhs : offsetNumber(rhs, rule.offset, state);
};

const coerce = (rule: Rule, rhs: ResolvedRhs, state: BuilderState): ResolvedRhs =>
  rhs.type === 'column'
    ? rhs
    : {
        type: 'value',
        value: compileFieldLiteral(
          rule,
          rhs.value,
          walkField(rule.field, state),
          'toSql',
          () => dateConfigOf(state).timeZone,
        ),
      };

/** A range's two ends, sorted, each moved by the offset; null when the range reads nothing. */
const resolveRange = (rule: Rule, state: BuilderState): [ResolvedRhs, ResolvedRhs] | null => {
  const rhs = coerce(rule, resolveSource(rule, state), state);
  const range = rhs.type === 'value' ? rhs.value : undefined;
  if (range === null || range === undefined) return null;
  // A missing end matches nothing (see rangeSql); a present one must order.
  const ends = readPair(range, rule.operator);
  if (ends.some((end) => end != null && !isOrderedValue(end)))
    readOrderedPair(range, rule.operator);
  return orderPair(ends).map((value) => {
    const end: ResolvedRhs = { type: 'value', value };
    return rule.offset === undefined ? end : offsetNumber(end, rule.offset, state);
  }) as [ResolvedRhs, ResolvedRhs];
};

/** A pattern as Postgres reads it: its source, and `~*` / `!~*` when case-insensitive. */
const sqlMatch = (field: string, value: unknown, negated: boolean, state: BuilderState): string => {
  if (typeof value !== 'string' && !(value instanceof RegExp))
    throw new Error('matches requires a string or RegExp pattern');
  const { source, caseInsensitive } = readPattern(value);
  return `${field} ${negated ? '!' : ''}~${caseInsensitive ? '*' : ''} ${nextParam(state, postgresSource(source))}`;
};

const NOT_KNOWN = Symbol('not known');

/** A comparison's operand when it is known now — a value, or a range of two values, moved by
 *  a known offset — or NOT_KNOWN when it is read per row. */
const knownOperand = (rule: Rule, state: BuilderState): unknown => {
  if (RANGE_OPERATORS.includes(rule.operator)) {
    const ends = resolveRange(rule, state);
    if (!ends) return null;
    return ends.every((end) => end.type === 'value')
      ? ends.map((end) => (end as { value: unknown }).value)
      : NOT_KNOWN;
  }
  const rhs = resolveComparison(rule, state);
  return rhs.type === 'value' ? rhs.value : NOT_KNOWN;
};

/** A string operator other than containment: a list has no prefix or suffix. */
const withShapeString = (operator: string): boolean =>
  getValueShape(operator, 'field') === 'string' && !CONTAINS_OPERATORS.includes(operator);
