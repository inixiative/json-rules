import { beforeAll, describe, expect, it, test } from 'bun:test';
import {
  ArrayOperator,
  type Condition,
  check,
  evaluateValue,
  simplifyCondition,
  toPrisma,
  toSql,
  toWhereSql,
  validateRule,
} from '../index';
import { negate } from '../src/negate';
import { getWhere } from './fixtures/helpers';
import {
  whereSqlColumns as columns,
  whereSqlMaps as maps,
  whereSqlTables as tables,
} from './fixtures/whereSql';
import { map, openRails } from './rails/harness';

// An element-wise array rule's condition: `true` and `false` are conditions, `undefined` is a
// missing one (`missing_condition`), and `null` or any other non-object is not a condition
// (`invalid_condition`). Every rail reads them the same way.

const ELEMENTWISE = [ArrayOperator.any, ArrayOperator.all, ArrayOperator.none] as const;
const rule = (field: string, arrayOperator: ArrayOperator, condition: unknown): Condition =>
  ({ field, arrayOperator, condition }) as Condition;
const MISSING = /requires a condition to check against array elements/;
const INVALID = /Condition must be a boolean or object/;

let rails: Awaited<ReturnType<typeof openRails>>;
beforeAll(async () => {
  rails = await openRails();
});

// Fixture (test/rails/harness.ts): users 1 and 3 have posts, 2, 4 and 5 have none; 4 and 5 have
// no org, so `org.users` reads as empty for them.
describe('a constant condition: check() and an executed toPrisma agree', () => {
  const ALL = [1, 2, 3, 4, 5];
  const cases: [string, ArrayOperator, boolean, number[], number[]][] = [
    ['any false', ArrayOperator.any, false, [], []],
    ['any true', ArrayOperator.any, true, [1, 3], [1, 2, 3]],
    ['none false', ArrayOperator.none, false, ALL, ALL],
    ['none true', ArrayOperator.none, true, [2, 4, 5], [4, 5]],
    ['all false', ArrayOperator.all, false, [2, 4, 5], [4, 5]],
    ['all true', ArrayOperator.all, true, ALL, ALL],
  ];
  for (const [name, operator, condition, overPosts, overOrgUsers] of cases) {
    test(`${name} over a to-many relation`, async () => {
      const result = await rails.run(rule('posts', operator, condition));
      expect(result.check).toEqual(overPosts);
      expect(result.prisma).toEqual(overPosts);
    });
    test(`${name} behind an absent to-one relation`, async () => {
      const result = await rails.run(rule('org.users', operator, condition));
      expect(result.check).toEqual(overOrgUsers);
      expect(result.prisma).toEqual(overOrgUsers);
    });
  }
});

describe('toPrisma folds a constant that holds on every row or none', () => {
  const where = (field: string, operator: ArrayOperator, condition: boolean) =>
    getWhere(toPrisma(rule(field, operator, condition), { map, model: 'User' }));

  it('any: false matches nothing, with no relation filter', () => {
    expect(where('posts', ArrayOperator.any, false)).toEqual({ OR: [] });
    expect(where('org.users', ArrayOperator.any, false)).toEqual({ OR: [] });
  });

  it('none: false and all: true match every row', () => {
    for (const field of ['posts', 'org.users']) {
      expect(where(field, ArrayOperator.none, false)).toEqual({});
      expect(where(field, ArrayOperator.all, true)).toEqual({});
    }
  });

  it('all: false, any: true and none: true still read the relation', () => {
    expect(where('posts', ArrayOperator.all, false)).toEqual({ posts: { none: {} } });
    expect(where('posts', ArrayOperator.any, true)).toEqual({ posts: { some: {} } });
    expect(where('posts', ArrayOperator.none, true)).toEqual({ posts: { none: {} } });
  });

  it('a constant never lifts a refusal that runs before the fold', () => {
    const opts = { map, model: 'User' };
    for (const operator of ELEMENTWISE)
      for (const condition of [true, false]) {
        expect(() => toPrisma({ arrayOperator: operator, condition } as Condition, opts)).toThrow(
          /field/,
        );
        expect(() => toPrisma(rule('tags', operator, condition), opts)).toThrow(
          /has no Prisma form/,
        );
        expect(() => toPrisma(rule('meta.list', operator, condition), opts)).toThrow(
          /has no Prisma form/,
        );
        expect(() => toPrisma(rule('posts.author.posts', operator, condition), opts)).toThrow(
          /reads through the to-many relation 'posts'/,
        );
      }
  });
});

