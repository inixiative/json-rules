import { compileFieldLiteral } from '../compileLiteral';
import {
  engineGlobals,
  type PrismaProvider,
  resolveCaseInsensitive,
  supportsQueryMode,
} from '../engineGlobals';
import { enumMatches } from '../enumMatch';
import {
  assertNotFuzzy,
  assertOrderableOperand,
  noCompiledForm,
  pastScalarError,
  relationNotValue,
  toManyHopError,
} from '../errors';
import { hasNoOperand, isExistenceTest, listMembership } from '../field';
import {
  acceptsEmptyString,
  comparesText,
  type FieldShape,
  ruleShapeOfWalk,
} from '../fieldMap/shape';
import type { FieldMapEntry, LensFieldMap } from '../fieldMap/types';
import { type MapWalkResult, optionalToOneHops, toManyHop, walkWith } from '../fieldMap/walk';
import { orderPair, readPair, splitNull } from '../number';
import { Operator } from '../operator';
import {
  ABSENT_MATCHING_NULL_OPERATORS,
  COMPLEMENT_OPERATORS,
  comparatorOf,
  EQUALITY_OPERATORS,
  NEGATED_OPERATORS,
  NEGATED_RANGE_OPERATORS,
  NEGATED_STRING_OPERATORS,
  ORDERED_OPERATORS,
  SET_OPERATORS,
} from '../operatorCatalog';
import { escapeLikePattern } from '../toSql/quoting';
import type { Rule } from '../types';
import { hasPath } from '../valueSource';
import { prismaAnyNull } from './anyNull';
import { columnCompare, columnCompareError, isNestedScope, isStepScope } from './columnRef';
import { andWhere, matchAll, matchNothing, notLeaf, orWhere, overFetch } from './logical';
import { offsetNumber } from './offset';
import { buildCondition } from './recurse';
import type { PrismaWhere, ToPrismaOptions } from './types';
import { buildNestedFilter } from './utils';
import { dateConfigOf, readSource } from './valueSource';

const isJson = (shape: FieldShape): boolean => shape === 'json' || shape === 'json-path';

/** The filter value that matches a field's NULL: on Json, Prisma's AnyNull — a DB NULL, a JSON
 *  null, and an absent path all read as null in check(). */
const nullOf = (shape: FieldShape): unknown => {
  if (!isJson(shape)) return null;
  return prismaAnyNull();
};

/** Each optional to-one hop on the path NULL: `{ rel: { col: { equals: null } } }` requires the
 *  relation to exist, so a row without it needs its own arm. */
export const hopArms = (
  field: string,
  options?: ToPrismaOptions,
  walk?: MapWalkResult,
): PrismaWhere[] => {
  if (!options?.map || !options?.model) return [];
  const resolvedWalk = walk ?? walkWith(field, options.map as LensFieldMap, options.model);
  if (!resolvedWalk || resolvedWalk.hops.length === 0) return [];
  return optionalToOneHops(resolvedWalk).map((hop) => buildNestedFilter(hop, { is: null }));
};

/**
 * The arms that make a negation match the rows where the path is ABSENT — what check() reads as
 * null: the leaf NULL where the map licenses it (a nullable column, a Json path, a scalar list;
 * an `equals: null` arm on a NOT NULL column is a Prisma validation error), and each optional
 * to-one hop NULL.
 */
export const absentArms = (
  rule: Pick<Rule, 'field' | 'coerceType'>,
  options?: ToPrismaOptions,
  walk?: MapWalkResult,
): PrismaWhere[] => {
  const resolvedWalk =
    walk ?? walkWith(rule.field, options?.map as LensFieldMap | undefined, options?.model);
  const shape = ruleShapeOfWalk(resolvedWalk, rule.coerceType);
  const entry = resolvedWalk?.kind === 'direct' ? resolvedWalk.entry : undefined;
  const nullable = isJson(shape) || shape === 'list' || entry?.isRequired === false;
  const hops = hopArms(rule.field, options, resolvedWalk);
  if (!nullable) return hops;
  return [
    buildMapAwareFilter(rule.field, { equals: nullOf(shape) }, options, resolvedWalk),
    ...hops,
  ];
};

