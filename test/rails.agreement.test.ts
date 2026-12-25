import { beforeAll, describe, expect, test } from 'bun:test';
import type { Condition } from '../index';
import { bindRule, narrowRule, toSql, validateRule } from '../index';
import { agree, map, openRails, type Rails } from './rails/harness';

// check(), toSql on Postgres and toPrisma on Prisma agree on every rule they all compile.
// Fixture (test/rails/harness.ts): users 1–5; 2 has a DB-NULL meta and no tags, 5 a JSON-null
// meta; 4 and 5 have no org; 3's org has a NULL name.

let rails: Awaited<ReturnType<typeof openRails>>;
beforeAll(async () => {
  rails = await openRails();
});

const rule = (r: object): Condition => r as Condition;
const expectRails = async (r: object, expected: Rails, options?: object) =>
  expect(await rails.run(rule(r), options)).toEqual(expected);

describe('an absent to-one relation reads as NULL', () => {
  test('equals null', () =>
    expectRails({ field: 'org.name', operator: 'equals', value: null }, agree([3, 4, 5])));
  test('in with null', () =>
    expectRails({ field: 'org.name', operator: 'in', value: [null, 'Acme'] }, agree([1, 3, 4, 5])));
  test('notIn null', () =>
    expectRails({ field: 'org.name', operator: 'notIn', value: [null] }, agree([1, 2])));
  test('equals a path that reads through an absent relation', async () => {
    const rails3 = await rails.run(
      rule({ field: 'org.name', operator: 'equals', path: '$.org.parent.name' }),
    );
    expect(rails3.check).toEqual([4, 5]);
    expect(rails3.sql).toEqual([4, 5]);
  });
});

describe('a string operator with nothing to compare against', () => {
  const missing = { bind: 'q', bindOptional: true };
  for (const operator of ['contains', 'startsWith', 'endsWith'])
    test(operator, () => expectRails({ field: 'name', operator, ...missing }, agree([])));
  test('notContains keeps the NULL fields only', () =>
    expectRails({ field: 'name', operator: 'notContains', ...missing }, agree([3])));
});

describe('Json columns and paths', () => {
  test('a sub-path negation keeps absent and null paths', () =>
    expectRails({ field: 'meta.a.b', operator: 'notEquals', value: 'x' }, agree([2, 3, 4, 5])));
  test('an ordered comparison is numeric', () =>
    expectRails({ field: 'meta.n', operator: 'greaterThan', value: 25 }, agree([])));
  test('in', () => expectRails({ field: 'meta.n', operator: 'in', value: [3] }, agree([1])));
  test('notIn keeps absent paths', () =>
    expectRails({ field: 'meta.n', operator: 'notIn', value: [3] }, agree([2, 3, 4, 5])));
  test('contains', () =>
    expectRails({ field: 'meta.a.b', operator: 'contains', value: 'x' }, agree([1])));
  test('startsWith, case-insensitive', () =>
    expectRails(
      { field: 'meta.a.b', operator: 'startsWith', value: 'x', caseInsensitive: true },
      agree([1, 4]),
    ));
  test('a JSON null column does not exist', () =>
    expectRails({ field: 'meta', operator: 'exists' }, agree([1, 3, 4])));
  test('notExists matches DB NULL and JSON null', () =>
    expectRails({ field: 'meta', operator: 'notExists' }, agree([2, 5])));
  test('notExists at a path', () =>
    expectRails({ field: 'meta.a.b', operator: 'notExists' }, agree([2, 3, 5])));
});

describe('arrays', () => {
  test('an absent Json array is empty', () =>
    expectRails({ field: 'meta.list', arrayOperator: 'empty' }, agree([2, 3, 4, 5])));
  test('notEmpty Json array', () =>
    expectRails({ field: 'meta.list', arrayOperator: 'notEmpty' }, agree([1])));
  test('an empty scalar list is empty', () =>
    expectRails({ field: 'tags', arrayOperator: 'empty' }, agree([2, 3, 5])));
  test('notEmpty scalar list', () =>
    expectRails({ field: 'tags', arrayOperator: 'notEmpty' }, agree([1, 4])));
  test('a scalar list contains a member', () =>
    expectRails({ field: 'tags', operator: 'contains', value: 'a' }, agree([1])));
  test('notContains keeps an empty list', () =>
    expectRails({ field: 'tags', operator: 'notContains', value: 'a' }, agree([2, 3, 4, 5])));
});

describe('caseInsensitive applies to text', () => {
  test('ignored on an Int column', () =>
    expectRails({ field: 'age', operator: 'equals', value: 5, caseInsensitive: true }, agree([3])));
});

describe('relation aggregates skip NULL items', () => {
  test('sum', async () => {
    const result = await rails.run(
      rule({
        field: 'posts',
        aggregate: { mode: 'sum', field: 'views' },
        operator: 'lessThan',
        value: 5,
      }),
    );
    expect(result.check).toEqual([2, 3, 4, 5]);
    expect(result.prisma).toEqual([2, 3, 4, 5]);
  });
});

describe('a to-many hop in a plain field path is an array rule', () => {
  test('the compilers refuse it', async () => {
    const result = await rails.run(
      rule({ field: 'posts.title', operator: 'equals', value: 'hello' }),
    );
    expect(result.sql).toStartWith('throws: ');
    expect(result.prisma).toStartWith('throws: ');
    expect(result.sql).toContain('arrayOperator');
  });
});

