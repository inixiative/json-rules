import { describe, expect, it } from 'bun:test';
import { PGlite } from '@electric-sql/pglite';
import {
  type Condition,
  check,
  DateOperator,
  Operator,
  simplifyCondition,
  toSql,
  toWhereSql,
} from '../index';
import type { LensFieldMap } from '../src/fieldMap/types';

const map: LensFieldMap = {
  models: {
    User: {
      fields: {
        id: { kind: 'scalar', type: 'String', isRequired: true },
        status: { kind: 'scalar', type: 'String', isRequired: true },
        createdAt: { kind: 'scalar', type: 'DateTime', isRequired: true },
        bio: { kind: 'scalar', type: 'String', isRequired: false },
        meta: { kind: 'scalar', type: 'Json', isRequired: false },
        org: { kind: 'object', type: 'Org', isRequired: false },
      },
    },
    Org: {
      fields: {
        id: { kind: 'scalar', type: 'String', isRequired: true },
        name: { kind: 'scalar', type: 'String', isRequired: true },
      },
    },
  },
} as never;

describe('toSql optimizations', () => {
  it('folds TRUE/FALSE, deduplicates arms, and rolls back params and joins on dropped branches', async () => {
    const a = { field: 'status', operator: Operator.equals, value: 'active' };
    const b = { field: 'bio', operator: Operator.equals, value: 'hello' };
    const joined = { field: 'org.name', operator: Operator.equals, value: 'Acme' };

    expect(toSql({ all: [a, true, a] })).toEqual({
      sql: '"status" = $1',
      params: ['active'],
      joins: [],
    });
    expect(toSql({ all: [a, false] })).toEqual({
      sql: 'FALSE',
      params: [],
      joins: [],
    });
    expect(toSql({ all: [joined, false] }, { map, model: 'User' })).toEqual({
      sql: 'FALSE',
      params: [],
      joins: [],
    });
    expect(toSql({ any: [a, false, a] })).toEqual({
      sql: '"status" = $1',
      params: ['active'],
      joins: [],
    });
    expect(toSql({ any: [a, true] })).toEqual({
      sql: 'TRUE',
      params: [],
      joins: [],
    });
    expect(toSql({ any: [{ all: [a, false] }, b] })).toEqual({
      sql: '"bio" = $1',
      params: ['hello'],
      joins: [],
    });
    expect(toSql({ if: false, then: a, else: b })).toEqual({
      sql: '"bio" = $1',
      params: ['hello'],
      joins: [],
    });
    expect(toSql({ if: true, then: a, else: b })).toEqual({
      sql: '"status" = $1',
      params: ['active'],
      joins: [],
    });
    expect(toSql({ if: a, then: true, else: true })).toEqual({
      sql: 'TRUE',
      params: [],
      joins: [],
    });
    expect(toSql({ if: a, then: false, else: false })).toEqual({
      sql: 'FALSE',
      params: [],
      joins: [],
    });

    // Execute folded queries directly against PGlite to verify $1..$N parameter alignment.
    const db = new PGlite();
    await db.exec(`CREATE TABLE users (id int primary key, status text, bio text)`);
    await db.query(`INSERT INTO users VALUES (1, 'active', 'hello'), (2, 'idle', 'hello')`);
    for (const cond of [
      { all: [a, false] },
      { any: [a, true] },
      { any: [{ all: [a, false] }, b] },
      { if: false, then: a, else: b },
      { if: a, then: true, else: true },
    ]) {
      const { sql, params } = toSql(cond);
      const res = await db.query(`SELECT id FROM users WHERE ${sql} ORDER BY id`, params);
      expect(res.rows.length).toBeGreaterThanOrEqual(0);
    }
    await db.close();
  });

  it('omits redundant OR IS NULL on root isRequired:true columns, keeps it on nullable/joined', () => {
    const req = toSql(
      { field: 'status', operator: Operator.notEquals, value: 'archived' },
      { map, model: 'User' },
    );
    expect(req.sql).toBe('"t0"."status" <> $1');

    const nullable = toSql(
      { field: 'bio', operator: Operator.notEquals, value: 'x' },
      { map, model: 'User' },
    );
    expect(nullable.sql).toBe('("t0"."bio" <> $1 OR "t0"."bio" IS NULL)');

    // Joined hop (even if target column is isRequired:true) can be NULL via LEFT JOIN.
    const joined = toSql(
      { field: 'org.name', operator: Operator.notEquals, value: 'Acme' },
      { map, model: 'User' },
    );
    expect(joined.sql).toContain('IS NULL');
  });

  it('lowercases compile-time caseInsensitive literals in JS for index-friendly LIKE/=', () => {
    const res = toSql({
      field: 'name',
      operator: Operator.startsWith,
      value: 'Acme',
      caseInsensitive: true,
    });
    expect(res.sql).toBe('LOWER("name") LIKE $1');
    expect(res.params).toEqual(['acme%']);
  });

  it('uses = ANY($1::jsonb[]) for multi-value JSONB in/notIn and agrees with check() on PGlite', async () => {
    const db = new PGlite();
    await db.exec(`CREATE TABLE items (id int primary key, meta jsonb)`);
    const rows = [
      { id: 1, meta: { tag: 'Alpha' } },
      { id: 2, meta: { tag: 'beta' } },
      { id: 3, meta: { tag: 42 } },
      { id: 4, meta: { tag: null } },
      { id: 5, meta: {} },
      { id: 6, meta: null },
    ];
    for (const r of rows) {
      await db.query(`INSERT INTO items (id, meta) VALUES ($1, $2::jsonb)`, [
        r.id,
        r.meta === null ? null : JSON.stringify(r.meta),
      ]);
    }

    const rules = [
      { field: 'meta.tag', operator: Operator.in, value: ['Alpha', 42] },
      { field: 'meta.tag', operator: Operator.in, value: ['Alpha', null] },
      { field: 'meta.tag', operator: Operator.notIn, value: ['Alpha', 42] },
      { field: 'meta.tag', operator: Operator.notIn, value: ['Alpha', null] },
      {
        field: 'meta.tag',
        operator: Operator.in,
        value: ['alpha', 'BETA'],
        caseInsensitive: true,
      },
      {
        field: 'meta.tag',
        operator: Operator.notIn,
        value: ['alpha', 'BETA'],
        caseInsensitive: true,
      },
    ];

    expect(toSql(rules[0]).sql).toContain('= ANY($1::jsonb[])');
    expect(toSql(rules[4]).sql).toContain('= ANY($1)');

    for (const rule of rules) {
      const { sql, params } = toSql(rule);
      const pgIds = (
        await db.query<{ id: number }>(`SELECT id FROM items WHERE ${sql} ORDER BY id`, params)
      ).rows.map((r) => r.id);
      const memIds = rows.filter((r) => check(rule, r) === true).map((r) => r.id);
      expect(pgIds).toEqual(memIds);
    }

    await db.close();
  });

  it('deduplicates and short-circuits dayIn / dayNotIn (0 and 7 days) with PGlite parity', async () => {
    expect(toSql({ field: 'createdAt', dateOperator: DateOperator.dayIn, value: [] }).sql).toBe(
      'FALSE',
    );
    expect(toSql({ field: 'createdAt', dateOperator: DateOperator.dayNotIn, value: [] }).sql).toBe(
      'TRUE',
    );
    const allDays = ['sunday', 'monday', 'tuesday', 'wednesday', 'thursday', 'friday', 'saturday'];
    expect(
      toSql({
        field: 'createdAt',
        dateOperator: DateOperator.dayIn,
        value: [...allDays, 'monday'],
      }).sql,
    ).toBe('"createdAt" IS NOT NULL');
    expect(
      toSql({
        field: 'createdAt',
        dateOperator: DateOperator.dayNotIn,
        value: allDays,
      }).sql,
    ).toBe('"createdAt" IS NULL');
    expect(
      toSql(
        {
          field: 'createdAt',
          dateOperator: DateOperator.dayIn,
          value: allDays,
        },
        { map, model: 'User' },
      ).sql,
    ).toBe('TRUE');
    expect(
      toSql(
        {
          field: 'createdAt',
          dateOperator: DateOperator.dayNotIn,
          value: allDays,
        },
        { map, model: 'User' },
      ).sql,
    ).toBe('FALSE');

    const db = new PGlite();
    await db.exec(`CREATE TABLE events (id int primary key, at timestamptz)`);
    const rows = [
      { id: 1, at: new Date('2026-06-01T12:00:00Z') }, // Monday
      { id: 2, at: new Date('2026-06-06T12:00:00Z') }, // Saturday
      { id: 3, at: null },
    ];
    for (const r of rows) {
      await db.query(`INSERT INTO events VALUES ($1, $2)`, [r.id, r.at]);
    }
    const rules = [
      { field: 'at', dateOperator: DateOperator.dayIn, value: [] },
      { field: 'at', dateOperator: DateOperator.dayNotIn, value: [] },
      { field: 'at', dateOperator: DateOperator.dayIn, value: allDays },
      { field: 'at', dateOperator: DateOperator.dayNotIn, value: allDays },
      { field: 'at', dateOperator: DateOperator.dayIn, value: ['monday', 'monday', 'saturday'] },
    ];
    for (const rule of rules) {
      const { sql, params } = toSql(rule);
      const pgIds = (
        await db.query<{ id: number }>(`SELECT id FROM events WHERE ${sql} ORDER BY id`, params)
      ).rows.map((r) => r.id);
      const memIds = rows.filter((r) => check(rule, r) === true).map((r) => r.id);
      expect(pgIds).toEqual(memIds);
    }
    await db.close();
  });

  it('simplifyCondition turns range bounds on a balance sum into one correlated SQL subquery', () => {
    const raw = {
      all: [
        {
          field: 'meta.entries',
          aggregate: { mode: 'sum' as const, field: 'amount' },
          operator: Operator.greaterThanEquals,
          value: 100,
        },
        {
          field: 'meta.entries',
          aggregate: { mode: 'sum' as const, field: 'amount' },
          operator: Operator.lessThanEquals,
          value: 500,
        },
      ],
    };
    const rawSql = toSql(raw, { map, model: 'User' });
    const optSql = toSql(simplifyCondition(raw), { map, model: 'User' });
    expect((rawSql.sql.match(/SELECT COALESCE\(SUM/g) ?? []).length).toBe(2);
    expect((optSql.sql.match(/SELECT COALESCE\(SUM/g) ?? []).length).toBe(1);
    expect(optSql.sql).toContain('BETWEEN $1 AND $2');
  });

  it('does not leak bind params or joins when a date operand or offset reads nothing', () => {
    // Missing operand on json-path date rule must not leak a timezone param.
    const missingJsonDate = toSql(
      {
        field: 'meta.createdAt',
        dateOperator: DateOperator.before,
        value: null,
      } as unknown as Condition,
      { map, model: 'User' },
    );
    expect(missingJsonDate).toEqual({ sql: 'FALSE', params: [], joins: [] });

    // Row-read rolling DateExpr paired with a missing range end must roll back params and keep $N aligned.
    const partialRange = toSql(
      {
        all: [
          { field: 'status', operator: Operator.equals, value: 'active' },
          {
            field: 'createdAt',
            dateOperator: DateOperator.notBetween,
            value: [{ ago: { days: { path: 'n' } } }, null],
          },
          { field: 'bio', operator: Operator.equals, value: 'hi' },
        ],
      } as unknown as Condition,
      { now: new Date('2026-01-01T00:00:00Z') },
    );
    expect(partialRange.sql).toBe('("status" = $1 AND "createdAt" IS NULL AND "bio" = $2)');
    expect(partialRange.params).toEqual(['active', 'hi']);
    expect(partialRange.joins).toEqual([]);

    // Row-read rolling DateExpr through a relation with a missing offset rolls back both params and joins.
    const nullOffset = toSql(
      {
        field: 'createdAt',
        dateOperator: DateOperator.notBefore,
        value: { ago: { days: { path: 'org.id' } } },
        offset: { bind: 'missing', bindOptional: true },
      } as unknown as Condition,
      { map, model: 'User', now: new Date('2026-01-01T00:00:00Z') },
    );
    expect(nullOffset).toEqual({ sql: 'FALSE', params: [], joins: [] });

    // Constant-folded leaf rules on joined relations must not leak orphaned LEFT JOINs.
    expect(
      toSql({ field: 'org.name', operator: Operator.in, value: [] }, { map, model: 'User' }),
    ).toEqual({ sql: 'FALSE', params: [], joins: [] });
    expect(
      toSql(
        { field: 'org.name', operator: Operator.greaterThan, value: null } as unknown as Condition,
        { map, model: 'User' },
      ),
    ).toEqual({ sql: 'FALSE', params: [], joins: [] });
  });

  it('emits GIN-indexable array/JSONB predicates, FK short-circuits, INNER JOINs, and clean required-column compares (verified on PGlite EXPLAIN)', async () => {
    const richMap: LensFieldMap = {
      models: {
        User: {
          fields: {
            id: { kind: 'scalar', type: 'String', isRequired: true },
            otherId: { kind: 'scalar', type: 'String', isRequired: true },
            bio: { kind: 'scalar', type: 'String', isRequired: false },
            tags: { kind: 'scalar', type: 'String', isList: true, isRequired: false },
            nums: { kind: 'scalar', type: 'Int', isList: true, isRequired: true },
            meta: { kind: 'scalar', type: 'Json', isRequired: false },
            orgId: { kind: 'scalar', type: 'String', isRequired: false },
            org: {
              kind: 'object',
              type: 'Org',
              isRequired: false,
              fromFields: ['orgId'],
              toFields: ['id'],
            },
            tenantId: { kind: 'scalar', type: 'String', isRequired: true },
            tenant: {
              kind: 'object',
              type: 'Org',
              isRequired: true,
              fromFields: ['tenantId'],
              toFields: ['id'],
            },
          },
        },
        Org: {
          fields: {
            id: { kind: 'scalar', type: 'String', isRequired: true },
            name: { kind: 'scalar', type: 'String', isRequired: true },
            parentId: { kind: 'scalar', type: 'String', isRequired: true },
            parent: {
              kind: 'object',
              type: 'Org',
              isRequired: true,
              fromFields: ['parentId'],
              toFields: ['id'],
            },
          },
        },
      },
    };

    // Forward-FK short-circuit: zero joins for `org.id`, `org exists`, `org isEmpty`.
    expect(
      toSql(
        { field: 'org.id', operator: Operator.equals, value: 'o1' },
        { map: richMap, model: 'User', alias: 't0' },
      ),
    ).toEqual({ sql: '"t0"."orgId" = $1', params: ['o1'], joins: [] });
    expect(
      toSql(
        { field: 'org', operator: Operator.exists },
        { map: richMap, model: 'User', alias: 't0' },
      ),
    ).toEqual({ sql: '"t0"."orgId" IS NOT NULL', params: [], joins: [] });
    expect(
      toSql(
        { field: 'org', operator: Operator.isEmpty },
        { map: richMap, model: 'User', alias: 't0' },
      ),
    ).toEqual({ sql: '"t0"."orgId" IS NULL', params: [], joins: [] });
    expect(
      toSql(
        { field: 'tenant.id', operator: Operator.notEquals, value: 't1' },
        { map: richMap, model: 'User', alias: 't0' },
      ),
    ).toEqual({ sql: '"t0"."tenantId" <> $1', params: ['t1'], joins: [] });

    // Required forward-FK hop uses INNER JOIN; optional hop (and any hop behind an optional hop) stays LEFT JOIN.
    expect(
      toSql(
        { field: 'tenant.name', operator: Operator.equals, value: 'Acme' },
        { map: richMap, model: 'User', alias: 't0' },
      ).joins,
    ).toEqual(['INNER JOIN "Org" AS "t1" ON "t1"."id" = "t0"."tenantId"']);
    expect(
      toSql(
        { field: 'org.parent.name', operator: Operator.equals, value: 'Root' },
        { map: richMap, model: 'User', alias: 't0' },
      ).joins,
    ).toEqual([
      'LEFT JOIN "Org" AS "t1" ON "t1"."id" = "t0"."orgId"',
      'LEFT JOIN "Org" AS "t2" ON "t2"."id" = "t1"."parentId"',
    ]);

    // Required-vs-required column equality (including FK-short-circuited RHS) uses `=` / `<>`;
    // nullable stays `IS NOT DISTINCT FROM`.
    expect(
      toSql(
        { field: 'id', operator: Operator.equals, path: 'otherId' },
        { map: richMap, model: 'User' },
      ).sql,
    ).toBe('"t0"."id" = "t0"."otherId"');
    expect(
      toSql(
        { field: 'id', operator: Operator.equals, path: 'tenant.id' },
        { map: richMap, model: 'User' },
      ),
    ).toEqual({ sql: '"t0"."id" = "t0"."tenantId"', params: [], joins: [] });
    expect(
      toSql(
        { field: 'id', operator: Operator.equals, path: 'bio' },
        { map: richMap, model: 'User' },
      ).sql,
    ).toBe('"t0"."id" IS NOT DISTINCT FROM "t0"."bio"');

    // `toWhereSql` folds `any` constants/duplicates and omits `OR IS NULL` on root required columns.
    const whereSqlOpts = {
      map: richMap,
      model: 'User',
      columns: { id: 'u.id', bio: 'u.bio' },
    };
    expect(
      toWhereSql({ field: 'id', operator: Operator.notEquals, value: 'u1' }, whereSqlOpts),
    ).toBe("u.id <> 'u1'");
    expect(
      toWhereSql({ field: 'bio', operator: Operator.notEquals, value: 'x' }, whereSqlOpts),
    ).toBe("(u.bio <> 'x' OR u.bio IS NULL)");
    expect(
      toWhereSql(
        {
          any: [
            false,
            { field: 'id', operator: Operator.equals, value: 'u1' },
            { field: 'id', operator: Operator.equals, value: 'u1' },
          ],
        },
        whereSqlOpts,
      ),
    ).toBe("u.id = 'u1'");

    // Real Postgres (PGlite) EXPLAIN & parity verification for GIN-indexed array & JSONB predicates.
    const db = new PGlite();
    await db.exec(`
      CREATE TABLE "User" (
        "id" text primary key,
        "tags" text[],
        "nums" int[] not null,
        "meta" jsonb
      );
      CREATE INDEX user_tags_gin ON "User" USING GIN ("tags");
      CREATE INDEX user_nums_gin ON "User" USING GIN ("nums");
      CREATE INDEX user_meta_gin ON "User" USING GIN ("meta");
    `);
    const rows = [
      { id: '1', tags: ['vip', null], nums: [1, 2], meta: ['vip', 1] },
      { id: '2', tags: ['basic'], nums: [3], meta: null },
      { id: '3', tags: null, nums: [], meta: null },
      { id: '4', tags: [], nums: [2], meta: { a: 1 } },
    ];
    await db.query(
      `INSERT INTO "User" VALUES ('1', ARRAY['vip', NULL], ARRAY[1, 2], '["vip", 1]'::jsonb)`,
    );
    await db.query(`INSERT INTO "User" VALUES ('2', ARRAY['basic'], ARRAY[3], 'null'::jsonb)`);
    await db.query(`INSERT INTO "User" VALUES ('3', NULL, ARRAY[]::int[], NULL)`);
    await db.query(`INSERT INTO "User" VALUES ('4', ARRAY[]::text[], ARRAY[2], '{"a": 1}'::jsonb)`);
    await db.exec('SET enable_seqscan = off;');

    const tagsContains = toSql(
      { field: 'tags', operator: Operator.contains, value: 'vip' },
      { map: richMap, model: 'User' },
    );
    const tagsPlan = (
      await db.query<{ 'QUERY PLAN': string }>(
        `EXPLAIN SELECT "t0"."id" FROM "User" AS "t0" WHERE ${tagsContains.sql}`,
        tagsContains.params,
      )
    ).rows
      .map((r) => r['QUERY PLAN'])
      .join('\n');
    expect(tagsPlan).toContain('Bitmap Index Scan on user_tags_gin');

    const metaContains = toSql(
      { field: 'meta', operator: Operator.contains, value: 1 },
      { map: richMap, model: 'User' },
    );
    const metaPlan = (
      await db.query<{ 'QUERY PLAN': string }>(
        `EXPLAIN SELECT "t0"."id" FROM "User" AS "t0" WHERE ${metaContains.sql}`,
        metaContains.params,
      )
    ).rows
      .map((r) => r['QUERY PLAN'])
      .join('\n');
    expect(metaPlan).toContain('Bitmap Index Scan on user_meta_gin');

    // Exact check() parity for contains / notContains across NULL, JSON null, and array-with-null.
    const parityRules: Condition[] = [
      { field: 'tags', operator: Operator.contains, value: 'vip' },
      { field: 'tags', operator: Operator.notContains, value: 'vip' },
      { field: 'nums', operator: Operator.contains, value: 2 },
      { field: 'nums', operator: Operator.notContains, value: 2 },
      { field: 'meta', operator: Operator.contains, value: 1 },
      { field: 'meta', operator: Operator.notContains, value: 1 },
      { field: 'meta', operator: Operator.equals, value: null },
      { field: 'meta', operator: Operator.notEquals, value: null },
    ];
    for (const rule of parityRules) {
      const compiled = toSql(rule, { map: richMap, model: 'User' });
      const pgIds = (
        await db.query<{ id: string }>(
          `SELECT "t0"."id" FROM "User" AS "t0" WHERE ${compiled.sql} ORDER BY "t0"."id"`,
          compiled.params,
        )
      ).rows.map((r) => r.id);
      const memIds = rows.filter((r) => check(rule, r) === true).map((r) => r.id);
      expect(pgIds).toEqual(memIds);
    }
    await db.close();
  });
});