describe('an array rule over a declared field that is not a list: every rail refuses it', () => {
  for (const operator of ELEMENTWISE)
    for (const condition of [true, false, { field: 'title', operator: 'exists' }]) {
      test(`${operator} over a String column, condition ${JSON.stringify(condition)}`, async () => {
        const result = await rails.run(rule('name', operator, condition));
        expect(result.check).toContain('name must be an array');
        expect(result.prisma).toContain("needs a list, but 'name' is a single String value");
      });
      test(`${operator} over a to-one relation, condition ${JSON.stringify(condition)}`, async () => {
        const result = await rails.run(rule('org', operator, condition));
        expect(result.check).toContain('org must be an array');
        expect(result.prisma).toContain("needs a list, but 'org' is a to-one relation");
      });
    }
});

// The fold is canonicalisation: an unfolded `some: { OR: [] }` already executes as check() reads
// it. The aggregate's condition is where `false` was read as "no condition" before 4.9.1.
describe('the single-value refusal names what the rule wrote', () => {
  const opts = { map, model: 'User' };
  it('a count operator is named as written, not as its presence rewrite', () => {
    expect(() =>
      toPrisma(
        { field: 'name', arrayOperator: 'atLeast', count: 1, condition: true } as Condition,
        opts,
      ),
    ).toThrow("arrayOperator 'atLeast' needs a list, but 'name' is a single String value");
    expect(() =>
      toPrisma(
        { field: 'org', arrayOperator: 'atLeast', count: 2, condition: true } as Condition,
        opts,
      ),
    ).toThrow("arrayOperator 'atLeast' needs a list, but 'org' is a to-one relation");
  });
  it('a path through a to-many relation keeps the message that names the relation', () => {
    for (const field of ['posts.title', 'posts.author'])
      expect(() => toPrisma(rule(field, ArrayOperator.any, true), opts)).toThrow(
        /reads through the to-many relation 'posts'/,
      );
  });
});

describe("an aggregate's condition: false reads no item, null is invalid", () => {
  const sum = (condition: unknown) =>
    ({
      field: 'posts',
      aggregate: { mode: 'sum', field: 'views' },
      condition,
      operator: 'greaterThan',
      value: 0,
    }) as Condition;

  test('no condition, and true, sum every post', async () => {
    expect(await rails.run(sum(undefined))).toMatchObject({ check: [1], prisma: [1] });
    expect(await rails.run(sum(true))).toMatchObject({ check: [1], prisma: [1] });
  });
  test('false sums no post', async () => {
    expect(await rails.run(sum(false))).toMatchObject({ check: [], prisma: [] });
  });
  test('null is invalid on every rail that reads it', async () => {
    expect(validateRule(sum(null)).errors.map((e) => e.code)).toEqual(['invalid_condition']);
    const result = await rails.run(sum(null));
    expect(result.check).toContain('Condition must be a boolean or object');
    expect(result.prisma).toContain('Condition must be a boolean or object');
  });
});

describe("a window's filter: false keeps no item, null is invalid", () => {
  const notEmpty = (filter: unknown) =>
    ({ field: 'posts', arrayOperator: ArrayOperator.notEmpty, filter }) as Condition;
  const empty = (filter: unknown) =>
    ({ field: 'posts', arrayOperator: ArrayOperator.empty, filter }) as Condition;
  const sum = (filter: unknown) =>
    ({
      field: 'posts',
      aggregate: { mode: 'sum', field: 'views' },
      filter,
      operator: 'greaterThan',
      value: 0,
    }) as Condition;

  test('no filter, and true, keep every post across check and toPrisma', async () => {
    expect(await rails.run(notEmpty(undefined))).toMatchObject({ check: [1, 3], prisma: [1, 3] });
    expect(await rails.run(notEmpty(true))).toMatchObject({ check: [1, 3], prisma: [1, 3] });
    expect(await rails.run(sum(undefined))).toMatchObject({ check: [1], prisma: [1] });
    expect(await rails.run(sum(true))).toMatchObject({ check: [1], prisma: [1] });
  });

  test('filter: false keeps no post on array rules, aggregate rules, and evaluateValue', async () => {
    expect(await rails.run(notEmpty(false))).toMatchObject({ check: [], prisma: [] });
    expect(await rails.run(empty(false))).toMatchObject({
      check: [1, 2, 3, 4, 5],
      prisma: [1, 2, 3, 4, 5],
    });
    expect(await rails.run(sum(false))).toMatchObject({ check: [], prisma: [] });
    expect(
      evaluateValue(
        { field: 'posts', aggregate: { mode: 'sum', field: 'views' }, filter: false },
        { posts: [{ views: 10 }] },
      ),
    ).toBe(0);
  });

  test('simplifyCondition(filter: { any: [] }) preserves check() semantics', () => {
    const row = { posts: [{ views: 10 }] };
    const rules: Condition[] = [
      { field: 'posts', arrayOperator: ArrayOperator.notEmpty, filter: { any: [] } },
      { field: 'posts', arrayOperator: ArrayOperator.empty, filter: { any: [] } },
      {
        field: 'posts',
        aggregate: { mode: 'sum', field: 'views' },
        filter: { any: [] },
        operator: 'greaterThan',
        value: 0,
      },
    ];
    for (const r of rules) {
      const simplified = simplifyCondition(r);
      expect(check(simplified, row) === true).toBe(check(r, row) === true);
    }
  });

  test('filter: null is invalid on check (including empty, null, and missing collections) and toPrisma', async () => {
    expect(validateRule(notEmpty(null)).errors.map((e) => e.code)).toEqual(['invalid_condition']);
    expect(validateRule(sum(null)).errors.map((e) => e.code)).toEqual(['invalid_condition']);
    for (const r of [notEmpty(null), empty(null), sum(null)]) {
      const result = await rails.run(r);
      expect(result.check).toContain('Condition must be a boolean or object');
      expect(result.prisma).toContain('Condition must be a boolean or object');
      for (const row of [{ posts: [] }, { posts: null }, {}]) {
        expect(() => check(r, row)).toThrow(INVALID);
      }
    }
    expect(() =>
      evaluateValue(
        { field: 'posts', aggregate: { mode: 'sum', field: 'views' }, filter: null as never },
        { posts: [] },
      ),
    ).toThrow(INVALID);
  });
});