// The matrix: every rule family, the ids each rail returns, and the rails that refuse a rule they
// have no form for. Users: 1 Ann (org Acme, posts 10 + 5 views, created 2026-10-05 10:00Z, a
// Monday), 2 bob (org acme → Acme, no posts), 3 (no name; org without a name; one post with NULL
// views), 4 Dee (no org, created 2025), 5 'nullable' (no org).
type Case = {
  rule: object;
  ids: number[];
  options?: object;
  refuses?: { sql?: string; prisma?: string };
};

const RELATION_ARRAYS = 'relation arrays are not supported in SQL';
const RELATION_AGGREGATES = 'cannot aggregate relation lists';
// Prisma compares a column only with one of its own model and type, without arithmetic.
const NO_COLUMN_COMPARE = 'compares to a column, which';
const NO_WEEKDAY = 'has no Prisma form';
const NY = { timeZone: 'America/New_York' };
const NOT_FOR_ENUMS = 'does not apply to the enum';
const AGGREGATE_PATH = "a groupBy's having can't read the parent row";

const MATRIX: Record<string, Case> = {
  'date before': {
    rule: { field: 'createdAt', dateOperator: 'before', value: '2026-10-05T00:00:00Z' },
    ids: [3, 4],
  },
  'date before an instant at the numeric offset limit': {
    rule: { field: 'createdAt', dateOperator: 'before', value: '2026-10-05T12:00:00+23:59' },
    ids: [4],
  },
  'date onOrAfter a zoneless day in New York': {
    rule: { field: 'createdAt', dateOperator: 'onOrAfter', value: '2026-10-05' },
    ids: [1],
    options: NY,
  },
  'date within ago': {
    rule: { field: 'createdAt', dateOperator: 'within', value: { ago: { days: 2 } } },
    ids: [1, 3],
  },
  'date within this month in New York': {
    rule: { field: 'createdAt', dateOperator: 'within', value: { this: 'month' } },
    ids: [1, 3],
    options: NY,
  },
  'date notWithin keeps NULL': {
    rule: { field: 'createdAt', dateOperator: 'notWithin', value: { ago: { days: 2 } } },
    ids: [2, 4, 5],
  },
  'date between': {
    rule: { field: 'createdAt', dateOperator: 'between', value: ['2026-10-01', '2026-10-05'] },
    ids: [3],
  },
  'date notBetween keeps NULL': {
    rule: { field: 'createdAt', dateOperator: 'notBetween', value: ['2026-10-01', '2026-10-05'] },
    ids: [1, 2, 4, 5],
  },
  weekday: {
    rule: { field: 'createdAt', dateOperator: 'dayIn', value: ['monday'] },
    ids: [1],
    refuses: { prisma: NO_WEEKDAY },
  },
  'weekday in New York': {
    rule: { field: 'createdAt', dateOperator: 'dayIn', value: ['sunday'] },
    ids: [3],
    options: NY,
    refuses: { prisma: NO_WEEKDAY },
  },
  'weekday negation keeps NULL': {
    rule: { field: 'createdAt', dateOperator: 'dayNotIn', value: ['monday'] },
    ids: [2, 3, 4, 5],
    refuses: { prisma: NO_WEEKDAY },
  },
  'date against a related column': {
    rule: { field: 'createdAt', dateOperator: 'after', path: '$.org.foundedAt' },
    ids: [1],
    refuses: { prisma: NO_COLUMN_COMPARE },
  },
  'date negation against a related column keeps NULL': {
    rule: { field: 'createdAt', dateOperator: 'notBefore', path: '$.org.foundedAt' },
    ids: [1, 2, 5],
    refuses: { prisma: NO_COLUMN_COMPARE },
  },
  'date before an amount read per row': {
    rule: {
      field: 'createdAt',
      dateOperator: 'before',
      value: { ago: { days: { path: '$.age' } } },
    },
    ids: [4],
    refuses: { prisma: NO_COLUMN_COMPARE },
  },
  'date with an offset': {
    rule: {
      field: 'createdAt',
      dateOperator: 'before',
      value: '2026-10-06T00:00:00Z',
      offset: { value: { ago: { days: 1 } } },
    },
    ids: [3, 4],
  },
  'a DateTime field rule without coerceType': {
    rule: { field: 'createdAt', operator: 'greaterThan', value: '2026-10-05T00:00:00Z' },
    ids: [1],
  },
  'a related date': {
    rule: { field: 'org.foundedAt', dateOperator: 'before', value: '2026-01-01' },
    ids: [1],
  },
  'number between': { rule: { field: 'age', operator: 'between', value: [5, 30] }, ids: [1, 3, 5] },
  'number notBetween keeps NULL': {
    rule: { field: 'age', operator: 'notBetween', value: [5, 30] },
    ids: [2, 4],
  },
  'number with an offset': {
    rule: { field: 'age', operator: 'greaterThan', value: 20, offset: { value: 5 } },
    ids: [1, 4],
  },
  'number against a column with an offset': {
    rule: { field: 'age', operator: 'greaterThan', path: '$.score', offset: { value: 1 } },
    ids: [1, 3, 4],
    refuses: { prisma: NO_COLUMN_COMPARE },
  },
  'in, case-insensitive': {
    rule: { field: 'name', operator: 'in', value: ['ANN', 'dee'], caseInsensitive: true },
    ids: [1, 4],
  },
  'endsWith, case-insensitive': {
    rule: { field: 'name', operator: 'endsWith', value: 'E', caseInsensitive: true },
    ids: [4, 5],
  },
  'a related negation keeps an absent relation': {
    rule: { field: 'org.parent.plan', operator: 'notEquals', value: 'pro' },
    ids: [1, 3, 4, 5],
  },
  'a related Json path': {
    rule: { field: 'org.settings.limit', operator: 'greaterThanEquals', value: 7 },
    ids: [1],
  },
  'a Json path between': {
    rule: { field: 'meta.n', operator: 'between', value: [1, 5] },
    ids: [1],
  },
  'a Json path equals, case-insensitive': {
    rule: { field: 'meta.a.b', operator: 'equals', value: 'X', caseInsensitive: true },
    ids: [1, 4],
  },
  'a Json path notContains keeps absent paths': {
    rule: { field: 'meta.a.b', operator: 'notContains', value: 'x' },
    ids: [2, 3, 4, 5],
    refuses: { prisma: 'has no Prisma form' },
  },
  'a list exists': { rule: { field: 'tags', operator: 'exists' }, ids: [1, 2, 3, 4, 5] },
  'a list equals a list': {
    rule: { field: 'tags', operator: 'equals', value: ['a', 'b'] },
    ids: [1],
  },
  'a list notEquals keeps the others': {
    rule: { field: 'tags', operator: 'notEquals', value: ['a', 'b'] },
    ids: [2, 3, 4, 5],
  },
  'a required relation exists wherever its row does': {
    rule: {
      field: 'posts',
      arrayOperator: 'any',
      condition: { field: 'author', operator: 'exists' },
    },
    ids: [1, 3],
    refuses: { sql: 'relation arrays are not supported' },
  },
  'a required relation is never missing': {
    rule: {
      field: 'posts',
      arrayOperator: 'any',
      condition: { field: 'author', operator: 'notExists' },
    },
    ids: [],
    refuses: { sql: 'relation arrays are not supported' },
  },
  'a required relation past an optional hop': {
    rule: {
      field: 'org.users',
      arrayOperator: 'any',
      condition: { field: 'org', operator: 'exists' },
    },
    ids: [1, 2, 3],
    refuses: { sql: 'relation arrays are not supported' },
  },
  'a required column always exists': {
    rule: { field: 'id', operator: 'exists' },
    ids: [1, 2, 3, 4, 5],
  },
  'a required column is never missing': { rule: { field: 'id', operator: 'notExists' }, ids: [] },
  'a required column through a relation exists where its row does': {
    rule: {
      field: 'posts',
      arrayOperator: 'any',
      condition: { field: 'authorId', operator: 'exists' },
    },
    ids: [1, 3],
    refuses: { sql: 'relation arrays are not supported' },
  },
  'a required column past an optional to-one is missing where the hop is': {
    rule: { field: 'org.id', operator: 'notExists' },
    ids: [4, 5],
  },
  'a required column is never empty': { rule: { field: 'id', operator: 'isEmpty' }, ids: [] },
  'a required column is always notEmpty': {
    rule: { field: 'id', operator: 'notEmpty' },
    ids: [1, 2, 3, 4, 5],
  },
  'a required column equals null where its row is missing': {
    rule: { field: 'org.id', operator: 'equals', value: null },
    ids: [4, 5],
  },
  'a required column notEquals null where its row is there': {
    rule: { field: 'org.id', operator: 'notEquals', value: null },
    ids: [1, 2, 3],
  },
  'a required column notIn a set with null keeps only present rows': {
    rule: { field: 'org.id', operator: 'notIn', value: [null, 10] },
    ids: [2, 3],
  },
  'a required column equals an unbound optional bind': {
    rule: { field: 'org.id', operator: 'equals', bind: 'x', bindOptional: true },
    ids: [4, 5],
  },
  'a required column notEquals an unbound optional bind': {
    rule: { field: 'org.id', operator: 'notEquals', bind: 'x', bindOptional: true },
    ids: [1, 2, 3],
  },
  // A bare path is a root-row column: the null it reads is the row's.
  'a required column equals a nullable column reading null': {
    rule: { field: 'id', operator: 'equals', path: 'orgId' },
    ids: [],
  },
  'a required column notEquals a nullable column reading null': {
    rule: { field: 'id', operator: 'notEquals', path: 'orgId' },
    ids: [1, 2, 3, 4, 5],
  },
  'an aggregate threshold reading null matches nothing': {
    rule: {
      field: 'posts',
      aggregate: { mode: 'sum', field: 'views' },
      operator: 'greaterThan',
      bind: 'n',
      bindOptional: true,
    },
    ids: [],
    refuses: { sql: 'relation' },
  },
  'a negated date range missing an end keeps every row': {
    rule: bindRule(
      {
        if: { field: 'createdAt', dateOperator: 'between', bind: 'range' },
        then: false,
        else: true,
      } as never,
      { range: [null, '2026-10-05'] },
    ) as object,
    ids: [1, 2, 3, 4, 5],
  },
  'a list in a set of lists': {
    rule: { field: 'tags', operator: 'in', value: [['a', 'b'], []] },
    ids: [1, 2, 3, 5],
  },
  'a list notIn a set of lists': {
    rule: { field: 'tags', operator: 'notIn', value: [['a', 'b']] },
    ids: [2, 3, 4, 5],
  },
  'a list equals one holding null': {
    rule: { field: 'tags', operator: 'equals', value: [null] },
    ids: [],
    refuses: { prisma: 'has no Prisma form' },
  },
  'a list notIn a set holding a null-bearing list': {
    rule: { field: 'tags', operator: 'notIn', value: [[null], ['a', 'b']] },
    ids: [2, 3, 4, 5],
    refuses: { prisma: 'has no Prisma form' },
  },
  'a list is never in a set of strings': {
    rule: { field: 'tags', operator: 'in', value: ['a', null] },
    ids: [],
  },
  'an enum equals, case-insensitive': {
    rule: { field: 'role', operator: 'equals', value: 'ADMIN', caseInsensitive: true },
    ids: [1],
  },
  'a string operator does not apply to an enum': {
    rule: { field: 'role', operator: 'contains', value: 'm' },
    ids: [1, 4],
    refuses: { sql: NOT_FOR_ENUMS, prisma: NOT_FOR_ENUMS },
  },
  'an ordered comparison does not apply to an enum': {
    rule: { field: 'role', operator: 'lessThan', value: 'b' },
    ids: [1, 3],
    refuses: { sql: NOT_FOR_ENUMS, prisma: NOT_FOR_ENUMS },
  },
  'an enum in': {
    rule: { field: 'role', operator: 'in', value: ['member', 'Guest'] },
    ids: [3, 4],
  },
  'an enum notIn, case-insensitive': {
    rule: { field: 'role', operator: 'notIn', value: ['MEMBER'], caseInsensitive: true },
    ids: [1, 2, 3, 5],
  },
  'a pattern does not apply to an enum': {
    rule: { field: 'role', operator: 'matches', value: '^m' },
    ids: [4],
    refuses: { sql: NOT_FOR_ENUMS, prisma: NOT_FOR_ENUMS },
  },
  'a string literal on a number column is refused, not cast': {
    rule: { field: 'age', operator: 'equals', value: '30' },
    ids: [],
    refuses: { sql: 'the literal is a string', prisma: 'the literal is a string' },
  },
  'contains reads % and _ literally': {
    rule: { field: 'name', operator: 'contains', value: '%' },
    ids: [],
  },
  'startsWith reads _ literally': {
    rule: { field: 'name', operator: 'startsWith', value: '_' },
    ids: [],
  },
  'a Json string reads % literally': {
    rule: { field: 'meta.a.b', operator: 'contains', value: '%' },
    ids: [],
  },
  'an implication whose if ends with': {
    rule: {
      if: { field: 'name', operator: 'endsWith', value: 'n' },
      then: { field: 'age', operator: 'greaterThan', value: 100 },
    },
    ids: [2, 3, 4, 5],
  },
  'a relation all over startsWith': {
    rule: {
      field: 'posts',
      arrayOperator: 'all',
      condition: { field: 'title', operator: 'startsWith', value: 'h' },
    },
    ids: [2, 4, 5],
    refuses: { sql: RELATION_ARRAYS },
  },
  'notStartsWith keeps NULL': {
    rule: { field: 'name', operator: 'notStartsWith', value: 'b' },
    ids: [1, 3, 4, 5],
  },
  'notEndsWith, case-insensitive': {
    rule: { field: 'name', operator: 'notEndsWith', value: 'E', caseInsensitive: true },
    ids: [1, 2, 3],
  },
  'notStartsWith on a Json path keeps other types; Prisma has no form': {
    rule: { field: 'meta.a.b', operator: 'notStartsWith', value: 'x' },
    ids: [2, 3, 4, 5],
    refuses: { prisma: 'has no Prisma form' },
  },
  'matches, case-insensitive': {
    rule: { field: 'name', operator: 'matches', value: /^d/i },
    ids: [4],
    refuses: { prisma: 'has no Prisma form' },
  },
  'an enum value the enum does not declare matches nothing': {
    rule: { field: 'role', operator: 'in', value: ['admin', 'superuser'] },
    ids: [1],
  },
  'notEquals an undeclared enum value keeps every row': {
    rule: { field: 'role', operator: 'notEquals', value: 'superuser' },
    ids: [1, 2, 3, 4, 5],
  },
  'a list contains, case-insensitive': {
    rule: { field: 'tags', operator: 'contains', value: 'A', caseInsensitive: true },
    ids: [1],
    refuses: { prisma: 'no Prisma form' },
  },
  'a list notContains, case-insensitive': {
    rule: { field: 'tags', operator: 'notContains', value: 'C', caseInsensitive: true },
    ids: [1, 2, 3, 5],
    refuses: { prisma: 'no Prisma form' },
  },
  'a list equals, case-insensitive': {
    rule: { field: 'tags', operator: 'equals', value: ['A', 'B'], caseInsensitive: true },
    ids: [1],
    refuses: { prisma: 'no Prisma form' },
  },
  'a list isEmpty': { rule: { field: 'tags', operator: 'isEmpty' }, ids: [2, 3, 5] },
  'a list notEmpty': { rule: { field: 'tags', operator: 'notEmpty' }, ids: [1, 4] },
  'a relation exists': { rule: { field: 'org', operator: 'exists' }, ids: [1, 2, 3] },
  'a relation notExists': { rule: { field: 'org.parent', operator: 'notExists' }, ids: [1, 4, 5] },
  'an implication with an else': {
    rule: {
      if: { field: 'org', operator: 'exists' },
      then: { field: 'org.plan', operator: 'equals', value: 'pro' },
      else: { field: 'age', operator: 'greaterThan', value: 30 },
    },
    ids: [1, 4],
  },
  'any of all': {
    rule: {
      any: [
        {
          all: [
            { field: 'age', operator: 'lessThan', value: 10 },
            { field: 'name', operator: 'exists' },
          ],
        },
        { field: 'org.plan', operator: 'isEmpty' },
      ],
    },
    ids: [2, 4, 5],
  },
  'relation any': {
    rule: {
      field: 'posts',
      arrayOperator: 'any',
      condition: { field: 'title', operator: 'equals', value: 'hello' },
    },
    ids: [1],
    refuses: { sql: RELATION_ARRAYS },
  },
  'relation all fails a NULL child': {
    rule: {
      field: 'posts',
      arrayOperator: 'all',
      condition: { field: 'views', operator: 'greaterThan', value: 6 },
    },
    ids: [2, 4, 5],
    refuses: { sql: RELATION_ARRAYS },
  },
  'relation none': {
    rule: {
      field: 'posts',
      arrayOperator: 'none',
      condition: { field: 'title', operator: 'equals', value: null },
    },
    ids: [2, 3, 4, 5],
    refuses: { sql: RELATION_ARRAYS },
  },
  'relation empty': {
    rule: { field: 'posts', arrayOperator: 'empty' },
    ids: [2, 4, 5],
    refuses: { sql: RELATION_ARRAYS },
  },
  'relation atLeast': {
    rule: { field: 'posts', arrayOperator: 'atLeast', count: 2, condition: true },
    ids: [1],
    refuses: { sql: RELATION_ARRAYS },
  },
  'relation exactly 0 keeps the childless': {
    rule: {
      field: 'posts',
      arrayOperator: 'exactly',
      count: 0,
      condition: { field: 'views', operator: 'greaterThan', value: 6 },
    },
    ids: [2, 3, 4, 5],
    refuses: { sql: RELATION_ARRAYS },
  },
  'a nested relation any': {
    rule: {
      field: 'org.users',
      arrayOperator: 'any',
      condition: { field: 'name', operator: 'equals', value: 'Ann' },
    },
    ids: [1],
    refuses: { sql: RELATION_ARRAYS },
  },
  'all under an absent relation holds': {
    rule: {
      field: 'org.users',
      arrayOperator: 'all',
      condition: { field: 'age', operator: 'greaterThan', value: 10 },
    },
    ids: [1, 4, 5],
    refuses: { sql: RELATION_ARRAYS },
  },
  'empty under an absent relation': {
    rule: { field: 'org.users', arrayOperator: 'empty' },
    ids: [4, 5],
    refuses: { sql: RELATION_ARRAYS },
  },
  'a Json array under an absent relation is empty': {
    rule: { field: 'org.settings.nums', arrayOperator: 'empty' },
    ids: [2, 3, 4, 5],
  },
  'an average under an absent relation is NULL: a positive comparison fails there': {
    rule: {
      field: 'org.users',
      aggregate: { mode: 'avg', field: 'age' },
      operator: 'lessThan',
      value: 20,
    },
    ids: [3],
    refuses: { sql: RELATION_AGGREGATES },
  },
  'an average under an absent relation is NULL: a negated comparison holds': {
    rule: {
      field: 'org.users',
      aggregate: { mode: 'avg', field: 'age' },
      operator: 'notEquals',
      value: 20,
    },
    ids: [1, 2, 3, 4, 5],
    refuses: { sql: RELATION_AGGREGATES },
  },
  'the else of an average holds where it has no values (negate adds the average notExists arm)': {
    rule: {
      if: {
        field: 'org.users',
        aggregate: { mode: 'avg', field: 'age' },
        operator: 'lessThan',
        value: 20,
      },
      then: false,
      else: { field: 'id', operator: 'exists' },
    },
    ids: [1, 2, 4, 5],
    refuses: { sql: RELATION_AGGREGATES },
  },
  'the top of a window is its largest value, NULLs last': {
    rule: {
      field: 'posts',
      arrayOperator: 'any',
      orderBy: [{ field: 'views', dir: 'desc' }],
      take: 1,
      condition: { field: 'views', operator: 'greaterThan', value: 6 },
    },
    ids: [1],
    refuses: { sql: 'Windowing' },
  },
  'the bottom of a window is its smallest value, NULLs last': {
    rule: {
      field: 'posts',
      arrayOperator: 'all',
      orderBy: [{ field: 'views', dir: 'asc' }],
      take: 1,
      condition: { field: 'views', operator: 'greaterThanEquals', value: 5 },
    },
    ids: [1, 2, 4, 5],
    refuses: { sql: 'Windowing' },
  },
  'relation avg': {
    rule: {
      field: 'posts',
      aggregate: { mode: 'avg', field: 'views' },
      operator: 'greaterThanEquals',
      value: 5,
    },
    ids: [1],
    refuses: { sql: RELATION_AGGREGATES },
  },
  'an average exists where an item it reads has a value': {
    rule: { field: 'posts', aggregate: { mode: 'avg', field: 'views' }, operator: 'exists' },
    ids: [1],
    refuses: { sql: RELATION_AGGREGATES },
  },
  'an average notExists where no item it reads has a value (3 has one post, with no views)': {
    rule: { field: 'posts', aggregate: { mode: 'avg', field: 'views' }, operator: 'notExists' },
    ids: [2, 3, 4, 5],
    refuses: { sql: RELATION_AGGREGATES },
  },
  'an average over a required column exists where there is a row': {
    rule: { field: 'posts', aggregate: { mode: 'avg', field: 'id' }, operator: 'exists' },
    ids: [1, 3],
    refuses: { sql: RELATION_AGGREGATES },
  },
  'an average over a required column is null where there is none': {
    rule: {
      field: 'posts',
      aggregate: { mode: 'avg', field: 'id' },
      operator: 'equals',
      value: null,
    },
    ids: [2, 4, 5],
    refuses: { sql: RELATION_AGGREGATES },
  },
  'an average under an absent relation does not exist': {
    rule: { field: 'org.users', aggregate: { mode: 'avg', field: 'age' }, operator: 'notExists' },
    ids: [2, 4, 5],
    refuses: { sql: RELATION_AGGREGATES },
  },
  'an average exists over the rows its condition keeps': {
    rule: {
      field: 'posts',
      aggregate: { mode: 'avg', field: 'views' },
      condition: { field: 'title', operator: 'exists' },
      operator: 'exists',
    },
    ids: [1],
    refuses: { sql: 'condition filtering' },
  },
  'a sum always exists': {
    rule: { field: 'posts', aggregate: { mode: 'sum', field: 'views' }, operator: 'exists' },
    ids: [1, 2, 3, 4, 5],
    refuses: { sql: RELATION_AGGREGATES },
  },
  'a sum never notExists': {
    rule: { field: 'posts', aggregate: { mode: 'sum', field: 'views' }, operator: 'notExists' },
    ids: [],
    refuses: { sql: RELATION_AGGREGATES },
  },
  'an average notEquals a missing bind is the is-null sentinel, as on a field': {
    rule: {
      field: 'posts',
      aggregate: { mode: 'avg', field: 'views' },
      operator: 'notEquals',
      bind: 'q',
      bindOptional: true,
    },
    ids: [1],
    refuses: { sql: RELATION_AGGREGATES },
  },
  'an average negated with nothing to compare against holds where it has no number': {
    rule: {
      field: 'posts',
      aggregate: { mode: 'avg', field: 'views' },
      operator: 'notBetween',
      bind: 'q',
      bindOptional: true,
    },
    ids: [2, 3, 4, 5],
    refuses: { sql: RELATION_AGGREGATES },
  },
  'an average compared with nothing holds nowhere': {
    rule: {
      field: 'posts',
      aggregate: { mode: 'avg', field: 'views' },
      operator: 'greaterThan',
      bind: 'q',
      bindOptional: true,
    },
    ids: [],
    refuses: { sql: RELATION_AGGREGATES },
  },
  'the else of a negated average with nothing to compare against holds where it has a number': {
    rule: {
      if: {
        field: 'posts',
        aggregate: { mode: 'avg', field: 'views' },
        operator: 'notBetween',
        bind: 'q',
        bindOptional: true,
      },
      then: false,
      else: { field: 'id', operator: 'exists' },
    },
    ids: [1],
    refuses: { sql: RELATION_AGGREGATES },
  },
  'a Json array average exists': {
    rule: { field: 'meta.list', aggregate: { mode: 'avg' }, operator: 'exists' },
    ids: [1],
    refuses: { prisma: 'require aggregate.field' },
  },
  'a Json array average notExists': {
    rule: { field: 'meta.list', aggregate: { mode: 'avg' }, operator: 'notExists' },
    ids: [2, 3, 4, 5],
    refuses: { prisma: 'require aggregate.field' },
  },
  'Json array sum': {
    rule: { field: 'meta.list', aggregate: { mode: 'sum' }, operator: 'greaterThan', value: 1 },
    ids: [1],
    refuses: { prisma: 'require aggregate.field' },
  },
  'Json array avg of nothing is NULL, not 0': {
    rule: { field: 'meta.list', aggregate: { mode: 'avg' }, operator: 'equals', value: 0 },
    ids: [],
    refuses: { prisma: 'require aggregate.field' },
  },
  'Json array avg of nothing is NULL: notEquals 0 keeps it': {
    rule: { field: 'meta.list', aggregate: { mode: 'avg' }, operator: 'notEquals', value: 0 },
    ids: [1, 2, 3, 4, 5],
    refuses: { prisma: 'require aggregate.field' },
  },
  'an average equals null where it has no number, as a field does': {
    rule: {
      field: 'posts',
      aggregate: { mode: 'avg', field: 'views' },
      operator: 'equals',
      value: null,
    },
    ids: [2, 3, 4, 5],
    refuses: { sql: RELATION_AGGREGATES },
  },
  'an average notEquals null where it has one': {
    rule: {
      field: 'posts',
      aggregate: { mode: 'avg', field: 'views' },
      operator: 'notEquals',
      value: null,
    },
    ids: [1],
    refuses: { sql: RELATION_AGGREGATES },
  },
  // Prisma's _sum over only NULL items (user 3's one post) is NULL; the rule's sum is 0.
  'a sum never equals null': {
    rule: {
      field: 'posts',
      aggregate: { mode: 'sum', field: 'views' },
      operator: 'equals',
      value: null,
    },
    ids: [],
    refuses: { sql: RELATION_AGGREGATES },
  },
  'a sum always notEquals null': {
    rule: {
      field: 'posts',
      aggregate: { mode: 'sum', field: 'views' },
      operator: 'notEquals',
      value: null,
    },
    ids: [1, 2, 3, 4, 5],
    refuses: { sql: RELATION_AGGREGATES },
  },
  'the else of a sum equals null holds everywhere': {
    rule: {
      if: {
        field: 'posts',
        aggregate: { mode: 'sum', field: 'views' },
        operator: 'equals',
        value: null,
      },
      then: false,
      else: true,
    },
    ids: [1, 2, 3, 4, 5],
    refuses: { sql: RELATION_AGGREGATES },
  },
  'an average compared against a column: Prisma refuses it': {
    rule: {
      field: 'posts',
      aggregate: { mode: 'avg', field: 'views' },
      operator: 'lessThan',
      path: 'age',
    },
    ids: [1],
    refuses: { sql: RELATION_AGGREGATES, prisma: AGGREGATE_PATH },
  },
  'the else of an average compared against a column: Prisma refuses it': {
    rule: {
      if: {
        field: 'posts',
        aggregate: { mode: 'avg', field: 'views' },
        operator: 'lessThan',
        path: 'age',
      },
      then: false,
      else: true,
    },
    ids: [2, 3, 4, 5],
    refuses: { sql: RELATION_AGGREGATES, prisma: AGGREGATE_PATH },
  },
  'a relation average with coerceType: the column is numeric, the number compares as is': {
    rule: {
      field: 'posts',
      aggregate: { mode: 'avg', field: 'views' },
      operator: 'lessThan',
      value: 8,
      coerceType: 'Float',
    },
    ids: [1],
    refuses: { sql: RELATION_AGGREGATES },
  },
  'a Json array average compared against a column': {
    rule: { field: 'meta.list', aggregate: { mode: 'avg' }, operator: 'lessThan', path: 'age' },
    ids: [1],
    refuses: { prisma: AGGREGATE_PATH },
  },
};

