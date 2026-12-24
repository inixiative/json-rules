import { compileFieldLiteral } from '../compileLiteral';
import { prismaProvider, resolveCaseInsensitive, supportsQueryMode } from '../engineGlobals';
import { assertNotFuzzy, assertOrderableOperand, noCompiledForm } from '../errors';
import {
  comparesText,
  type FieldShape,
  isJsonShape,
  isWholeJsonShape,
  ruleShapeOfWalk,
} from '../fieldMap/shape';
import { orderPair, readPair } from '../number';
import { Operator } from '../operator';
import { comparatorOf, ORDERED_OPERATORS } from '../operatorCatalog';
import { escapeLikePattern } from '../toSql/quoting';
import type { Rule } from '../types';
import { nullOf } from './mapFilter';
import { offsetNumber } from './offset';
import type { PrismaWhere, ToPrismaOptions } from './types';
import { dateConfigOf, readSource } from './valueSource';
import { walkField } from './walk';

const JSON_MATCH = {
  contains: 'string_contains',
  startsWith: 'string_starts_with',
  endsWith: 'string_ends_with',
} as const;

/** An equality filter. Prisma compiles an insensitive one to ILIKE and passes %, _ and backslash
 *  through: escape them, so the value matches only itself. On Json it matches the JSON text, which
 *  escapes quotes and control characters and doubles any escape, so a value holding one of those,
 *  or a % or _, has no Prisma form. */
