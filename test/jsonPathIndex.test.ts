import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import { PGlite } from '@electric-sql/pglite';
import { engineGlobals } from '@inixiative/globals';
import { type Condition, check, Operator, toPrisma, toSql } from '../index';
import { blogMap } from './fixtures/blogMap';

const at = (field: string, value: unknown, operator: Operator = Operator.equals) =>
  ({ field, operator, value }) as Condition;

// A GIN index on a Json column serves `@>` on the column, never a path read out of it.
describe('equals at a Json path and an index on the column', () => {
  const metas = [
    { hour: 22 },
    { hour: '22' },
    { hour: [22] },
    { hour: { hour: 22 } },
    { hour: null },
    { hour: true },
    { hour: 0.1, zone: { name: 'Europe/Paris', 'a"b': 1 } },
    { zone: { name: ['Europe/Paris'] } },
    { zone: 'name' },
    { zone: [{ name: 'Europe/Paris' }] },
    { days: ['mon', 'tue'], '0': 'zero' },
    { days: ['tue', 'mon'] },
    { days: ['mon'] },
    [{ hour: 22 }],
    ['zero', 22],
    22,
    null,
  ];
  const rows = metas.map((meta, id) => ({ id, meta }));
  const ruleOn = (rule: Condition) => toSql(rule, { alias: 'u' });
  let db: PGlite;

  beforeAll(async () => {
    db = new PGlite();
    await db.exec('CREATE TABLE u (id int primary key, meta jsonb)');
    for (const { id, meta } of rows)
      await db.query('INSERT INTO u VALUES ($1, $2::jsonb)', [id, JSON.stringify(meta)]);
    await db.exec('CREATE INDEX u_meta ON u USING GIN (meta); SET enable_seqscan = off;');
  });

  afterAll(() => db.close());

  const planOf = async (rule: Condition): Promise<string> => {
    const { sql, params } = ruleOn(rule);
    const plan = await db.query<{ 'QUERY PLAN': string }>(
      `EXPLAIN SELECT id FROM u WHERE ${sql}`,
      params,
    );
    return plan.rows.map((row) => row['QUERY PLAN']).join('\n');
  };

  test('the index serves it, at any depth', async () => {
    for (const rule of [at('meta.hour', 22), at('meta.zone.name', 'Europe/Paris')])
      expect(await planOf(rule)).toContain('Index Scan on u_meta');
  });

  test('an index on the path itself still serves it', async () => {
    await db.exec(`DROP INDEX u_meta; CREATE INDEX u_hour ON u ((meta->'hour'));`);
    expect(await planOf(at('meta.hour', 22))).toContain('u_hour');
    await db.exec('DROP INDEX u_hour; CREATE INDEX u_meta ON u USING GIN (meta);');
  });

  test('it finds the rows check() finds', async () => {
    const paths = [
      'hour',
      'hour.hour',
      'zone.name',
      'zone["a\\"b"]',
      'zone',
      'days',
      'days[0]',
      '0',
    ];
    const values = [22, '22', 0.1, 1, true, false, null, 'name', 'mon', 'zero', 'Europe/Paris'];
    const whole = [[22], ['mon'], ['mon', 'tue'], ['Europe/Paris'], { hour: 22 }, {}, []];
    let found = 0;
    for (const path of paths)
      for (const value of [...values, ...whole])
        for (const operator of [Operator.equals, Operator.notEquals]) {
          const rule = at(path === '0' ? 'meta[0]' : `meta.${path}`, value, operator);
          const { sql, params } = ruleOn(rule);
          const inSql = await db.query<{ id: number }>(
            `SELECT id FROM u WHERE ${sql} ORDER BY id`,
            params,
          );
          const ids = rows.filter((row) => check(rule, row) === true).map(({ id }) => id);
          expect({ rule, ids: inSql.rows.map(({ id }) => id) }).toEqual({ rule, ids });
          if (operator === Operator.equals) found += ids.length;
        }
    expect(found).toBeGreaterThan(20);
  });

  test('a position in a list, a negation and another operator read the path alone, as the whole column does', () => {
    for (const rule of [
      at('meta.days[0]', 'mon'),
      at('meta.hour', 22, Operator.notEquals),
      at('meta.hour', 22, Operator.greaterThan),
    ])
      expect(ruleOn(rule).sql).not.toContain('@>');
    const whole = at('metadata', { theme: 'dark' });
    expect(toSql(whole, { map: blogMap, model: 'User' }).sql).not.toContain('@>');
  });
});

describe('equals at a Json path in toPrisma', () => {
  const compile = (rule: Condition, rawWhere: boolean) =>
    engineGlobals.with({ 'jsonRules.prismaOptions.rawWhere': rawWhere }, () =>
      JSON.stringify(toPrisma(rule, { map: blogMap, model: 'User' })),
    );
  const rule = at('metadata.theme', 'dark');

  test('is raw SQL an index can serve where rawWhere is on, and a Prisma filter where it is off', () => {
    expect(compile(rule, true)).toContain('@>');
    expect(compile(rule, false)).toContain('{"metadata":{"path":["theme"],"equals":"dark"}}');
  });

  test('stays a Prisma filter for what the index does not serve', () => {
    for (const other of [
      at('metadata.list[0]', 'a'),
      at('metadata.theme', null),
      at('metadata.size', 2, Operator.greaterThan),
      at('metadata', { theme: 'dark' }),
    ])
      expect(compile(other, true)).not.toContain('__rawWhere');
  });
});