/** An equality filter. Prisma compiles an insensitive one to ILIKE and passes %, _ and backslash
 *  through: escape them, so the value matches only itself. On Json it matches the JSON text, which
 *  escapes quotes and control characters and doubles any escape, so a value holding one of those,
 *  or a % or _, has no Prisma form. */
const equalityFilter = (
  key: 'equals' | 'not',
  value: unknown,
  mode: { mode?: 'insensitive' },
  shape: FieldShape,
): PrismaWhere => {
  if (mode.mode && isJson(shape) && Array.isArray(value))
    throw noCompiledForm(
      'toPrisma',
      `A case-insensitive comparison of a Json value with the list ${JSON.stringify(value)}`,
    );
  if (!mode.mode || typeof value !== 'string') return { [key]: value, ...mode };
  if (!isJson(shape)) return { [key]: escapeLikePattern(value), ...mode };
  // biome-ignore lint/suspicious/noControlCharactersInRegex: JSON text escapes them.
  if (/[%_\\"\u0000-\u001f]/.test(value))
    throw noCompiledForm(
      'toPrisma',
      `A case-insensitive equality on Json against '${value}'`,
      `Prisma matches the JSON text, where %, _, a backslash, a quote or a control character doesn't read as itself`,
    );
  return { [key]: value, ...mode };
};

/**
 * `mode: 'insensitive'` when the rule is case-insensitive and compares text: a String column, or a
 * string (or strings) against Json or an undeclared field — and only where the connector accepts
 * QueryMode (MySQL/SQLite are case-insensitive by collation and reject it).
 */
const queryMode = (
  rule: Rule,
  options: ToPrismaOptions | undefined,
  shape: FieldShape,
  value: unknown,
): { mode?: 'insensitive' } => {
  const provider = (options?.datasource?.provider ??
    engineGlobals.get('prismaOptions.datasource.provider')) as PrismaProvider;
  return resolveCaseInsensitive(rule.caseInsensitive) &&
    supportsQueryMode(provider) &&
    comparesText(shape, value)
    ? { mode: 'insensitive' }
    : {};
};

/** The non-null values that read as empty, as filters: `''`, and `[]` on a list or Json. */
const emptyValues = (shape: FieldShape, emptyString: boolean): Record<string, unknown>[] => {
  if (shape === 'list') return [{ isEmpty: true }];
  const values: Record<string, unknown>[] = emptyString ? [{ equals: '' }] : [];
  return isJson(shape) ? [...values, { equals: [] }] : values;
};

const notEmpty = (empty: Record<string, unknown>): Record<string, unknown> =>
  'isEmpty' in empty ? { isEmpty: false } : { not: empty.equals };

/**
 * Whether a field is empty — null (or absent through an optional relation), '', or an empty list
 * or Json array, as check() reads it — or, with `empty` false, not. One form for the emptiness
 * operators and the array ones.
 */
export const emptinessWhere = (
  field: string,
  shape: FieldShape,
  empty: boolean,
  emptyString: boolean,
  options?: ToPrismaOptions,
  walk?: MapWalkResult,
): PrismaWhere => {
  const at = (filter: unknown) => buildMapAwareFilter(field, filter, options, walk);
  const values = emptyValues(shape, emptyString);
  if (empty)
    return orWhere([
      at({ equals: nullOf(shape) }),
      ...hopArms(field, options, walk),
      ...values.map((value) => at(value)),
    ]);
  // A list has no `not`; `isEmpty: false` is NULL — so false — for a NULL list.
  return andWhere([
    ...(shape === 'list' ? [] : [at({ not: nullOf(shape) })]),
    ...values.map((value) => at(notEmpty(value))),
  ]);
};

/** A to-one relation as a field: it exists or it doesn't. */
const buildRelationRule = (
  rule: Rule,
  options?: ToPrismaOptions,
  walk?: MapWalkResult,
): PrismaWhere => {
  if (!isExistenceTest(rule)) throw relationNotValue(rule.field);
  const at = (filter: unknown) => buildMapAwareFilter(rule.field, filter, options, walk);
  // `is: {}` holds where the relation (and every hop above it) is there, required or not;
  // Prisma takes no `null` on a required relation's filter.
  const present = at({ is: {} });
  return ABSENT_MATCHING_NULL_OPERATORS.includes(rule.operator) ? notLeaf(present) : present;
};

const MATCH_ALL = matchAll();

// Where a required, non-Json column holds a value: wherever the row it sits on is there.
const requiredPresence = (
  rule: Rule,
  shape: FieldShape,
  entry: FieldMapEntry | undefined,
  options?: ToPrismaOptions,
): PrismaWhere | null => {
  if (shape === 'list' || isJson(shape) || entry?.isRequired !== true) return null;
  const dot = rule.field.lastIndexOf('.');
  return dot !== -1
    ? buildMapAwareFilter(rule.field.slice(0, dot), { is: {} }, options)
    : MATCH_ALL;
};

export const buildFieldRule = (
  rule: Rule,
  options?: ToPrismaOptions,
  walk?: MapWalkResult,
): PrismaWhere => {
  const map = options?.map as LensFieldMap | undefined;
  const resolvedWalk = walk ?? walkWith(rule.field, map, options?.model);
  const at = (filter: unknown) => buildMapAwareFilter(rule.field, filter, options, resolvedWalk);
  const shape = ruleShapeOfWalk(resolvedWalk, rule.coerceType);
  const entry = resolvedWalk?.kind === 'direct' ? resolvedWalk.entry : undefined;
  const arms = () => absentArms(rule, options, resolvedWalk);

  if (shape === 'relation') return buildRelationRule(rule, options, resolvedWalk);

  // A required column (not Json, which can hold JSON null) is null only where the row it sits on
  // is missing, and Prisma takes no `null` on it: an existence test asks whether that row is there.
  const presenceOfRequired = () => requiredPresence(rule, shape, entry, options);
  const byPresence = (operator: string): PrismaWhere | null => {
    const present = presenceOfRequired();
    if (!present) return null;
    const missing = present === MATCH_ALL ? matchNothing() : notLeaf(present);
    return ABSENT_MATCHING_NULL_OPERATORS.includes(operator) ? missing : present;
  };
  if (isExistenceTest(rule)) {
    const present = presenceOfRequired();
    if (present) {
      const missing = present === MATCH_ALL ? matchNothing() : notLeaf(present);
      const emptyString = acceptsEmptyString(rule.coerceType, entry);
      const empties = emptyValues(shape, emptyString);
      if (rule.operator === Operator.isEmpty) return orWhere([missing, ...empties.map(at)]);
      if (rule.operator === Operator.notEmpty)
        return andWhere([present, ...empties.map((value) => at(notEmpty(value)))]);
      return ABSENT_MATCHING_NULL_OPERATORS.includes(rule.operator) ? missing : present;
    }
  }

  switch (rule.operator) {
    // A list filter has no `not`: its complements negate `equals` at the WHERE level.
    case Operator.exists:
    case Operator.notExists: {
      if (rule.operator === Operator.exists)
        return shape === 'list' ? notLeaf(at({ equals: null })) : at({ not: nullOf(shape) });
      const absent = arms();
      return absent.length ? orWhere(absent) : at({ equals: nullOf(shape) });
    }
    // The emptiness operators OR / AND at the WHERE level: Prisma rejects a mixed null + string
    // list in `in` / `notIn`. isEmpty carries the leaf null arm unconditionally — it is the
    // operator.
    case Operator.isEmpty:
    case Operator.notEmpty:
      return emptinessWhere(
        rule.field,
        shape,
        rule.operator === Operator.isEmpty,
        acceptsEmptyString(rule.coerceType, entry),
        options,
        resolvedWalk,
      );
  }

  // A column compared with a column: a Prisma field reference, NULL rows kept on a negation.
  if (hasPath(rule)) {
    const compare = columnCompare(
      rule,
      map,
      options?.model,
      isNestedScope(options),
      isStepScope(options),
    );
    if ('problem' in compare) throw columnCompareError(rule.path, compare.problem);
    const filter = at({ [compare.key]: compare.ref });
    // Equality compares as IS NOT DISTINCT FROM, as check() and toSql do: two NULLs are equal, a
    // NULL and a value are not; an ordered comparison with a NULL holds for no row.
    const isNull = (path: string, colEntry: FieldMapEntry) =>
      colEntry.isRequired === false ? buildMapAwareFilter(path, { equals: null }, options) : null;
    const isSet = (path: string, colEntry: FieldMapEntry) =>
      colEntry.isRequired === false ? buildMapAwareFilter(path, { not: null }, options) : MATCH_ALL;
    const fieldNull = isNull(rule.field, compare.field);
    const columnNull = isNull(compare.columnPath, compare.column);
    if (rule.operator === Operator.equals)
      return fieldNull && columnNull
        ? orWhere([filter, andWhere([fieldNull, columnNull])])
        : filter;
    if (rule.operator === Operator.notEquals)
      return orWhere([
        notLeaf(filter),
        ...(fieldNull ? [andWhere([fieldNull, isSet(compare.columnPath, compare.column)])] : []),
        ...(columnNull ? [andWhere([isSet(rule.field, compare.field), columnNull])] : []),
      ]);
    return filter;
  }

  // Nothing to compare against (see hasNoOperand): no row matches; a negation keeps the absent
  // rows only.
  const value = resolveRuleValue(rule, options, resolvedWalk);
  if (hasNoOperand(rule, value))
    return orWhere(NEGATED_OPERATORS.includes(rule.operator) ? arms() : []);
  // A null read from a bind or a path is the same test as a literal one.
  if (value === null && EQUALITY_OPERATORS.includes(rule.operator)) {
    const where = byPresence(rule.operator);
    if (where) return where;
  }

  if (shape === 'list' && SET_OPERATORS.includes(rule.operator) && Array.isArray(value))
    return buildCondition(listMembership(rule, value), options);
  // Prisma's list filters take no null element.
  if (shape === 'list' && Array.isArray(value) && value.includes(null))
    throw noCompiledForm('toPrisma', `A list holding null in '${rule.field}'`);

  // Prisma's list filters have no case-insensitive mode.
  if (
    shape === 'list' &&
    resolveCaseInsensitive(rule.caseInsensitive) &&
    comparesText('text', value)
  )
    throw noCompiledForm('toPrisma', `A case-insensitive comparison on the list '${rule.field}'`);

  // An enum compares against its declared values (see enumMatches).
  const enumEntry = shape === 'enum' ? entry : undefined;
  const matched = enumEntry ? enumMatches(rule, value, enumEntry, map) : null;
  if (matched) {
    const listed = at({ in: matched.values });
    return matched.matchesNull ? orWhere([listed, ...arms()]) : listed;
  }

  // Prisma's `not` / `notIn` compile to SQL `<>` / `NOT IN`, which drop NULL rows under
  // three-valued logic; a negation is the complement of its positive form in check(), so it
  // carries the absent arms.
  if (SET_OPERATORS.includes(rule.operator)) {
    const { values, hasNull } = splitNull(value);
    // Json and Boolean filters have no `in` in Prisma: expand to one `equals`/`not` per value.
    const ci = queryMode(rule, options, shape, values);
    const isBoolean =
      (entry?.kind === 'scalar' && entry.type === 'Boolean') ||
      (!entry && values.length > 0 && values.every((v) => typeof v === 'boolean'));
    const listed =
      isJson(shape) || isBoolean
        ? rule.operator === Operator.in
          ? orWhere(values.map((v) => at(equalityFilter('equals', v, ci, shape))))
          : andWhere(values.map((v) => at(equalityFilter('not', v, ci, shape))))
        : at({ [rule.operator]: values, ...ci });
    if (rule.operator === Operator.in) return hasNull ? orWhere([listed, ...arms()]) : listed;
    return hasNull
      ? andWhere([listed, presenceOfRequired() ?? at({ not: nullOf(shape) })])
      : orWhere([listed, ...arms()]);
  }

  // A string operator's positive form; a Json value contains a string's substring, or a
  // member of an array.
  const positive = (operator: string): PrismaWhere => {
    if (!isJson(shape) || operator !== Operator.contains)
      return at(
        comparisonFilterWithValue(
          operator === rule.operator ? rule : { ...rule, operator: operator as Operator },
          options,
          shape,
          value,
        ),
      );
    const member = at({ array_contains: [jsonMember(rule, value, options, shape)] });
    return typeof value === 'string'
      ? orWhere([
          at(
            comparisonFilterWithValue(
              operator === rule.operator ? rule : { ...rule, operator: operator as Operator },
              options,
              shape,
              value,
            ),
          ),
          member,
        ])
      : member;
  };
  if (rule.operator === Operator.contains) return positive(Operator.contains);

  // A negated string operator or range negates its positive form at the WHERE level: no field
  // filter carries it on Json or a list. Prisma's Json filters can't test a value's type — the
  // positive is NULL for the other types — so on Json the complement, which keeps them, has no
  // form.
  const complemented = NEGATED_STRING_OPERATORS.includes(rule.operator)
    ? COMPLEMENT_OPERATORS[rule.operator]
    : NEGATED_RANGE_OPERATORS.includes(rule.operator)
      ? Operator.between
      : undefined;
  if (complemented) {
    if (isJson(shape))
      throw noCompiledForm(
        'toPrisma',
        `'${rule.operator}' on the Json value '${rule.field}'`,
        `it keeps values of other types`,
      );
    return orWhere([notLeaf(positive(complemented)), ...arms()]);
  }

  const filter = at(comparisonFilterWithValue(rule, options, shape, value));
  // `equals null` is the is-null sentinel: a path through an absent relation is null too.
  if (rule.operator === Operator.equals && value === null)
    return orWhere([filter, ...hopArms(rule.field, options, resolvedWalk)]);
  if (rule.operator === Operator.notEquals && shape === 'list')
    return value === null
      ? notLeaf(at({ equals: null }))
      : orWhere([notLeaf(at({ equals: value })), ...arms()]);
  return rule.operator === Operator.notEquals && value !== null
    ? orWhere([filter, ...arms()])
    : filter;
};

/** The comparison value: the rule's value source, coerced to the field, moved by its offset. */
const resolveRuleValue = (rule: Rule, options?: ToPrismaOptions, walk?: MapWalkResult): unknown => {
  const value = compileFieldLiteral(
    rule,
    readSource(rule),
    walk ?? walkWith(rule.field, options?.map as LensFieldMap | undefined, options?.model),
    'toPrisma',
    () => dateConfigOf(options).timeZone,
  );
  return rule.offset === undefined ? value : offsetNumber(value, rule.offset);
};

const comparisonFilterWithValue = (
  rule: Rule,
  options: ToPrismaOptions | undefined,
  shape: FieldShape,
  value: unknown,
): unknown => {
  assertNotFuzzy(rule);
  const ci = (v: unknown) => queryMode(rule, options, shape, v);
  // String matching on Json is `string_*`; containment on a list is `has`.
  const match = (op: 'contains' | 'startsWith' | 'endsWith') => {
    if (shape === 'list') {
      if (op !== 'contains')
        throw new Error(`Operator '${op}' does not apply to the list '${rule.field}'.`);
      return { has: value };
    }
    const key = isJson(shape) ? JSON_MATCH[op] : op;
    // Prisma matches with LIKE and passes % and _ through: escape them, as toSql does.
    const literal = typeof value === 'string' ? escapeLikePattern(value) : value;
    return { [key]: literal, ...ci(value) };
  };

  assertOrderableOperand(rule.operator, value);
  const comparator = comparatorOf(rule.operator, 'field');
  if (comparator && ORDERED_OPERATORS.includes(rule.operator)) return { [comparator]: value };

  switch (rule.operator) {
    case Operator.equals: {
      const v = value ?? nullOf(shape);
      return equalityFilter('equals', v, ci(v), shape);
    }
    case Operator.notEquals: {
      const v = value ?? nullOf(shape);
      return equalityFilter('not', v, ci(v), shape);
    }
    // A field's set membership is built by buildFieldRule; an aggregate's `having` takes it here.
    case Operator.in:
    case Operator.notIn:
      return { [rule.operator]: value };
    case Operator.contains:
      return match('contains');
    case Operator.startsWith:
      return match('startsWith');
    case Operator.endsWith:
      return match('endsWith');
    case Operator.matches:
    case Operator.notMatches:
      throw noCompiledForm('toPrisma', `'${rule.operator}'`, 'Prisma has no pattern filter');
    // The POSITIVE range for both: `buildFieldRule` negates the whole clause for notBetween,
    // because a field filter cannot carry a two-sided negation.
    case Operator.between:
    case Operator.notBetween: {
      const [min, max] = orderPair(readPair(value, rule.operator));
      return { gte: min, lte: max };
    }
    default:
      // Negated string operators / emptiness / existence are built at the WHERE level.
      throw new Error(`Operator '${rule.operator}' is built by buildFieldRule`);
  }
};

/** A leaf's comparison as a Prisma field filter, in the form its field's shape takes (a negated
 *  range is its positive form; the caller negates the clause). */
export const comparisonFilter = (rule: Rule, options?: ToPrismaOptions): unknown => {
  const walk = walkWith(rule.field, options?.map as LensFieldMap | undefined, options?.model);
  return comparisonFilterWithValue(
    rule,
    options,
    ruleShapeOfWalk(walk, rule.coerceType),
    resolveRuleValue(rule, options, walk),
  );
};

/** A Json array member Prisma can match exactly: `array_contains` reads an object or a list
 *  partially (its fields / members contained), unlike check()'s equal member, and compares a
 *  string case-sensitively. */
const jsonMember = (
  rule: Rule,
  value: unknown,
  options: ToPrismaOptions | undefined,
  shape: FieldShape,
): unknown => {
  if (typeof value === 'object' && value !== null)
    throw new Error(
      `Membership of an object or a list in the Json array '${rule.field}' has no exact Prisma form; use toSql() or check().`,
    );
  if (queryMode(rule, options, shape, value).mode)
    throw noCompiledForm('toPrisma', `A case-insensitive member of the Json array '${rule.field}'`);
  return value;
};

const JSON_MATCH = {
  contains: 'string_contains',
  startsWith: 'string_starts_with',
  endsWith: 'string_ends_with',
} as const;

/**
 * Build the Prisma WHERE for a leaf filter on `field`, map-aware when a map+model is available —
 * the one place every toPrisma leaf (field, date, array) nests its filter.
 * - JSON field mid-path → Prisma JSON path syntax: { metadata: { path: ['theme'], equals: 'dark' } }
 * - All other paths → standard nested relation filter
 */
export const buildMapAwareFilter = (
  field: string,
  filter: unknown,
  options?: ToPrismaOptions,
  walk?: MapWalkResult,
): PrismaWhere => {
  if (!options?.map || !options?.model) {
    return buildNestedFilter(field, filter);
  }

  const walkResult = walk ?? walkWith(field, options.map as LensFieldMap, options.model);
  if (!walkResult) return buildNestedFilter(field, filter);
  const toMany = toManyHop(walkResult.hops);
  if (toMany) throw toManyHopError(field, toMany);

  switch (walkResult.kind) {
    case 'fallback':
    case 'direct':
      return buildNestedFilter(field, filter);

    case 'bridge':
      return overFetch();

    case 'past-scalar':
      throw pastScalarError(field, walkResult.column);

    case 'json-path': {
      // Merge the json path array into the leaf filter, then nest normally
      const jsonFilter = { path: walkResult.jsonPath, ...(filter as object) };
      const fieldUpToJson = field.split('.').slice(0, walkResult.stopIndex).join('.');
      return buildNestedFilter(fieldUpToJson, jsonFilter);
    }
  }
};
