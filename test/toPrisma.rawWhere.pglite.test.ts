import { afterAll, afterEach, beforeAll, describe, expect, test } from 'bun:test';
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { PGlite } from '@electric-sql/pglite';
import { PGLiteSocketServer } from '@electric-sql/pglite-socket';
import { engineGlobals } from '@inixiative/globals';
import { PrismaPg } from '@prisma/adapter-pg';
import {
  ArrayOperator,
  type Condition,
  check,
  DateOperator,
  executePrismaPlan,
  Operator,
  type RawWhereRuntime,
  toPrisma,
  toSql,
  validateRule,
} from '../index';
import { PrismaClient } from './rails/generated/client';
import { map, NOW } from './rails/harness';

// Sibling checkout of `@inixiative/prisma-raw-where` (pre-npm-publish local 3-rail verification).
// Checks both `main` checkout (`../../`) and worktree depth (`../../../../`) so it never skips after merge.
const SIBLING_CANDIDATES = [
  resolve(import.meta.dir, '../../prisma-raw-where/src/index.ts'),
  resolve(import.meta.dir, '../../../../prisma-raw-where/src/index.ts'),
];

type PrismaRawWhereModule = RawWhereRuntime & {
  withRawWhere: <F extends object, C extends { $extends(ext: unknown): unknown }>(
    factory: F,
    createClient: (adapter: F) => C,
  ) => Omit<C, '$on'>;
};

const loadRawWhere = async (): Promise<PrismaRawWhereModule | null> => {
  for (const candidate of SIBLING_CANDIDATES) {
    if (existsSync(candidate)) {
      return (await import(candidate)) as PrismaRawWhereModule;
    }
  }
  return null;
};

const rawWhereModule = await loadRawWhere();

const GENERATED = join(import.meta.dir, 'rails/generated');

const SEED = `
INSERT INTO orgs (id, name, plan, seats, "foundedAt", settings, "parentId") VALUES
  (10, 'Acme', 'acme', 5, '2020-01-01', '{"tier":"gold","limit":7,"when":"2026-10-05T10:00:00Z"}', NULL),
  (11, 'beta', 'PRO', NULL, NULL, NULL, 10),
  (12, NULL, 'free', 0, '2026-10-05', '{"tier":null,"when":"2026-10-01T00:00:00Z"}', 11);
INSERT INTO users (id, name, age, score, "createdAt", meta, tags, "orgId") VALUES
  (1, 'Ann', 30, 1.5, '2026-10-05 10:00', '{"a":{"b":"x%y"},"n":3,"when":"2026-10-05T10:00:00Z","list":["Alpha","Beta"]}', '{Ann,beta}', 10),
  (2, 'bob', NULL, NULL, NULL, NULL, '{}', 11),
  (3, NULL, 5, 2, '2026-10-04 23:30', '{"a":null,"n":null,"when":"2025-05-01T00:00:00Z","list":[]}', '{}', 12),
  (4, 'Dee', 40, 40.0, '2025-01-01', '{"a":{"b":"X%Y"},"n":10,"a.b":"alpha","k\\"\\nz":"alpha"}', '{dee,gamma}', NULL),
  (5, 'nullable', 7, 10.5, NULL, 'null', '{}', NULL);
INSERT INTO posts (id, "authorId", views, title) VALUES
  (100, 1, 10, 'hello'),
  (101, 1, 5, NULL),
  (102, 3, NULL, 'Hi'),
  (103, 1, 200, 'later');
`;

const INCLUDE_ALL = {
  include: {
    org: {
      include: {
        users: { include: { org: true, posts: true } },
        parent: { include: { parent: true } },
      },
    },
    posts: { include: { author: true } },
  },
  orderBy: { id: 'asc' },
} as const;

