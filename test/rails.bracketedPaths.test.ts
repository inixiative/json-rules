import { beforeAll, describe, expect, test } from 'bun:test';
import {
  type Condition,
  check,
  createLens,
  type LensFieldMap,
  type LensNarrowing,
  toPrisma,
  toSql,
} from '../index';
import { formatPathSegments, pathSegments } from '../src/scope';
import { agree, map, openRails } from './rails/harness';
import { scratchDatabase } from './rails/scratchDatabase';

// Users 6–9: a key with a dot in it beside the path it would read split; an array under a key and
// at the top; keys that are numbers, hold quotes, or are empty.
const SEED = `
INSERT INTO users (id, name, meta, tags) VALUES
  (6, 'Fay', '{"a.b":"x","a":{"b":"y"},"rows":[{"amount":1},{"amount":4}]}', '{}'),
  (7, 'Gus', '{"a.b":"y","a":{"b":"x"},"rows":[{"amount":9}]}', '{}'),
  (8, 'Hal', '{"it''s [0]":"x","0":"x","":"x","list":[9]}', '{}'),
  (9, 'Ivy', '["x","y"]', '{}');
`;
const ALL = [1, 2, 3, 4, 5, 6, 7, 8, 9];

let rails: Awaited<ReturnType<typeof openRails>>;
beforeAll(async () => {
  rails = await openRails(SEED);
});

describe('a Json path in brackets reads the same key on every rail', () => {
  const holding: [field: string, value: unknown, ids: number[]][] = [
    ['meta["a.b"]', 'x', [6]],
    ['meta.a.b', 'x', [1, 7]],
    ['meta["it\'s [0]"]', 'x', [8]],
    ['meta[""]', 'x', [8]],
    ['meta[0]', 'x', [8, 9]],
    ['meta.0', 'x', [8, 9]],
    ['meta.list[0]', 1, [1]],
    ['meta["list"][2]', 3, [1]],
    ['meta.rows[1].amount', 4, [6]],
    ['["meta"]["rows"][0]["amount"]', 9, [7]],
  ];
  for (const [field, value, ids] of holding)
    test(field, async () => {
      const run = (operator: string) => rails.run({ field, operator, value } as Condition);
      expect(await run('equals')).toEqual(agree(ids));
      expect(await run('notEquals')).toEqual(agree(ALL.filter((id) => !ids.includes(id))));
    });

  test('a column named in brackets', async () => {
    const rule = { field: '["name"]', operator: 'equals', value: 'Ivy' } as Condition;
    expect(await rails.run(rule)).toEqual(agree([9]));
  });

  test('a lens clamp on one hides the same rows', async () => {
    const lens = createLens({ maps: { app: map }, mapName: 'app', model: 'User' });
    const clamped = (field: string, value: unknown): LensNarrowing => ({
      parent: lens,
      root: { where: { field, operator: 'notEquals', value } as Condition },
    });
    const shown = (field: string, value: unknown) =>
      rails.run(true, { lens: clamped(field, value) });
    expect(await shown('meta["a.b"]', 'x')).toEqual(agree([1, 2, 3, 4, 5, 7, 8, 9]));
    expect(await shown('meta.list[0]', 9)).toEqual(agree([1, 2, 3, 4, 5, 6, 7, 9]));
  });

  test('a column a rule compares with, named in brackets', async () => {
    const taller = { field: 'age', operator: 'greaterThan', path: '["id"]' } as Condition;
    expect(await rails.run(taller)).toEqual(agree([1, 3, 4, 5]));
    const same = { field: 'createdAt', dateOperator: 'onOrAfter', path: '["createdAt"]' };
    expect(await rails.run(same as Condition)).toEqual(agree([1, 3, 4]));
  });

  test('the field a relation aggregate adds up', async () => {
    const run = (rule: object) => rails.run({ field: 'posts', ...rule } as Condition);
    const sum = { aggregate: { mode: 'sum', field: '["views"]' }, operator: 'equals', value: 15 };
    const avg = { aggregate: { mode: 'avg', field: '["views"]' }, operator: 'exists' };
    expect(await run(sum)).toMatchObject({ check: [1], prisma: [1] });
    expect(await run(avg)).toMatchObject({ check: [1], prisma: [1] });
  });

  test('a key that holds a line break is written back as it was read', () => {
    for (const key of ['k"\nz', 'a.b\r\n', '[\u2028]'])
      expect(pathSegments(formatPathSegments(['meta', key]))).toEqual(['meta', key]);
  });

  test('dots and brackets alone name no column', () => {
    const sum = { field: 'meta.rows', operator: 'equals', value: 1 };
    for (const field of ['.', '[]'])
      expect(() =>
        toSql({ ...sum, aggregate: { mode: 'sum', field } } as Condition, { map, model: 'User' }),
      ).toThrow(`Field '${field}' names no column`);
    for (const field of ['.', '[]', '..'])
      for (const options of [undefined, { map, model: 'User' }]) {
        const rule = { field, operator: 'equals', value: 1 } as Condition;
        expect(() => toSql(rule, options)).toThrow(`Field '${field}' names no column`);
        expect(() => toPrisma(rule, options)).toThrow(`Field '${field}' names no column`);
      }
  });

  test('the field an aggregate adds up', async () => {
    const sum = (field: string) =>
      rails.run({
        field: 'meta.rows',
        aggregate: { mode: 'sum', field },
        operator: 'equals',
        value: 5,
      } as Condition);
    const [plain, bracketed] = [await sum('amount'), await sum('["amount"]')];
    expect([plain.check, plain.sql]).toEqual([[6], [6]]);
    expect([bracketed.check, bracketed.sql]).toEqual([[6], [6]]);
  });
});

