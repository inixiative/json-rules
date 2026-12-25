import { afterEach, describe, expect, test } from 'bun:test';
import { engineGlobals } from '@inixiative/globals';
import {
  ArrayOperator,
  type Condition,
  createLens,
  DateOperator,
  describeRule,
  executePrismaPlan,
  type LensFieldMap,
  Operator,
  type RawWhereRuntime,
  toLensSelect,
  toPrisma,
  validateRule,
} from '../index';

const MAP: LensFieldMap = {
  models: {
    User: {
      dbName: 'users',
      fields: {
        id: { kind: 'scalar', type: 'Int', isId: true, isRequired: true },
        name: { kind: 'scalar', type: 'String', isRequired: false },
        age: { kind: 'scalar', type: 'Int', isRequired: false },
        score: { kind: 'scalar', type: 'Float', isRequired: false },
        createdAt: { kind: 'scalar', type: 'DateTime', isRequired: false },
        meta: { kind: 'scalar', type: 'Json', isRequired: false },
        tags: { kind: 'scalar', type: 'String', isList: true, isRequired: true },
        orgId: { kind: 'scalar', type: 'Int', isRequired: false },
        org: {
          kind: 'object',
          type: 'Org',
          isRequired: false,
          fromFields: ['orgId'],
          toFields: ['id'],
        },
        posts: { kind: 'object', type: 'Post', isList: true },
      },
    },
    Org: {
      dbName: 'orgs',
      fields: {
        id: { kind: 'scalar', type: 'String', isId: true, isRequired: true },
        name: { kind: 'scalar', type: 'String', isRequired: false },
        plan: { kind: 'scalar', type: 'String', isRequired: false },
        mappedCol: { kind: 'scalar', type: 'String', dbName: 'mapped_col', isRequired: false },
      },
    },
    Post: {
      dbName: 'posts',
      fields: {
        id: { kind: 'scalar', type: 'Int', isId: true, isRequired: true },
        authorId: { kind: 'scalar', type: 'Int', isRequired: true },
        title: { kind: 'scalar', type: 'String', isRequired: false },
        views: { kind: 'scalar', type: 'Int', isRequired: false },
        author: {
          kind: 'object',
          type: 'User',
          isRequired: true,
          fromFields: ['authorId'],
          toFields: ['id'],
        },
      },
    },
    NumbersOnly: {
      fields: {
        id: { kind: 'scalar', type: 'Int', isId: true, isRequired: true },
        count: { kind: 'scalar', type: 'Int', isRequired: true },
      },
    },
  },
};

const FAKE_SELF = Symbol('test.self');

const WRAPPED_CLIENT: Record<string, object> = { user: {} };
const WRAPPED_MYSQL_CLIENT: Record<string, object> = { user: {} };
const PLAIN_CLIENT: Record<string, object> = { user: {} };

const makeRuntime = (): RawWhereRuntime => ({
  self: FAKE_SELF,
  isRawWhereClient: (client, provider) => {
    if (client === WRAPPED_CLIENT) return provider === undefined || provider === 'postgres';
    if (client === WRAPPED_MYSQL_CLIENT) return provider === undefined || provider === 'mysql';
    return false;
  },
  rawWhere: (fragment, options) => ({
    [options?.anchorField ?? 'id']: {
      equals: `__fake_leaf__:${fragment.strings.join('|')}:${fragment.values.map((v) => (v === FAKE_SELF ? 'SELF' : JSON.stringify(v))).join(',')}`,
    },
  }),
});

const rawWherePayloadOf = (step: unknown): Record<string, unknown> =>
  ((step as { where: Record<string, unknown> }).where.__rawWhere ?? {}) as Record<string, unknown>;

afterEach(() => {
  engineGlobals.reset();
});