describe('a missing or invalid condition throws by name on every rail', () => {
  const sqlOptions = { map, model: 'User' } as never;
  const whereSqlOptions = { columns, tables, map: { maps }, mapName: 'app', model: 'Shopper' };
  const compile = {
    toPrisma: (r: Condition) => toPrisma(r, { map, model: 'User' }),
    toSql: (r: Condition) => toSql(r, sqlOptions),
  };

  for (const operator of ELEMENTWISE) {
    it(`${operator}: undefined is missing, null is invalid`, () => {
      expect(validateRule(rule('posts', operator, undefined)).errors[0]?.code).toBe(
        'missing_condition',
      );
      expect(validateRule(rule('posts', operator, null)).errors[0]?.code).toBe('invalid_condition');

      // check() reads the condition only when there is an element to read it against.
      const row = { posts: [{ title: 'a' }] };
      expect(() => check(rule('posts', operator, undefined), row)).toThrow(MISSING);
      expect(() => check(rule('posts', operator, null), row)).toThrow(INVALID);

      expect(() => compile.toPrisma(rule('posts', operator, undefined))).toThrow(MISSING);
      expect(() => compile.toPrisma(rule('posts', operator, null))).toThrow(INVALID);
    });
  }

  it('null anywhere in a rule is invalid, not a TypeError', () => {
    const nested = [null, { all: [null] }, { any: [{ field: 'name', operator: 'exists' }, null] }];
    // check() is lazy: the row carries no `name`, so every arm before the null fails and it is read.
    for (const condition of nested as Condition[]) {
      expect(() => check({ all: [true, condition] } as Condition, {})).toThrow(INVALID);
      expect(() => compile.toPrisma(condition)).toThrow(INVALID);
      expect(() => compile.toSql(condition)).toThrow(INVALID);
      expect(() => negate(condition)).toThrow(INVALID);
    }
  });

  it('toWhereSql: null anywhere in a rule is invalid', () => {
    const nested = [
      null,
      { all: [null] },
      { any: [{ field: 'affiliation', operator: 'exists' }, null] },
    ];
    for (const condition of nested as Condition[])
      expect(() => toWhereSql(condition, whereSqlOptions as never)).toThrow(INVALID);
  });

  it('a number, string or array is invalid too', () => {
    for (const condition of [0, 'x', []] as unknown as Condition[]) {
      expect(() => compile.toPrisma(condition)).toThrow(INVALID);
      expect(() => compile.toSql(condition)).toThrow(INVALID);
      expect(() => toWhereSql(condition, whereSqlOptions as never)).toThrow(INVALID);
      expect(() => negate(condition)).toThrow(INVALID);
      expect(() => check({ all: [condition] } as Condition, {})).toThrow(INVALID);
    }
  });

  it('a null branch of if / then / else is invalid', () => {
    for (const condition of [
      { if: null, then: true },
      { if: true, then: null },
      { if: false, then: true, else: null },
    ] as unknown as Condition[]) {
      expect(() => check(condition, {})).toThrow(INVALID);
      expect(() => compile.toPrisma(condition)).toThrow(INVALID);
      expect(() => compile.toSql(condition)).toThrow(INVALID);
    }
  });

  it('an object naming two kinds stays ambiguous', () => {
    const twoKinds = { all: [], any: [] } as unknown as Condition;
    expect(() => compile.toPrisma(twoKinds)).toThrow(/exactly one of/);
    expect(() => check(twoKinds, {})).toThrow(/exactly one of/);
  });
});