describe('names with a dot in them', () => {
  const int = { kind: 'scalar', type: 'Int', isRequired: false } as const;
  const string = { kind: 'scalar', type: 'String', isRequired: false } as const;
  const id = { kind: 'scalar', type: 'Int', isId: true, isRequired: true } as const;
  const dotted: LensFieldMap = {
    models: {
      User: {
        fields: {
          id,
          'full.name': string,
          'home.id': int,
          'home.org': {
            kind: 'object',
            type: 'Org',
            isRequired: false,
            fromFields: ['home.id'],
            toFields: ['id'],
          },
          homeId: int,
          home: {
            kind: 'object',
            type: 'Home',
            isRequired: false,
            fromFields: ['homeId'],
            toFields: ['id'],
          },
        },
      },
      Home: {
        fields: {
          id,
          orgId: int,
          org: {
            kind: 'object',
            type: 'Org',
            isRequired: false,
            fromFields: ['orgId'],
            toFields: ['id'],
          },
        },
      },
      Org: {
        fields: {
          id,
          code: { kind: 'scalar', type: 'String', isRequired: true },
          'legal.name': string,
          settings: { kind: 'scalar', type: 'Json', isRequired: false },
        },
      },
    },
  };
  const equals = (field: string) => ({ field, operator: 'equals', value: 'x' }) as Condition;
  const prismaWhere = (rule: Condition) =>
    toPrisma(rule, { map: dotted, model: 'User' }).steps.at(-1);
  const sqlOf = (rule: Condition) => toSql(rule, { map: dotted, model: 'User' }).sql;

  test('read the same rows in SQL as in check()', async () => {
    const db = await scratchDatabase();
    await db.exec(`
      CREATE TABLE "Org" (id int, code text, "legal.name" text, settings jsonb);
      CREATE TABLE "User" (id int, "full.name" text, "home.id" int);
      INSERT INTO "Org" VALUES (1, 'a', 'x', '{"billing.closed":"x"}'), (2, 'b', 'y', '{"billing":{"closed":"x"}}');
      INSERT INTO "User" VALUES (1, 'x', 1), (2, 'y', 2), (3, NULL, NULL);
    `);
    const orgs = [
      { id: 1, code: 'a', 'legal.name': 'x', settings: { 'billing.closed': 'x' } },
      { id: 2, code: 'b', 'legal.name': 'y', settings: { billing: { closed: 'x' } } },
    ];
    const rows = [
      { id: 1, 'full.name': 'x', 'home.id': 1, 'home.org': orgs[0] },
      { id: 2, 'full.name': 'y', 'home.id': 2, 'home.org': orgs[1] },
      { id: 3, 'full.name': null, 'home.id': null, 'home.org': null },
    ];
    const run = async (field: string, operator: string, value: unknown) => {
      const rule = { field, operator, value } as Condition;
      const { sql, params, joins } = toSql(rule, { map: dotted, model: 'User' });
      const query = `SELECT t0.id FROM "User" t0 ${joins.join(' ')} WHERE ${sql} ORDER BY 1`;
      const found = await db.query<{ id: number }>(query, params);
      expect(found.rows.map((row) => row.id)).toEqual(
        rows.filter((row) => check(rule, row) === true).map((row) => row.id),
      );
      return found.rows.map((row) => row.id);
    };
    for (const [field, value] of [
      ['["full.name"]', 'x'],
      ['["home.id"]', 1],
      ['["home.org"].id', 1],
      ['["home.org"]["legal.name"]', 'x'],
      ['["home.org"].settings["billing.closed"]', 'x'],
    ] as const) {
      expect(await run(field, 'equals', value)).toEqual([1]);
      expect(await run(field, 'notEquals', value)).toEqual([2, 3]);
    }
  });

  test('are not the relations their parts name', () => {
    const where = JSON.stringify(
      prismaWhere({
        all: [
          equals('["home.org"].code'),
          { field: 'home.org.code', operator: 'notEquals', value: 'y' },
        ],
      } as Condition),
    );
    expect(where).toContain('{"org":{"is":null}}');
  });

  test('are one name in SQL', () => {
    expect(sqlOf(equals('["full.name"]'))).toBe('"t0"."full.name" = $1');
    expect(sqlOf(equals('["home.org"]["legal.name"]'))).toBe('"t1"."legal.name" = $1');
    expect(sqlOf({ field: '["home.org"].id', operator: 'equals', value: 1 })).toBe(
      '"t0"."home.id" = $1',
    );
    expect(toSql(equals('["full.name"]')).sql).toContain('"full.name"');
  });

  test('are one name in a Prisma where', () => {
    expect(prismaWhere(equals('["full.name"]'))).toMatchObject({
      where: { 'full.name': { equals: 'x' } },
    });
    expect(prismaWhere(equals('["home.org"].settings["billing.closed"]'))).toMatchObject({
      where: { 'home.org': { settings: { path: ['billing.closed'], equals: 'x' } } },
    });
    const absent = prismaWhere({ field: '["home.org"].code', operator: 'notEquals', value: 'x' });
    expect(JSON.stringify(absent)).toContain('{"home.org":{"is":null}}');
  });

  test('a required column in brackets exists where its row does', () => {
    const exists = (field: string) => prismaWhere({ field, operator: 'exists' } as Condition);
    const throughHome = exists('["home.org"].code');
    expect(exists('["home.org"]["code"]')).toEqual(throughHome);
    expect(throughHome).toMatchObject({ where: { 'home.org': { is: {} } } });
  });
});