test('an average of a text field: check and Prisma both refuse it', async () => {
  const result = await rails.run(
    rule({ field: 'posts', aggregate: { mode: 'avg', field: 'title' }, operator: 'exists' }),
  );
  expect(result.check).toContain('must be a finite number');
  expect(result.prisma).toContain('must be a numeric scalar');
});

describe('the rule matrix', () => {
  for (const [name, { rule: r, ids, options, refuses = {} }] of Object.entries(MATRIX))
    test(name, async () => {
      const result = await rails.run(rule(r), options);
      expect(result.check).toEqual(ids);
      for (const rail of ['sql', 'prisma'] as const) {
        const refusal = refuses[rail];
        if (refusal) expect(result[rail]).toContain(refusal);
        else expect(result[rail]).toEqual(ids);
      }
    });
});

describe('validateRule refuses an aggregate over a field toSql cannot add up', () => {
  const schema = { map, model: 'User' };
  const over = (field: string, mode: string, item?: string) =>
    rule({ field, aggregate: { mode, field: item }, operator: 'greaterThan', value: 5 });
  const modes = ['sum', 'avg'];

  test.each(modes)('%s over a relation, in the words toSql throws', (mode) => {
    for (const field of ['posts', 'org', 'org.users', 'org.users.posts']) {
      const aggregate = over(field, mode, 'id');
      const { errors } = validateRule(aggregate, { ...schema, target: 'toSql' });
      expect(errors).toMatchObject([{ path: '$.field', code: 'unsupported_sql_aggregate_field' }]);
      expect(errors[0].message).toContain(RELATION_AGGREGATES);
      expect(() => toSql(aggregate, schema)).toThrow(errors[0].message);
    }
  });

  test.each(modes)('%s over a relation is valid for check() and toPrisma', (mode) => {
    for (const field of ['posts', 'org.users'])
      for (const target of ['check', 'toPrisma'] as const)
        expect(validateRule(over(field, mode, 'id'), { ...schema, target }).errors).toEqual([]);
  });

  test.each(modes)('%s over a list column or a Json array is valid for toSql', (mode) => {
    for (const aggregate of [
      over('scores', mode),
      over('meta.list', mode),
      over('meta.list', mode, 'x'),
      over('org.settings.limits', mode),
    ]) {
      expect(validateRule(aggregate, { ...schema, target: 'toSql' }).errors).toEqual([]);
      expect(() => toSql(aggregate, schema)).not.toThrow();
    }
  });
});