describe('jsonRules.prismaOptions.rawWhere engineGlobal & provenance', () => {
  test('defaults to false and preserves existing toPrisma refusals', () => {
    expect(engineGlobals.get('jsonRules.prismaOptions.rawWhere')).toBe(false);
    expect(() =>
      toPrisma(
        { field: 'name', operator: Operator.matches, value: '^A' },
        { map: MAP, model: 'User' },
      ),
    ).toThrow();
    expect(
      validateRule(
        { field: 'name', operator: Operator.matches, value: '^A' },
        { target: 'toPrisma', map: MAP, model: 'User' },
      ).ok,
    ).toBe(false);
  });

  test('boolean true enables deterministic pure-JSON __rawWhere compilation & validation, throws on execute without runtime', async () => {
    engineGlobals.set('jsonRules.prismaOptions.rawWhere', true);
    const rule = { field: 'name', operator: Operator.matches, value: '^A' };

    expect(validateRule(rule, { target: 'toPrisma', map: MAP, model: 'User' }).ok).toBe(true);
    const plan = toPrisma(rule, { map: MAP, model: 'User' });

    expect(plan.steps).toHaveLength(1);
    expect(plan.steps[0]?.refs).toEqual([{ path: [] }]);
    expect(plan.steps[0]?.operation).toBe('where');
    const payload = rawWherePayloadOf(plan.steps[0]);
    expect(payload).toEqual({
      v: 1,
      strings: ['', '."name" ~ ', ''],
      params: [{ kind: 'self' }, { kind: 'value', value: '^A' }],
      anchorField: 'name',
    });
    // Pure JSON serializable
    expect(() => JSON.stringify(plan)).not.toThrow();
    // Deterministic across compiles
    expect(toPrisma(rule, { map: MAP, model: 'User' })).toEqual(plan);

    // Executing with only boolean `true` (no runtime) throws clearly
    await expect(executePrismaPlan(plan, {})).rejects.toThrow(/no runtime/i);
  });

  test('prefers @id String anchor on Org and falls back to first String scalar on Int-@id User', () => {
    engineGlobals.set('jsonRules.prismaOptions.rawWhere', true);

    const orgPlan = toPrisma(
      { field: 'name', operator: Operator.matches, value: '^A' },
      { map: MAP, model: 'Org' },
    );
    expect(rawWherePayloadOf(orgPlan.steps[0]).anchorField).toBe('id');

    const userPlan = toPrisma(
      { field: 'name', operator: Operator.matches, value: '^A' },
      { map: MAP, model: 'User' },
    );
    expect(rawWherePayloadOf(userPlan.steps[0]).anchorField).toBe('name');
  });

  test('stays off on non-postgresql providers, when per-call rawWhere: false, without map/model, on non-String models, and on @map fields', () => {
    engineGlobals.set('jsonRules.prismaOptions.rawWhere', true);

    // Non-postgres provider
    expect(() =>
      toPrisma(
        { field: 'name', operator: Operator.matches, value: '^A' },
        { map: MAP, model: 'User', datasource: { provider: 'mysql' } },
      ),
    ).toThrow();

    // Per-call rawWhere: false
    expect(() =>
      toPrisma(
        { field: 'name', operator: Operator.matches, value: '^A' },
        { map: MAP, model: 'User', rawWhere: false },
      ),
    ).toThrow();

    // Missing map/model
    expect(() => toPrisma({ field: 'name', operator: Operator.matches, value: '^A' })).toThrow();

    // Model with no String scalar field
    expect(
      validateRule(
        { field: 'count', operator: Operator.greaterThan, path: 'id', offset: { value: 1 } },
        { target: 'toPrisma', map: MAP, model: 'NumbersOnly' },
      ).ok,
    ).toBe(false);

    // @map column refused (banned)
    expect(
      validateRule(
        { field: 'mappedCol', operator: Operator.matches, value: '^A' },
        { target: 'toPrisma', map: MAP, model: 'Org' },
      ).ok,
    ).toBe(false);
    expect(() =>
      toPrisma(
        { field: 'mappedCol', operator: Operator.matches, value: '^A' },
        { map: MAP, model: 'Org' },
      ),
    ).toThrow();
  });

  test('enforces strict emitted provenance on __rawWhere and per-client adapter isolation', async () => {
    engineGlobals.set('jsonRules.prismaOptions.rawWhere', makeRuntime());
    const plan = toPrisma(
      { field: 'name', operator: Operator.matches, value: '^A' },
      { map: MAP, model: 'User' },
    );

    // Unwrapped Client B in the same process throws before materializing (prevents fail-open under NOT/every)
    await expect(executePrismaPlan(plan, PLAIN_CLIENT)).rejects.toThrow(
      /PostgreSQL raw-where adapter/i,
    );

    // Wrapped non-PostgreSQL client (e.g. MySQL) in the same process is also refused for a PostgreSQL plan
    await expect(executePrismaPlan(plan, WRAPPED_MYSQL_CLIENT)).rejects.toThrow(
      /PostgreSQL raw-where adapter/i,
    );

    // Payload is deeply frozen and backed by an immutable WeakMap (mutation cannot inject SQL)
    const whereObj = (plan.steps[0] as { where: Record<string, unknown> }).where;
    expect(Object.isFrozen(whereObj)).toBe(true);
    expect(Object.isFrozen(whereObj.__rawWhere)).toBe(true);
    expect(Object.isFrozen((whereObj.__rawWhere as { strings: readonly string[] }).strings)).toBe(
      true,
    );
    expect(() => {
      (whereObj.__rawWhere as { strings: string[] }).strings[0] = '1=1 OR ';
    }).toThrow();

    // Wrapped Client A materializes the emitted plan cleanly
    const where = await executePrismaPlan(plan, WRAPPED_CLIENT);
    expect(where).toEqual({
      name: { equals: '__fake_leaf__:|."name" ~ |:SELF,"^A"' },
    });

    // JSON round-tripped / cloned plan loses emitted provenance and MUST fail closed!
    const cloned = JSON.parse(JSON.stringify(plan));
    await expect(executePrismaPlan(cloned, WRAPPED_CLIENT)).rejects.toThrow(
      /not emitted|cloned or forged/i,
    );

    // Hand-forged __rawWhere in plan fails closed
    const forged = {
      steps: [
        {
          operation: 'where' as const,
          where: {
            __rawWhere: { v: 1, strings: ['1=1'], params: [], anchorField: 'name' },
          },
          refs: [{ path: [] }],
        },
      ],
    };
    await expect(executePrismaPlan(forged, WRAPPED_CLIENT)).rejects.toThrow(
      /not emitted|cloned or forged/i,
    );
  });

  test('rejects a malformed RawWhereRuntime', () => {
    expect(() =>
      engineGlobals.set('jsonRules.prismaOptions.rawWhere', {
        rawWhere: () => ({}),
        self: FAKE_SELF,
      } as never),
    ).toThrow(/RawWhereRuntime/i);
    expect(() =>
      engineGlobals.with(
        { 'jsonRules.prismaOptions.rawWhere': { rawWhere: () => ({}) } as never },
        () => undefined,
      ),
    ).toThrow(/RawWhereRuntime/i);
  });

  test('never rewrites or rejects literal JSON rule values containing a "path" key', () => {
    engineGlobals.set('jsonRules.prismaOptions.rawWhere', true);

    // Literal JSON value `{ path: 'org.name' }` stays intact, never rewritten to `'name'`
    const ciPlan = toPrisma(
      {
        field: 'meta',
        operator: Operator.equals,
        value: { path: 'org.name' },
        caseInsensitive: true,
      },
      { map: MAP, model: 'User' },
    );
    expect(rawWherePayloadOf(ciPlan.steps[0]).params).toEqual([
      { kind: 'self' },
      { kind: 'value', value: '{"path":"org.name"}' },
    ]);

    // Literal JSON value `{ path: 'secret' }` under notContains compiles cleanly
    const notContainsPlan = toPrisma(
      { field: 'meta', operator: Operator.notContains, value: { path: 'secret' } },
      { map: MAP, model: 'User' },
    );
    expect(rawWherePayloadOf(notContainsPlan.steps[0]).params).toEqual([
      { kind: 'self' },
      { kind: 'self' },
      { kind: 'value', value: '{"path":"secret"}' },
      { kind: 'self' },
    ]);
  });

  test("a condition on a list's items: compiled and valid when on, refused when off", () => {
    const over = (condition: unknown): Condition =>
      ({ field: 'tags', arrayOperator: 'atLeast', count: 2, condition }) as Condition;
    const rule = over({ field: '$', operator: 'startsWith', value: 'b' });
    const options = { map: MAP, model: 'User' };
    const codes = (candidate: Condition, rawWhere: boolean) =>
      validateRule(candidate, { ...options, target: 'toPrisma', rawWhere }).errors.map(
        ({ code }) => code,
      );

    expect(() => toPrisma(rule, { ...options, rawWhere: false })).toThrow(
      "'atLeast' over the list",
    );
    expect(codes(rule, false)).toContain('unsupported_prisma_array_operator');
    expect(
      rawWherePayloadOf(toPrisma(rule, { ...options, rawWhere: true }).steps[0]),
    ).toMatchObject({
      strings: [
        '(SELECT COUNT(*) FROM unnest(',
        '."tags") AS item(value) WHERE item.value LIKE ',
        ') >= ',
        '',
      ],
      params: [{ kind: 'self' }, { kind: 'value', value: 'b%' }, { kind: 'value', value: 2 }],
    });
    expect(codes(rule, true)).toEqual([]);

    for (const [condition, code] of [
      [{ field: 'name', operator: 'exists' }, 'unsupported_sql_field'],
      [{ field: '$', operator: 'equals', path: 'name' }, 'unsupported_sql_path'],
    ] as const) {
      expect(() => toPrisma(over(condition), { ...options, rawWhere: true })).toThrow();
      expect(codes(over(condition), true)).toEqual([code]);
    }
    const longer = { field: '$', operator: 'greaterThan', value: 'b' };
    for (const field of ['tags', 'meta.list'])
      for (const windowed of [
        { field, arrayOperator: 'notEmpty', filter: longer },
        {
          field,
          arrayOperator: 'any',
          condition: longer,
          orderBy: [{ field: '$', dir: 'desc' }],
          take: 1,
        },
      ] as Condition[]) {
        expect(() => toPrisma(windowed, { ...options, rawWhere: true })).toThrow('Windowing');
        expect(codes(windowed, true)).toContain('unsupported_prisma_window');
      }
    const reserved = over({ field: '$', operator: 'equals', value: { __rawWhere: 1 } });
    expect(() => toPrisma(reserved, { ...options, rawWhere: true })).toThrow('reserved');
    expect(codes(reserved, true)).not.toEqual([]);
  });

  test('rejects any __-prefixed key in rule values (validateRule and toPrisma)', () => {
    for (const payload of [
      { __rawWhere: { v: 1 } },
      { __step: 0 },
      { __field: { model: 'User', field: 'age' } },
      { __customInternal: true },
      { nested: [{ __hidden: 1 }] },
    ]) {
      const rule = { field: 'meta', operator: Operator.equals, value: payload };
      const validation = validateRule(rule);
      expect(validation.ok).toBe(false);
      expect(validation.errors.some((e) => e.code === 'reserved_key')).toBe(true);

      expect(() => toPrisma(rule, { map: MAP, model: 'User' })).toThrow(/__.*reserved/i);

      engineGlobals.with({ 'jsonRules.prismaOptions.rawWhere': true }, () => {
        expect(() =>
          toPrisma(
            { field: 'meta', operator: Operator.notContains, value: payload },
            { map: MAP, model: 'User' },
          ),
        ).toThrow(/__.*reserved/i);
      });
    }
  });

  test('composes cleanly with foldRelationFilters, andWhere, describeRule, and keeps toLensSelect rawWhere: false', async () => {
    engineGlobals.set('jsonRules.prismaOptions.rawWhere', makeRuntime());

    // Sibling to-one filters fold into ONE `{ org: { is: { AND: [...] } } }` join
    const plan = toPrisma(
      {
        all: [
          { field: 'org.name', operator: Operator.matches, value: '^A' },
          { field: 'org.plan', operator: Operator.equals, value: 'pro' },
        ],
      },
      { map: MAP, model: 'User' },
    );
    expect(Object.keys((plan.steps[0] as { where: Record<string, unknown> }).where)).toEqual([
      'org',
    ]);
    const where = await executePrismaPlan(plan, WRAPPED_CLIENT);
    expect(where).toEqual({
      org: {
        is: {
          AND: [
            { id: { equals: '__fake_leaf__:|."name" ~ |:SELF,"^A"' } },
            { plan: { equals: 'pro' } },
          ],
        },
      },
    });

    // Two rawWhere leaves under AND stay separate arms (never spread-merged)
    const twoRaw = toPrisma(
      {
        all: [
          { field: 'name', operator: Operator.matches, value: '^A' },
          { field: 'createdAt', dateOperator: DateOperator.dayIn, value: ['monday'] },
        ],
      },
      { map: MAP, model: 'User' },
    );
    expect(twoRaw.steps[0]?.refs).toEqual([{ path: ['AND', 0] }, { path: ['AND', 1] }]);

    // describeRule reports toPrisma supported when rawWhere is enabled (and checks Postgres RE2!)
    const lens = createLens({ maps: { db: MAP }, mapName: 'db', model: 'User' });
    const descOk = describeRule(
      { field: 'name', operator: Operator.matches, value: '^A\\d+$' },
      lens,
    );
    expect(descOk.supportedTargets).toContain('toPrisma');
    const descBadRe2 = describeRule(
      { field: 'name', operator: Operator.matches, value: '\\p{L}+' },
      lens,
    );
    expect(descBadRe2.supportedTargets).not.toContain('toPrisma');

    // toLensSelect refuses rawWhere clamps in PR 1 (stays synchronous & rawWhere: false)
    const clampedLens = {
      parent: lens,
      root: {
        relations: {
          posts: {
            where: { field: 'title', operator: Operator.matches, value: '^H' },
          },
        },
      },
    };
    expect(() => toLensSelect(clampedLens)).toThrow();
  });

  test('validates unlocked field/date rawWhere rules and keeps cross-relation/unsupported shapes refused', () => {
    engineGlobals.set('jsonRules.prismaOptions.rawWhere', true);
    const opts = { target: 'toPrisma' as const, map: MAP, model: 'User' };

    // Unlocked in rawWhere mode
    expect(validateRule({ field: 'name', operator: Operator.matches, value: '^A' }, opts).ok).toBe(
      true,
    );
    expect(
      validateRule(
        { field: 'createdAt', dateOperator: DateOperator.dayIn, value: ['monday'] },
        opts,
      ).ok,
    ).toBe(true);
    expect(
      validateRule(
        { field: 'age', operator: Operator.greaterThan, path: 'score', offset: { value: 2 } },
        opts,
      ).ok,
    ).toBe(true);
    expect(
      validateRule(
        { field: 'age', operator: Operator.greaterThan, value: 10, offset: { path: 'score' } },
        opts,
      ).ok,
    ).toBe(true);
    expect(
      validateRule(
        {
          field: 'createdAt',
          dateOperator: DateOperator.before,
          value: { ago: { days: { path: 'age' } } },
        },
        opts,
      ).ok,
    ).toBe(true);
    expect(
      validateRule(
        { field: 'tags', operator: Operator.contains, path: 'name', caseInsensitive: true },
        opts,
      ).ok,
    ).toBe(true);
    expect(
      validateRule(
        { field: 'meta.a.b', operator: Operator.equals, value: 'x', caseInsensitive: true },
        opts,
      ).ok,
    ).toBe(true);
    expect(
      validateRule(
        {
          field: 'createdAt',
          dateOperator: DateOperator.after,
          path: 'meta.when',
          offset: { value: { ago: { days: 1 } } },
        },
        opts,
      ).ok,
    ).toBe(true);
    expect(() =>
      toPrisma(
        {
          field: 'createdAt',
          dateOperator: DateOperator.after,
          path: 'meta.when',
          offset: { value: { ago: { days: 1 } } },
        },
        { map: MAP, model: 'User', now: new Date('2026-10-05T12:00:00Z') },
      ),
    ).not.toThrow();

    // Still refused in rawWhere mode (validateRule and toPrisma agree on every case):
    const refusedRules = [
      { field: 'name', operator: Operator.equals, path: 'org.name' },
      {
        field: 'posts',
        arrayOperator: ArrayOperator.any,
        condition: { field: 'views', operator: Operator.greaterThan, path: '$$.age' },
      },
      { field: 'name', operator: Operator.startsWith, path: 'name' },
      // Relation fields, non-date scalars, whole Json columns, non-text list member, text+offset, Json offset.path, CI Json list of objects (root and json-path), rolling-unit Json path
      { field: 'posts', operator: Operator.matches, value: '^A' },
      { field: 'org', dateOperator: DateOperator.dayIn, value: ['monday'] },
      { field: 'age', dateOperator: DateOperator.dayIn, value: ['monday'] },
      { field: 'meta', dateOperator: DateOperator.after, path: 'createdAt' },
      { field: 'createdAt', dateOperator: DateOperator.after, path: 'meta' },
      { field: 'tags', operator: Operator.contains, path: 'age' },
      { field: 'name', operator: Operator.greaterThan, path: 'age', offset: { value: 1 } },
      { field: 'name', operator: Operator.greaterThan, value: 'a', offset: { path: 'age' } },
      { field: 'age', operator: Operator.greaterThan, value: 10, offset: { path: 'meta.n' } },
      { field: 'meta', operator: Operator.equals, value: [{ a: 1 }], caseInsensitive: true },
      { field: 'meta.a', operator: Operator.equals, value: [{ x: 1 }], caseInsensitive: true },
      {
        field: 'createdAt',
        dateOperator: DateOperator.after,
        value: { ago: { days: { path: 'meta.n' } } },
      },
    ];
    for (const bad of refusedRules) {
      expect(validateRule(bad, opts).ok).toBe(false);
      expect(() => toPrisma(bad as never, { map: MAP, model: 'User', now: new Date() })).toThrow();
    }
  });
});
