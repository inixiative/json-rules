import { resolveCaseInsensitive } from '../engineGlobals';
import { assertOrderableOperand, noCompiledForm } from '../errors';
import { hasNoOperand, lowerStrings } from '../field';
import { type FieldShape, isNullItemTest } from '../fieldMap/shape';
import { splitNull } from '../number';
import { Operator } from '../operator';
import { NEGATED_OPERATORS } from '../operatorCatalog';
import { postgresSource, readPattern } from '../pattern';
import type { Rule } from '../types';
import { membershipSql, noOperandSql, orderedSql, orNull } from './compare';
import { nextParam } from './params';
import { escapeLikePattern } from './quoting';
import type { BuilderState } from './types';

// A Json value compared as JSON, as check() compares it: by value — a list or an object deeply —
// and never across types; JSON null is null; string operators read strings, and `contains` is
// also exact membership in an array.

export const holdsObject = (v: unknown): boolean =>
  Array.isArray(v) ? v.some(holdsObject) : typeof v === 'object' && v !== null;

/**
 * `rule` against the Json value `jsonb` (a column, or a path read with `->`), its operand known
 * now: `value`, or a range's two ends. A typed `shape` fixes what `contains` reads.
 */
export const buildJsonComparison = (
  rule: Rule,
  jsonb: string,
  shape: FieldShape,
  value: unknown,
  state: BuilderState,
): string => {
  // `j` treats JSON `null` as SQL NULL (for NULL checks and negation complements). Positive
  // non-null comparisons read raw `jsonb` directly so Postgres can use GIN and expression indexes:
  // `'null'::jsonb` has `jsonb_typeof = 'null'` and never satisfies a non-null equality, `@>`,
  // range, or typed check.
  const j = `NULLIF(${jsonb}, 'null'::jsonb)`;
  const type = `jsonb_typeof(${jsonb})`;
  const text = `(${jsonb} #>> '{}')`;
  const json = (v: unknown): string => `${nextParam(state, JSON.stringify(v))}::jsonb`;
  const ci = resolveCaseInsensitive(rule.caseInsensitive);
  // why: the type is written out, not read off a parameter: Postgres uses an index over one type only
  // where the query names it.
  const isKind = (v: unknown): string =>
    `${type} = '${typeof v === 'number' ? 'number' : 'string'}'`;
  const lc = (expr: string): string => (ci ? `LOWER(${expr})` : expr);
  const negated = NEGATED_OPERATORS.includes(rule.operator);
  const not = (expr: string): string => orNull(j, `NOT (${expr})`);

  if (hasNoOperand(rule, value) && !isNullItemTest(rule, value, shape))
    return noOperandSql(j, { negated });
  assertOrderableOperand(rule.operator, value);

  // Under the flag check() lowers strings through lists, never inside objects. A list operand
  // without objects compares against the lowered JSON text: any object the value holds then
  // differs in type anyway.
  const lowered = (v: unknown[]): string => {
    if (holdsObject(v))
      throw noCompiledForm(
        'toSql',
        `A case-insensitive comparison of '${rule.field}' with a list holding objects`,
      );
    return json(lowerStrings(v));
  };
  /** One value: a string or a list compares case-insensitively under the flag; anything else
   *  exactly. */
  const equal = (v: unknown): string => {
    if (ci && typeof v === 'string') {
      return `(${type} = 'string' AND LOWER(${text}) = ${nextParam(state, v.toLowerCase())})`;
    }
    if (ci && Array.isArray(v)) {
      return `(${type} = 'array' AND LOWER((${jsonb})::text)::jsonb = ${lowered(v)})`;
    }
    return shape === 'json-scalar' && typeof v === 'number'
      ? `(${isKind(v)} AND ${jsonb} = ${json(v)})`
      : `${jsonb} = ${json(v)}`;
  };
  /** A string operator reads a string: `pattern` is a LIKE pattern. */
  const like = (pattern: string): string =>
    `(${type} = 'string' AND ${lc(text)} LIKE ${nextParam(state, ci ? pattern.toLowerCase() : pattern)})`;
  // An array member equal to `v`: `@>` reads an object or a list partially, and a string under
  // the flag compares lowered, so those compare element by element.
  const member = (v: unknown): string => {
    const element = (match: string): string =>
      `(CASE WHEN ${type} = 'array' THEN EXISTS (SELECT 1 FROM jsonb_array_elements(${jsonb}) AS e WHERE ${match}) ELSE FALSE END)`;
    if (ci && typeof v === 'string')
      return element(
        `jsonb_typeof(e) = 'string' AND LOWER(e #>> '{}') = ${nextParam(state, v.toLowerCase())}`,
      );
    if (ci && Array.isArray(v)) return element(`LOWER(e::text)::jsonb = ${lowered(v)}`);
    return typeof v === 'object' && v !== null
      ? element(`e = ${json(v)}`)
      : `(${type} = 'array' AND ${jsonb} @> ${json([v])})`;
  };
  // A string holds a string; an array holds any member.
  const contains = (v: unknown): string => {
    if (shape === 'json-list') return member(v);
    const substring = () => like(`%${escapeLikePattern(String(v))}%`);
    if (shape === 'json-scalar') return substring();
    return typeof v === 'string' ? `(${substring()} OR ${member(v)})` : member(v);
  };

  switch (rule.operator) {
    case Operator.equals:
      return value === null ? `${j} IS NULL` : equal(value);
    case Operator.notEquals:
      return value === null ? `${j} IS NOT NULL` : not(equal(value));
    case Operator.in:
    case Operator.notIn:
      return membershipSql(j, rule.operator, splitNull(value), (values) => {
        let anyOf: string;
        if (values.length > 1 && !ci) {
          const listed = `${jsonb} = ANY(${nextParam(
            state,
            values.map((v) => JSON.stringify(v)),
          )}::jsonb[])`;
          const areNumbers = shape === 'json-scalar' && values.every((v) => typeof v === 'number');
          anyOf = areNumbers ? `(${isKind(values[0])} AND ${listed})` : listed;
        } else if (values.length > 1 && ci && values.every((v) => typeof v === 'string')) {
          anyOf = `(${type} = 'string' AND LOWER(${text}) = ANY(${nextParam(state, lowerStrings(values))}))`;
        } else {
          anyOf = `(${values.map(equal).join(' OR ')})`;
        }
        return rule.operator === Operator.in ? anyOf : `NOT (${anyOf})`;
      });
    case Operator.between:
    case Operator.notBetween: {
      const [low, high] = value as [unknown, unknown];
      const within = `(${isKind(low)} AND ${jsonb} BETWEEN ${json(low)} AND ${json(high)})`;
      return rule.operator === Operator.between ? within : not(within);
    }
    case Operator.contains:
      return contains(value);
    case Operator.notContains:
      // A null is an item to be without: only a list, or nothing at all, is.
      return value === null
        ? orNull(j, `(${type} = 'array' AND NOT (${contains(value)}))`)
        : not(contains(value));
    case Operator.startsWith:
      return like(`${escapeLikePattern(String(value))}%`);
    case Operator.endsWith:
      return like(`%${escapeLikePattern(String(value))}`);
    case Operator.notStartsWith:
      return not(like(`${escapeLikePattern(String(value))}%`));
    case Operator.notEndsWith:
      return not(like(`%${escapeLikePattern(String(value))}`));
    case Operator.matches:
    case Operator.notMatches: {
      const { source, caseInsensitive } = readPattern(value as string | RegExp);
      const match = `(${type} = 'string' AND ${text} ~${caseInsensitive ? '*' : ''} ${nextParam(state, postgresSource(source))})`;
      return rule.operator === Operator.matches ? match : not(match);
    }
  }
  const symbol = orderedSql(rule.operator, 'field')?.symbol;
  if (symbol) return `(${isKind(value)} AND ${jsonb} ${symbol} ${json(value)})`;
  throw new Error(`Operator '${rule.operator}' is not supported on a Json value in SQL`);
};