describe('a narrowed array rule compiles on Prisma', () => {
  // The clamp reads only posts with views; narrowRule puts it in the rule's window filter.
  const lens = { maps: { app: map }, mapName: 'app', model: 'User' };
  const narrowing = {
    parent: lens,
    root: { relations: { posts: { where: { field: 'views', operator: 'exists' } } } },
  };
  const narrowed = (r: object) => narrowRule(rule(r), narrowing as never);

  test('all over the visible posts', async () => {
    const result = await rails.run(
      narrowed({
        field: 'posts',
        arrayOperator: 'all',
        condition: { field: 'title', operator: 'equals', value: 'hello' },
      }),
    );
    expect(result.check).toEqual([2, 3, 4, 5]);
    expect(result.prisma).toEqual([2, 3, 4, 5]);
  });

  test('any and atLeast over the visible posts', async () => {
    const any = await rails.run(
      narrowed({
        field: 'posts',
        arrayOperator: 'any',
        condition: { field: 'title', operator: 'equals', value: 'Hi' },
      }),
    );
    expect(any.check).toEqual([]);
    expect(any.prisma).toEqual([]);
    const two = await rails.run(
      narrowed({ field: 'posts', arrayOperator: 'atLeast', count: 2, condition: true }),
    );
    expect(two.check).toEqual([1]);
    expect(two.prisma).toEqual([1]);
  });
});