export const equalityFilter = (
  key: 'equals' | 'not',
  value: unknown,
  mode: { mode?: 'insensitive' },
  shape: FieldShape,
  options: ToPrismaOptions | undefined,
): PrismaWhere => {
  // why: Prisma adds "holds a number" to a Json range and not to `equals`, and Postgres uses an index
  // over the numbers only where the query says so.
  if (key === 'equals' && shape === 'json-scalar' && typeof value === 'number') {
    const provider = prismaProvider(options?.datasource?.provider);
    if (provider === 'postgresql' || provider === 'cockroachdb') return { gte: value, lte: value };
  }
  if (mode.mode && isJsonShape(shape) && Array.isArray(value)) {
    throw noCompiledForm(
      'toPrisma',
      `A case-insensitive comparison of a Json value with the list ${JSON.stringify(value)}`,
    );
  }
  if (!mode.mode || typeof value !== 'string') return { [key]: value, ...mode };
  if (!isJsonShape(shape)) return { [key]: escapeLikePattern(value), ...mode };
  // biome-ignore lint/suspicious/noControlCharactersInRegex: JSON text escapes them.
  if (/[%_\\"\u0000-\u001f]/.test(value)) {
    throw noCompiledForm(
      'toPrisma',
      `A case-insensitive equality on Json against '${value}'`,
      `Prisma matches the JSON text, where %, _, a backslash, a quote or a control character doesn't read as itself`,
    );
  }
  return { [key]: value, ...mode };
};

// why: without a path Prisma matches a whole Json column's text, quotes included: `"Payroll"`
// doesn't start with `Pay`. At its root path it reads the string itself.
const jsonRoot = (options: ToPrismaOptions | undefined): string | string[] => {
  const provider = prismaProvider(options?.datasource?.provider);
  return provider === 'mysql' || provider === 'sqlite' ? '$' : [];
};

const NO_QUERY_MODE: { mode?: 'insensitive' } = {};
const INSENSITIVE_QUERY_MODE: { mode?: 'insensitive' } = { mode: 'insensitive' };

/**
 * `mode: 'insensitive'` when the rule is case-insensitive and compares text: a String column, or a
 * string (or strings) against Json or an undeclared field — and only where the connector accepts
 * QueryMode (MySQL/SQLite are case-insensitive by collation and reject it).
 */
export const queryMode = (
  rule: Rule,
  options: ToPrismaOptions | undefined,
  shape: FieldShape,
  value: unknown,
): { mode?: 'insensitive' } => {
  const provider = prismaProvider(options?.datasource?.provider);
  if (!resolveCaseInsensitive(rule.caseInsensitive)) return NO_QUERY_MODE;
  if (!supportsQueryMode(provider) || !comparesText(shape, value)) return NO_QUERY_MODE;
  return INSENSITIVE_QUERY_MODE;
};

/** The comparison value: the rule's value source, coerced to the field, moved by its offset. */
export const compileRuleValue = (rule: Rule, options?: ToPrismaOptions): unknown => {
  const value = compileFieldLiteral(
    rule,
    readSource(rule),
    walkField(rule.field, options),
    'toPrisma',
    () => dateConfigOf(options).timeZone,
  );
  return rule.offset === undefined ? value : offsetNumber(value, rule.offset);
};

export const comparisonFilterWithValue = (
  rule: Rule,
  options: ToPrismaOptions | undefined,
  shape: FieldShape,
  value: unknown,
): unknown => {
  assertNotFuzzy(rule);
  const ci = (v: unknown) => queryMode(rule, options, shape, v);
  // String matching on Json is `string_*`; containment on a list is `has`.
  const match = (op: 'contains' | 'startsWith' | 'endsWith') => {
    if (shape === 'list') return { has: value };
    const key = isJsonShape(shape) ? JSON_MATCH[op] : op;
    // Prisma matches with LIKE and passes % and _ through: escape them, as toSql does.
    const literal = typeof value === 'string' ? escapeLikePattern(value) : value;
    const root = isWholeJsonShape(shape) ? { path: jsonRoot(options) } : {};
    return { ...root, [key]: literal, ...ci(value) };
  };

  assertOrderableOperand(rule.operator, value);
  const comparator = comparatorOf(rule.operator, 'field');
  if (comparator && ORDERED_OPERATORS.includes(rule.operator)) return { [comparator]: value };

  switch (rule.operator) {
    case Operator.equals: {
      const v = value ?? nullOf(shape);
      return equalityFilter('equals', v, ci(v), shape, options);
    }
    case Operator.notEquals: {
      const v = value ?? nullOf(shape);
      return equalityFilter('not', v, ci(v), shape, options);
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
    // Range operators produce the positive { gte, lte } filter; notBetween is negated at WHERE level
    // because a field filter cannot carry a two-sided negation.
    case Operator.between:
    case Operator.notBetween: {
      const [min, max] = orderPair(readPair(value, rule.operator));
      return { gte: min, lte: max };
    }
    case Operator.matches:
    case Operator.notMatches:
      throw noCompiledForm('toPrisma', `'${rule.operator}'`, 'Prisma has no pattern filter');
    default:
      // Negated string operators / emptiness / existence are built at the WHERE level.
      throw new Error(`Operator '${rule.operator}' is built by buildFieldRule`);
  }
};

/** A leaf's comparison as a Prisma field filter, in the form its field's shape takes (a negated
 *  range is its positive form; the caller negates the clause). */
export const comparisonFilter = (rule: Rule, options?: ToPrismaOptions): unknown => {
  const walk = walkField(rule.field, options);
  return comparisonFilterWithValue(
    rule,
    options,
    ruleShapeOfWalk(walk, rule.coerceType),
    compileRuleValue(rule, options),
  );
};

/** A Json array member Prisma can match exactly: `array_contains` reads an object or a list
 *  partially (its fields / members contained), unlike check()'s equal member, and compares a
 *  string case-sensitively. */
export const jsonMember = (
  rule: Rule,
  value: unknown,
  options: ToPrismaOptions | undefined,
  shape: FieldShape,
): unknown => {
  if (typeof value === 'object' && value !== null) {
    throw new Error(
      `Membership of an object or a list in the Json array '${rule.field}' has no exact Prisma form; use toSql() or check().`,
    );
  }
  if (queryMode(rule, options, shape, value).mode) {
    throw noCompiledForm('toPrisma', `A case-insensitive member of the Json array '${rule.field}'`);
  }
  return value;
};