describe.skipIf(!rawWhereModule)(
  '3-rail differential (check === toSql === toPrisma with rawWhere) on Prisma 7 + PGlite',
  () => {
    let db: PGlite;
    let server: PGLiteSocketServer;
    let prisma: Omit<PrismaClient, '$on'>;
    let dir: string;
    let rows: Awaited<ReturnType<PrismaClient['user']['findMany']>>;

    beforeAll(async () => {
      db = new PGlite();
      await db.exec(readFileSync(join(GENERATED, 'schema.sql'), 'utf8'));
      await db.exec(SEED);
      dir = mkdtempSync(join(tmpdir(), 'json-rules-raw-where-'));
      server = new PGLiteSocketServer({ db, path: join(dir, '.s.PGSQL.5432') });
      await server.start();
      prisma = (rawWhereModule as PrismaRawWhereModule).withRawWhere(
        new PrismaPg({
          connectionString: `postgresql://postgres@localhost/postgres?host=${dir}`,
          max: 1,
        }),
        (adapter) => new PrismaClient({ adapter }),
      );
      rows = await prisma.user.findMany(INCLUDE_ALL);
    });

    afterEach(() => {
      engineGlobals.reset();
    });

    afterAll(async () => {
      await prisma?.$disconnect();
      await server?.stop();
      await db?.close();
      if (dir) rmSync(dir, { recursive: true, force: true });
    });

    const expectAllRailsAgree = async (
      rule: Condition,
      opts: { timeZone?: string; now?: Date; sqlSupported?: boolean } = {},
    ): Promise<number[]> => {
      const { sqlSupported = true, ...evalOpts } = opts;
      const options = { now: NOW, ...evalOpts };
      engineGlobals.set('jsonRules.prismaOptions.rawWhere', rawWhereModule as PrismaRawWhereModule);

      const checkIds = rows
        .filter((row) => check(rule, row, options) === true)
        .map((row) => row.id);

      const plan = toPrisma(rule, { ...options, map, model: 'User' });
      const where = await executePrismaPlan(plan, prisma as never);
      const prismaIds = (
        await prisma.user.findMany({
          where: where as never,
          select: { id: true },
          orderBy: { id: 'asc' },
        })
      ).map((row) => row.id);

      expect(prismaIds).toEqual(checkIds);

      if (sqlSupported) {
        const { sql, params, joins } = toSql(rule, { ...options, map, model: 'User' });
        const table = map.models.User?.dbName ?? 'User';
        const sqlIds = (
          await db.query<{ id: number }>(
            `SELECT DISTINCT t0.id FROM "${table}" t0 ${joins.join(' ')} WHERE ${sql} ORDER BY t0.id`,
            params,
          )
        ).rows.map((row) => row.id);
        expect(prismaIds).toEqual(sqlIds);
      }

      return prismaIds;
    };

    test('a condition on the items of a list, at the root, behind a to-one hop and in a relation', async () => {
      const over = (field: string, arrayOperator: string, condition: unknown, count?: number) =>
        ({
          field,
          arrayOperator,
          condition,
          ...(count === undefined ? {} : { count }),
        }) as Condition;
      const startsWithB = { field: '$', operator: 'startsWith', value: 'b' };
      const present = { field: '$', operator: 'exists' };
      const cases: Array<[Condition, number[], boolean?]> = [
        [over('tags', 'any', startsWithB), [1]],
        [over('tags', 'none', startsWithB), [2, 3, 4, 5]],
        [over('tags', 'all', startsWithB), [2, 3, 5]],
        [over('tags', 'atLeast', present, 2), [1, 4]],
        [over('meta.list', 'any', { field: '$', operator: 'equals', value: 'Beta' }), [1]],
        [over('org.settings.list', 'none', present), [1, 2, 3, 4, 5]],
        [over('org.users', 'any', over('tags', 'any', startsWithB)), [1], false],
        [over('org.users', 'none', over('tags', 'any', startsWithB)), [2, 3, 4, 5], false],
        [{ if: over('tags', 'any', startsWithB), then: false }, [2, 3, 4, 5]],
      ];
      for (const [rule, ids, sqlSupported = true] of cases) {
        expect(await expectAllRailsAgree(rule, { sqlSupported })).toEqual(ids);
        expect(validateRule(rule, { target: 'toPrisma', map, model: 'User' }).ok).toBe(true);
      }
    });

    test('matches / notMatches at root, case-insensitive, behind optional to-one hop, and under boolean combinators', async () => {
      expect(
        await expectAllRailsAgree({
          field: 'name',
          operator: Operator.matches,
          value: '^[A-Z]',
        }),
      ).toEqual([1, 4]);
      expect(
        await expectAllRailsAgree({
          field: 'name',
          operator: Operator.matches,
          value: /^ann|bob$/i,
        }),
      ).toEqual([1, 2]);
      // notMatches keeps NULL rows (user 3 has name = NULL)
      expect(
        await expectAllRailsAgree({
          field: 'name',
          operator: Operator.notMatches,
          value: '^[A-Z]',
        }),
      ).toEqual([2, 3, 5]);
      // Behind optional to-one relation `org` (users 4 & 5 have orgId = NULL; org 12 has name = NULL)
      expect(
        await expectAllRailsAgree({
          field: 'org.name',
          operator: Operator.matches,
          value: '^Ac',
        }),
      ).toEqual([1]);
      expect(
        await expectAllRailsAgree({
          field: 'org.name',
          operator: Operator.notMatches,
          value: '^Ac',
        }),
      ).toEqual([2, 3, 4, 5]);
      // Same nullable String anchor `name` filtered natively alongside rawWhere AND folded with org
      expect(
        await expectAllRailsAgree({
          all: [
            { field: 'name', operator: Operator.equals, value: 'Ann' },
            { field: 'name', operator: Operator.matches, value: '^A' },
            { field: 'org.name', operator: Operator.matches, value: '^Ac' },
            { field: 'org.plan', operator: Operator.equals, value: 'acme' },
          ],
        }),
      ).toEqual([1]);
    });

    test('matches / notMatches inside to-many any, all, none, if/then/else, and counting groupBy steps', async () => {
      // any post matching /^h/i: user 1 (hello), user 3 (Hi)
      expect(
        await expectAllRailsAgree(
          {
            field: 'posts',
            arrayOperator: ArrayOperator.any,
            condition: { field: 'title', operator: Operator.matches, value: /^h/i },
          },
          { sqlSupported: false },
        ),
      ).toEqual([1, 3]);
      // all posts matching /^h/i: user 1 has NULL + 'later' (fails!), user 3 has only 'Hi' (passes), users 2/4/5 have 0 posts (vacuously true)
      expect(
        await expectAllRailsAgree(
          {
            field: 'posts',
            arrayOperator: ArrayOperator.all,
            condition: { field: 'title', operator: Operator.matches, value: /^h/i },
          },
          { sqlSupported: false },
        ),
      ).toEqual([2, 3, 4, 5]);
      // none matching /^l/: user 1 has 'later' -> excluded; 2,3,4,5 pass
      expect(
        await expectAllRailsAgree(
          {
            field: 'posts',
            arrayOperator: ArrayOperator.none,
            condition: { field: 'title', operator: Operator.matches, value: '^l' },
          },
          { sqlSupported: false },
        ),
      ).toEqual([2, 3, 4, 5]);
      // Inside a counting groupBy step: atLeast 2 posts matching /^[hl]/i (user 1 has 'hello' + 'later')
      expect(
        await expectAllRailsAgree(
          {
            field: 'posts',
            arrayOperator: ArrayOperator.atLeast,
            count: 2,
            condition: { field: 'title', operator: Operator.matches, value: /^[hl]/i },
          },
          { sqlSupported: false },
        ),
      ).toEqual([1]);
      // if/then/else (exercises negate() + OR with NULL rows)
      expect(
        await expectAllRailsAgree({
          if: { field: 'name', operator: Operator.matches, value: '^[A-Z]' },
          then: { field: 'age', operator: Operator.greaterThanEquals, value: 40 },
          else: { field: 'age', operator: Operator.lessThan, value: 10 },
        }),
      ).toEqual([3, 4, 5]);
    });

    test('dayIn / dayNotIn across non-UTC timezones and Json date paths', async () => {
      // 2026-10-05 10:00 UTC is Monday in UTC & NY, Monday in Pacific/Kiritimati (+14 -> 2026-10-06 00:00 = Tuesday!)
      // 2026-10-04 23:30 UTC is Sunday in UTC, Monday in Pacific/Kiritimati (+14 -> 2026-10-05 13:30 = Monday!)
      await expectAllRailsAgree(
        { field: 'createdAt', dateOperator: DateOperator.dayIn, value: ['monday'] },
        { timeZone: 'UTC' },
      );
      await expectAllRailsAgree(
        { field: 'createdAt', dateOperator: DateOperator.dayNotIn, value: ['monday'] },
        { timeZone: 'UTC' },
      );
      await expectAllRailsAgree(
        { field: 'createdAt', dateOperator: DateOperator.dayIn, value: ['monday'] },
        { timeZone: 'Pacific/Kiritimati' },
      );
      await expectAllRailsAgree(
        { field: 'org.foundedAt', dateOperator: DateOperator.dayNotIn, value: ['wednesday'] },
        { timeZone: 'America/New_York' },
      );
      // Date rules on Json path (`meta.when`)
      await expectAllRailsAgree({
        field: 'meta.when',
        dateOperator: DateOperator.after,
        value: '2026-01-01T00:00:00Z',
      });
      await expectAllRailsAgree({
        field: 'meta.when',
        dateOperator: DateOperator.notAfter,
        value: '2026-01-01T00:00:00Z',
      });
      // Rolling date expression with per-row `{ path }` magnitude
      await expectAllRailsAgree({
        field: 'createdAt',
        dateOperator: DateOperator.after,
        value: { ago: { days: { path: 'age' } } },
      });
    });

    test('a Json key with a dot in it, and an array index', async () => {
      const matches = (field: string, value: string) =>
        expectAllRailsAgree({ field, operator: Operator.equals, value, caseInsensitive: true });
      expect(await matches('meta["a.b"]', 'ALPHA')).toEqual([4]);
      expect(await matches('meta.list[0]', 'ALPHA')).toEqual([1]);
      expect(await matches('meta.k"\nz', 'ALPHA')).toEqual([4]);
    });

    test('a value at a Json path, at the root, behind a to-one hop, in a relation and negated', async () => {
      const at = (field: string, value: unknown, operator: Operator = Operator.equals) =>
        ({ field, operator, value }) as Condition;
      const cases: Array<[Condition, number[], boolean?]> = [
        [at('meta.n', 3), [1]],
        [at('meta.a.b', 'x%y'), [1]],
        [at('meta.a', { b: 'X%Y' }), [4]],
        [at('meta.list', ['Alpha', 'Beta']), [1]],
        [at('meta.list', ['Alpha']), []],
        [at('meta["a.b"]', 'alpha'), [4]],
        [at('meta.list[0]', 'Alpha'), [1]],
        [at('meta.n', 3, Operator.notEquals), [2, 3, 4, 5]],
        [at('org.settings.tier', 'gold'), [1]],
        [{ if: at('meta.n', 3), then: false }, [2, 3, 4, 5]],
        [{ field: 'org.users', arrayOperator: 'any', condition: at('meta.n', 3) }, [1], false],
        [
          { field: 'org.users', arrayOperator: 'none', condition: at('meta.n', 3) },
          [2, 3, 4, 5],
          false,
        ],
      ];
      for (const [rule, ids, sqlSupported = true] of cases)
        expect(await expectAllRailsAgree(rule, { sqlSupported })).toEqual(ids);
    });

    test('case-insensitive lists & Json (including % wildcards) and negated Json string/range', async () => {
      await expectAllRailsAgree({
        field: 'tags',
        operator: Operator.contains,
        value: 'ANN',
        caseInsensitive: true,
      });
      await expectAllRailsAgree({
        field: 'tags',
        operator: Operator.notContains,
        value: 'ANN',
        caseInsensitive: true,
      });
      await expectAllRailsAgree({
        field: 'tags',
        operator: Operator.equals,
        value: ['ann', 'BETA'],
        caseInsensitive: true,
      });
      // Json case-insensitive equality containing `%` wildcard
      await expectAllRailsAgree({
        field: 'meta.a.b',
        operator: Operator.equals,
        value: 'x%y',
        caseInsensitive: true,
      });
      // Json negated string & range operators (keep NULL + non-matching types)
      await expectAllRailsAgree({
        field: 'meta.a.b',
        operator: Operator.notContains,
        value: 'x',
      });
      await expectAllRailsAgree({
        field: 'meta.n',
        operator: Operator.notBetween,
        value: [1, 5],
      });
    });

    test('column-to-column comparisons: cross-numeric types, offsets, case-insensitive same-hop, and list membership', async () => {
      // Int (`age`) vs Float (`score`)
      await expectAllRailsAgree({
        field: 'age',
        operator: Operator.equals,
        path: 'score',
      });
      await expectAllRailsAgree({
        field: 'age',
        operator: Operator.greaterThan,
        path: 'score',
        offset: { value: 5 },
      });
      // Per-row offset on literal comparison (`age > 5 + score`)
      await expectAllRailsAgree({
        field: 'age',
        operator: Operator.greaterThan,
        value: 5,
        offset: { path: 'score' },
      });
      // Case-insensitive same-hop column compare behind optional `org`:
      // org 10 has name='Acme', plan='acme' (equal CI!); users 4 & 5 have org=NULL (null===null -> equals TRUE, notEquals FALSE!)
      expect(
        await expectAllRailsAgree({
          field: 'org.name',
          operator: Operator.equals,
          path: 'org.plan',
          caseInsensitive: true,
        }),
      ).toEqual([1, 4, 5]);
      expect(
        await expectAllRailsAgree({
          field: 'org.name',
          operator: Operator.notEquals,
          path: 'org.plan',
          caseInsensitive: true,
        }),
      ).toEqual([2, 3]);
      // List membership against a column (`tags contains name`, exact and case-insensitive)
      await expectAllRailsAgree({
        field: 'tags',
        operator: Operator.contains,
        path: 'name',
      });
      await expectAllRailsAgree({
        field: 'tags',
        operator: Operator.contains,
        path: 'name',
        caseInsensitive: true,
      });
      await expectAllRailsAgree({
        field: 'tags',
        operator: Operator.notContains,
        path: 'name',
        caseInsensitive: true,
      });
      // Column compare inside a groupBy counting step (`posts atLeast 2` where `views < $.id` — user 1 has views 10 & 5 < 100 & 101)
      expect(
        await expectAllRailsAgree(
          {
            field: 'posts',
            arrayOperator: ArrayOperator.atLeast,
            count: 2,
            condition: { field: 'views', operator: Operator.lessThan, path: '$.id' },
          },
          { sqlSupported: false },
        ),
      ).toEqual([1]);
    });

    test('per-client isolation: wrapped Client A works across $extends and $transaction while plain Client B in the same process refuses before SQL under NOT/every', async () => {
      engineGlobals.set('jsonRules.prismaOptions.rawWhere', rawWhereModule as PrismaRawWhereModule);

      const plainClientB = new PrismaClient({
        adapter: new PrismaPg({ connectionString: 'postgresql://postgres@localhost/unused' }),
      });
      const extendedA = prisma.$extends({
        name: 'scope',
        query: {
          user: {
            $allOperations: ({ args, query }) => query(args),
          },
        },
      });
      const extendedB = plainClientB.$extends({
        name: 'scope',
        query: {
          user: {
            $allOperations: ({ args, query }) => query(args),
          },
        },
      });

      const negatedRule: Condition = {
        field: 'posts',
        arrayOperator: ArrayOperator.all,
        condition: { field: 'title', operator: Operator.matches, value: /^h/i },
      };
      const plan = toPrisma(negatedRule, { now: NOW, map, model: 'User' });

      // Plain Client B (base and extended) MUST refuse before hitting SQL!
      await expect(executePrismaPlan(plan, plainClientB as never)).rejects.toThrow(
        /raw-where adapter/i,
      );
      await expect(executePrismaPlan(plan, extendedB as never)).rejects.toThrow(
        /raw-where adapter/i,
      );

      // Wrapped Client A works across $extends and interactive $transaction
      const extWhere = await executePrismaPlan(plan, extendedA as never);
      const extRows = await extendedA.user.findMany({
        where: extWhere as never,
        select: { id: true },
        orderBy: { id: 'asc' },
      });
      expect(extRows.map((r) => r.id)).toEqual([2, 3, 4, 5]);

      const txIds = await extendedA.$transaction(async (tx) => {
        const txWhere = await executePrismaPlan(plan, tx as never);
        const found = await tx.user.findMany({
          where: txWhere as never,
          select: { id: true },
          orderBy: { id: 'asc' },
        });
        return found.map((r) => r.id);
      });
      expect(txIds).toEqual([2, 3, 4, 5]);

      await plainClientB.$disconnect();
    });
  },
);