// A Json value that isn't an array, under an aggregate: a data error, which check() raises and
// SQL, which can't raise per row, reads as an empty array — as it does for an array rule's
// empty / notEmpty (README, Where the Rails Differ).
describe('an aggregate over a Json value that is not an array', () => {
  let odd: Awaited<ReturnType<typeof openRails>>;
  beforeAll(async () => {
    odd = await openRails(`
      INSERT INTO users (id, meta, tags) VALUES (6, '{"list":"abc"}', '{}'), (7, '{"list":{"x":1}}', '{}');
    `);
  });
  const cases: [string, object, number[]][] = [
    ['sum', { aggregate: { mode: 'sum' }, operator: 'equals', value: 0 }, [2, 3, 4, 5, 6, 7]],
    ['avg', { aggregate: { mode: 'avg' }, operator: 'notExists' }, [2, 3, 4, 5, 6, 7]],
    [
      'avg negated',
      { aggregate: { mode: 'avg' }, operator: 'notEquals', value: 2 },
      [2, 3, 4, 5, 6, 7],
    ],
  ];
  for (const [name, r, ids] of cases)
    test(name, async () => {
      const result = await odd.run(rule({ field: 'meta.list', ...r }));
      expect(result.check).toBe('throws: meta.list must be an array');
      expect(result.sql).toEqual(ids);
      expect(result.prisma).toContain('require aggregate.field');
    });
  test('as an array rule reads it: notEmpty holds on an array only', async () => {
    const result = await odd.run(rule({ field: 'meta.list', arrayOperator: 'notEmpty' }));
    expect(result.check).toBe('throws: meta.list must be an array');
    expect(result.sql).toEqual([1]);
    expect(result.prisma).toEqual([1]);
  });
  // Prisma has no filter for "not an array": its empty keeps only NULL, absent and [] values.
  test('as an array rule reads it: empty, which Prisma reads without the non-arrays', async () => {
    const result = await odd.run(rule({ field: 'meta.list', arrayOperator: 'empty' }));
    expect(result.check).toBe('throws: meta.list must be an array');
    expect(result.sql).toEqual([2, 3, 4, 5, 6, 7]);
    expect(result.prisma).toEqual([2, 3, 4, 5]);
  });
});

