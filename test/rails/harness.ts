import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { PGlite } from '@electric-sql/pglite';
import { PGLiteSocketServer } from '@electric-sql/pglite-socket';
import { readPrismaClientV7 } from '@inixiative/field-map/prisma';
import { PrismaPg } from '@prisma/adapter-pg';
import type { Condition, Lens, LensFieldMap, LensNarrowing } from '../../index';
import { check, executePrismaPlan, narrowRule, toPrisma, toSql } from '../../index';
import { closeAtEndOfRun } from './atEndOfRun';
import { PrismaClient } from './generated/client';

// The three rails on one database: check() over the rows Prisma loads, toSql executed by
// Postgres (PGlite), and toPrisma executed by Prisma 7 through PGlite's socket server — the
// pipeline a consumer runs, from the field map field-map reads off the generated client.

const GENERATED = join(import.meta.dir, 'generated');

export const map: LensFieldMap = readPrismaClientV7(GENERATED).map;

export const NOW = new Date('2026-10-06T12:00:00Z');

const SEED = `
INSERT INTO orgs (id, name, plan, seats, "foundedAt", settings, "parentId") VALUES
  (10, 'Acme', 'pro', 5, '2020-01-01', '{"tier":"gold","limit":7,"nums":[1,2]}', NULL),
  (11, 'acme', NULL, NULL, NULL, NULL, 10),
  (12, NULL, 'free', 0, '2026-10-05', '{"tier":null,"nums":[]}', 11);
INSERT INTO users (id, name, age, score, "createdAt", meta, tags, "orgId") VALUES
  (1, 'Ann', 30, 1.5, '2026-10-05 10:00', '{"a":{"b":"x"},"n":3,"list":[1,2,3]}', '{a,b}', 10),
  (2, 'bob', NULL, NULL, NULL, NULL, '{}', 11),
  (3, NULL, 5, 2, '2026-10-04 23:30', '{"a":null,"n":null,"list":[]}', '{}', 12),
  (4, 'Dee', 40, 0, '2025-01-01', '{"a":{"b":"X"}}', '{c}', NULL),
  (5, 'nullable', 7, NULL, NULL, 'null', '{}', NULL);
INSERT INTO posts (id, "authorId", views, title) VALUES
  (100, 1, 10, 'hello'),
  (101, 1, 5, NULL),
  (102, 3, NULL, 'Hi'),
  (103, 1, NULL, 'later');
UPDATE users SET role = 'admin' WHERE id = 1;
UPDATE users SET role = 'Guest' WHERE id = 3;
UPDATE users SET role = 'member' WHERE id = 4;
`;

/** Each rail's matching user ids, or the message it threw. */
export type RailResult = number[] | `throws: ${string}`;
export type Rails = { check: RailResult; sql: RailResult; prisma: RailResult };
/** `lens`: compile with `{ lens }` on the compiled rails, and check `narrowRule(rule, lens)`. */
export type RailOptions = {
  timeZone?: string;
  now?: Date;
  lens?: Lens | LensNarrowing;
};

const attempt = async (run: () => Promise<number[]> | number[]): Promise<RailResult> => {
  try {
    return await run();
  } catch (error) {
    return `throws: ${(error as Error).message.split('\n').filter(Boolean).at(-1)}`;
  }
};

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

// why: one database for the test process (a PGlite is ~300 MB and ~0.6 s to start); the rows are
// swapped when a caller's seed is not the one loaded.
const startFixtureDatabase = async () => {
  const db = new PGlite();
  await db.exec(readFileSync(join(GENERATED, 'schema.sql'), 'utf8'));
  const dir = mkdtempSync(join(tmpdir(), 'json-rules-rails-'));
  const server = new PGLiteSocketServer({ db, path: join(dir, '.s.PGSQL.5432') });
  await server.start();
  const prisma = new PrismaClient({
    adapter: new PrismaPg({
      connectionString: `postgresql://postgres@localhost/postgres?host=${dir}`,
      max: 1,
      // why: pg drops a connection idle for 10 s, and the one-connection server can refuse the next.
      idleTimeoutMillis: 0,
    }),
  });
  closeAtEndOfRun(async () => {
    await prisma.$disconnect();
    await server.stop();
    await db.close();
    rmSync(dir, { recursive: true, force: true });
  });
  return { db, prisma };
};
let fixtureDatabase: ReturnType<typeof startFixtureDatabase> | undefined;
let loadedSeed: string | undefined;

/** `seed` adds rows after the base fixture's. */
export const openRails = async (seed = '') => {
  fixtureDatabase ??= startFixtureDatabase();
  const { db, prisma } = await fixtureDatabase;
  const loadSeed = async () => {
    if (loadedSeed === seed) return;
    await db.exec(`TRUNCATE posts, users, orgs; ${SEED}${seed}`);
    loadedSeed = seed;
  };
  await loadSeed();
  // check() reads the rows a consumer holds: what Prisma loads, relations included.
  const rows = await prisma.user.findMany(INCLUDE_ALL);
  const table = map.models.User?.dbName ?? 'User';

  const run = async (rule: Condition, options: RailOptions = {}): Promise<Rails> => {
    await loadSeed();
    const { lens, ...opts } = { now: NOW, ...options };
    const schema = lens ? { lens } : { map, model: 'User' };
    const checked = lens ? narrowRule(rule, lens) : rule;
    return {
      check: await attempt(() =>
        rows.filter((row) => check(checked, row, opts as never) === true).map((row) => row.id),
      ),
      sql: await attempt(async () => {
        const { sql, params, joins } = toSql(rule, { ...opts, ...schema } as never);
        const query = `SELECT DISTINCT t0.id FROM "${table}" t0 ${joins.join(' ')} WHERE ${sql} ORDER BY t0.id`;
        return (await db.query<{ id: number }>(query, params)).rows.map((row) => row.id);
      }),
      prisma: await attempt(async () => {
        const plan = toPrisma(rule, { ...opts, ...schema } as never);
        const where = await executePrismaPlan(plan, prisma as never);
        const found = await prisma.user.findMany({
          where: where as never,
          select: { id: true },
          orderBy: { id: 'asc' },
        });
        return found.map((row) => row.id);
      }),
    };
  };

  return { run, rows, prisma, db };
};

/** All three rails returning `ids`. */
export const agree = (ids: number[]): Rails => ({ check: ids, sql: ids, prisma: ids });