// Numbers stored as strings: an aggregate rule's coerceType parses each item, as SQL's ::numeric
// does; without it check() refuses them (README, Where the Rails Differ).
describe('an aggregate over numbers stored as strings', () => {
  let strings: Awaited<ReturnType<typeof openRails>>;
  beforeAll(async () => {
    strings = await openRails(`
      UPDATE users SET tags = '{}';
      INSERT INTO users (id, meta, tags) VALUES (6, '{"list":["1","2.5"]}', '{"1","2.5"}'), (7, '{"list":["4",null]}', '{}');
    `);
  });
  const list = (r: object) => rule({ field: 'meta.list', ...r });
  test('with coerceType, every rail adds them', async () => {
    const result = await strings.run(
      list({ aggregate: { mode: 'sum' }, operator: 'between', value: [3, 4], coerceType: 'Float' }),
    );
    expect(result.check).toEqual([6, 7]);
    expect(result.sql).toEqual([6, 7]);
    expect(result.prisma).toContain('require aggregate.field');
  });
  test('with coerceType, an average and its negation', async () => {
    for (const [operator, ids] of [
      ['lessThan', [1, 6]],
      ['notEquals', [1, 2, 3, 4, 5, 6]],
    ] as const) {
      const result = await strings.run(
        list({ aggregate: { mode: 'avg' }, operator, value: 4, coerceType: 'Int' }),
      );
      expect(result.check).toEqual([...ids]);
      expect(result.sql).toEqual([...ids]);
    }
  });
  test('with coerceType, a native String list adds as SQL casts it', async () => {
    const result = await strings.run(
      rule({
        field: 'tags',
        aggregate: { mode: 'sum' },
        operator: 'equals',
        value: 3.5,
        coerceType: 'Float',
      }),
    );
    expect(result.check).toEqual([6]);
    expect(result.sql).toEqual([6]);
  });
  test('without it, check() refuses them and SQL casts them', async () => {
    const result = await strings.run(
      list({ aggregate: { mode: 'sum' }, operator: 'greaterThan', value: 3 }),
    );
    expect(result.check).toContain('must be a finite number');
    expect(result.sql).toEqual([1, 6, 7]);
  });
});
