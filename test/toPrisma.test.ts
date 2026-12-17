import { describe, expect, it } from 'bun:test';
import type { GroupByStep, ToPrismaResult, WhereStep } from '../index';
import {
  ArrayOperator,
  bindRule,
  DateOperator,
  executePrismaPlan,
  Operator,
  toPrisma,
} from '../index';
import { blogMap } from './fixtures/blogMap';
import { compositeFkMap } from './fixtures/compositeFkMap';
import { getWhere } from './fixtures/helpers';
import { implicitM2MMap } from './fixtures/implicitM2MMap';
import { multiRelMap } from './fixtures/multiRelMap';
import { orderMap } from './fixtures/orderMap';

// ─── Result shape ─────────────────────────────────────────────────────────────
describe('toPrisma result shape', () => {
  it('always returns steps array', () => {
    const result = toPrisma({ field: 'status', operator: Operator.equals, value: 'active' });
    expect(Array.isArray(result.steps)).toBe(true);
    expect(result.steps.length).toBeGreaterThan(0);
  });

  it('last step is always a WhereStep', () => {
    const result = toPrisma({ field: 'status', operator: Operator.equals, value: 'active' });
    const last = result.steps[result.steps.length - 1];
    expect(last.operation).toBe('where');
  });

  it('simple result has exactly one step (the WhereStep)', () => {
    const result = toPrisma({ field: 'status', operator: Operator.equals, value: 'active' });
    expect(result.steps).toHaveLength(1);
    expect(result.steps[0].operation).toBe('where');
  });
});

// ─── Scalar operators ─────────────────────────────────────────────────────────
describe('toPrisma scalar operators', () => {
  it('equals', () => {
    expect(
      getWhere(toPrisma({ field: 'status', operator: Operator.equals, value: 'active' })),
    ).toEqual({ status: { equals: 'active' } });
  });

  it('equals null', () => {
    expect(
      getWhere(toPrisma({ field: 'deletedAt', operator: Operator.equals, value: null })),
    ).toEqual({ deletedAt: { equals: null } });
  });

  it('notEquals', () => {
    expect(
      getWhere(toPrisma({ field: 'role', operator: Operator.notEquals, value: 'guest' })),
    ).toEqual({ role: { not: 'guest' } });
  });

  it('lessThan', () => {
    expect(getWhere(toPrisma({ field: 'age', operator: Operator.lessThan, value: 18 }))).toEqual({
      age: { lt: 18 },
    });
  });

  it('lessThanEquals', () => {
    expect(
      getWhere(toPrisma({ field: 'price', operator: Operator.lessThanEquals, value: 100 })),
    ).toEqual({ price: { lte: 100 } });
  });

  it('greaterThan', () => {
    expect(
      getWhere(toPrisma({ field: 'score', operator: Operator.greaterThan, value: 50 })),
    ).toEqual({ score: { gt: 50 } });
  });

  it('greaterThanEquals', () => {
    expect(
      getWhere(toPrisma({ field: 'rating', operator: Operator.greaterThanEquals, value: 4.5 })),
    ).toEqual({ rating: { gte: 4.5 } });
  });

  it('in', () => {
    expect(
      getWhere(toPrisma({ field: 'status', operator: Operator.in, value: ['active', 'pending'] })),
    ).toEqual({ status: { in: ['active', 'pending'] } });
  });

  it('notIn', () => {
    expect(
      getWhere(toPrisma({ field: 'role', operator: Operator.notIn, value: ['banned'] })),
    ).toEqual({ role: { notIn: ['banned'] } });
  });

  it('contains', () => {
    expect(
      getWhere(toPrisma({ field: 'name', operator: Operator.contains, value: 'Alice' })),
    ).toEqual({ name: { contains: 'Alice' } });
  });

  it('notContains', () => {
    expect(
      getWhere(toPrisma({ field: 'email', operator: Operator.notContains, value: 'spam' })),
    ).toEqual({ NOT: { email: { contains: 'spam' } } });
  });

  it('startsWith', () => {
    expect(
      getWhere(toPrisma({ field: 'name', operator: Operator.startsWith, value: 'Admin' })),
    ).toEqual({ name: { startsWith: 'Admin' } });
  });

  it('endsWith', () => {
    expect(
      getWhere(toPrisma({ field: 'email', operator: Operator.endsWith, value: '@acme.com' })),
    ).toEqual({ email: { endsWith: '@acme.com' } });
  });

  it('between', () => {
    expect(
      getWhere(toPrisma({ field: 'age', operator: Operator.between, value: [18, 65] })),
    ).toEqual({ age: { gte: 18, lte: 65 } });
  });

  it('[P2] between auto-sorts reversed range', () => {
    expect(
      getWhere(toPrisma({ field: 'age', operator: Operator.between, value: [65, 18] })),
    ).toEqual({ age: { gte: 18, lte: 65 } });
  });

  it('notBetween', () => {
    expect(
      getWhere(toPrisma({ field: 'score', operator: Operator.notBetween, value: [0, 10] })),
    ).toEqual({ NOT: { score: { gte: 0, lte: 10 } } });
  });

  it('[P2] notBetween auto-sorts reversed range', () => {
    expect(
      getWhere(toPrisma({ field: 'score', operator: Operator.notBetween, value: [10, 0] })),
    ).toEqual({ NOT: { score: { gte: 0, lte: 10 } } });
  });

  it('isEmpty', () => {
    expect(getWhere(toPrisma({ field: 'bio', operator: Operator.isEmpty }))).toEqual({
      OR: [{ bio: { equals: null } }, { bio: { equals: '' } }],
    });
  });

  it('notEmpty', () => {
    expect(getWhere(toPrisma({ field: 'name', operator: Operator.notEmpty }))).toEqual({
      AND: [{ name: { not: null } }, { name: { not: '' } }],
    });
  });

  it('isEmpty composes inside all (AND) with other conditions', () => {
    const result = toPrisma({
      all: [
        { field: 'bio', operator: Operator.isEmpty },
        { field: 'notes', operator: Operator.isEmpty },
        { field: 'status', operator: Operator.equals, value: 'active' },
      ],
    });
    expect(getWhere(result)).toEqual({
      AND: [
        { OR: [{ bio: { equals: null } }, { bio: { equals: '' } }] },
        { OR: [{ notes: { equals: null } }, { notes: { equals: '' } }] },
        { status: { equals: 'active' } },
      ],
    });
  });

  it('notEmpty composes inside any (OR) with other conditions', () => {
    const result = toPrisma({
      any: [
        { field: 'bio', operator: Operator.notEmpty },
        { field: 'name', operator: Operator.notEmpty },
      ],
    });
    expect(getWhere(result)).toEqual({
      OR: [
        { AND: [{ bio: { not: null } }, { bio: { not: '' } }] },
        { AND: [{ name: { not: null } }, { name: { not: '' } }] },
      ],
    });
  });

  it('isEmpty + notEmpty mixed in compound condition', () => {
    const result = toPrisma({
      all: [
        { field: 'email', operator: Operator.notEmpty },
        { field: 'deletedAt', operator: Operator.isEmpty },
      ],
    });
    expect(getWhere(result)).toEqual({
      AND: [
        { email: { not: null } },
        { email: { not: '' } },
        { OR: [{ deletedAt: { equals: null } }, { deletedAt: { equals: '' } }] },
      ],
    });
  });

  it('exists', () => {
    expect(getWhere(toPrisma({ field: 'avatar', operator: Operator.exists }))).toEqual({
      avatar: { not: null },
    });
  });

  it('notExists', () => {
    expect(getWhere(toPrisma({ field: 'deletedAt', operator: Operator.notExists }))).toEqual({
      deletedAt: { equals: null },
    });
  });

  it('dot-notation → nested relation filter (no map)', () => {
    expect(
      getWhere(toPrisma({ field: 'user.email', operator: Operator.equals, value: 'x@y.com' })),
    ).toEqual({ user: { email: { equals: 'x@y.com' } } });
  });
});

// ─── path ref ─────────────────────────────────────────────────────────────────
describe('toPrisma path ref', () => {
  it("a caller's value is a bind, resolved before compiling", () => {
    const result = toPrisma(
      bindRule(
        { field: 'userId', operator: Operator.equals, bind: 'currentUserId' },
        {
          currentUserId: '123',
        },
      ),
    );
    expect(getWhere(result)).toEqual({ userId: { equals: '123' } });
  });

  it('a bare path is a column of the root row: a field reference between same-type columns', () => {
    const result = toPrisma(
      { field: 'name', operator: Operator.equals, path: 'email' },
      { map: blogMap, model: 'User' },
    );
    expect(getWhere(result)).toEqual({
      name: { equals: { __field: { model: 'User', field: 'email' } } },
    });
  });

  it('a column comparison without the map and model → throws', () => {
    expect(() =>
      toPrisma({ field: 'userId', operator: Operator.equals, path: 'currentUser.id' }),
    ).toThrow('needs the map and model');
    expect(() =>
      toPrisma({ field: 'endDate', operator: Operator.greaterThan, path: '$.startDate' }),
    ).toThrow('Prisma rail');
  });

  it('a column comparison across types → throws', () => {
    expect(() =>
      toPrisma(
        { field: 'createdAt', operator: Operator.greaterThan, path: 'name' },
        { map: blogMap, model: 'User' },
      ),
    ).toThrow('not the same type');
  });

  it('date rule: a bound date resolves', () => {
    const since = new Date('2024-01-01');
    const result = toPrisma(
      bindRule({ field: 'createdAt', dateOperator: DateOperator.after, bind: 'since' }, { since }),
    );
    expect(getWhere(result)).toEqual({ createdAt: { gt: since } });
  });

  it('date rule: a path → throws (a date column compare has no Prisma form)', () => {
    expect(() =>
      toPrisma({ field: 'endDate', dateOperator: DateOperator.after, path: '$.startDate' }),
    ).toThrow('Prisma rail');
    expect(() =>
      toPrisma({ field: 'endDate', dateOperator: DateOperator.after, path: 'startDate' }),
    ).toThrow('Prisma rail');
  });
});

// ─── Map-aware field traversal ────────────────────────────────────────────────
describe('toPrisma map-aware traversal', () => {
  it('scalar field → direct filter (no JSON path)', () => {
    const result = toPrisma(
      { field: 'email', operator: Operator.equals, value: 'a@b.com' },
      { map: blogMap, model: 'User' },
    );
    expect(getWhere(result)).toEqual({ email: { equals: 'a@b.com' } });
  });

  it('json field with one sub-key → Prisma JSON path', () => {
    const result = toPrisma(
      { field: 'metadata.theme', operator: Operator.equals, value: 'dark' },
      { map: blogMap, model: 'User' },
    );
    expect(getWhere(result)).toEqual({ metadata: { path: ['theme'], equals: 'dark' } });
  });

  it('json field with nested sub-keys → Prisma JSON path array', () => {
    const result = toPrisma(
      { field: 'metadata.display.mode', operator: Operator.equals, value: 'compact' },
      { map: blogMap, model: 'User' },
    );
    expect(getWhere(result)).toEqual({
      metadata: { path: ['display', 'mode'], equals: 'compact' },
    });
  });

  it('a json field through a to-many relation is an array rule', () => {
    expect(() =>
      toPrisma(
        { field: 'posts.settings.theme', operator: Operator.equals, value: 'dark' },
        { map: blogMap, model: 'User' },
      ),
    ).toThrow("reads through the to-many relation 'posts'");
  });

  it('relation traversal → nested relation filter (not JSON path)', () => {
    const result = toPrisma(
      { field: 'author.email', operator: Operator.equals, value: 'test@test.com' },
      { map: blogMap, model: 'Post' },
    );
    expect(getWhere(result)).toEqual({ author: { email: { equals: 'test@test.com' } } });
  });

  it('field not in map → falls back to nested filter', () => {
    const result = toPrisma(
      { field: 'unknownField.sub', operator: Operator.equals, value: 'x' },
      { map: blogMap, model: 'User' },
    );
    expect(getWhere(result)).toEqual({ unknownField: { sub: { equals: 'x' } } });
  });

  it('no map provided → nested filter (unchanged behavior)', () => {
    const result = toPrisma({ field: 'metadata.theme', operator: Operator.equals, value: 'dark' });
    expect(getWhere(result)).toEqual({ metadata: { theme: { equals: 'dark' } } });
  });
});

// ─── Multi-step count operators ───────────────────────────────────────────────
describe('toPrisma multi-step count operators', () => {
  it('atLeast → GroupByStep + WhereStep with __step ref', () => {
    const result = toPrisma(
      {
        field: 'posts',
        arrayOperator: ArrayOperator.atLeast,
        count: 3,
        condition: { field: 'published', operator: Operator.equals, value: true },
      },
      { map: blogMap, model: 'User' },
    );

    expect(result.steps).toHaveLength(2);
    const groupBy = result.steps[0] as GroupByStep;
    expect(groupBy.operation).toBe('groupBy');
    expect(groupBy.model).toBe('Post');
    expect(groupBy.args.by).toEqual(['authorId']);
    expect(groupBy.args.where).toEqual({ published: { equals: true } });
    expect(groupBy.args.having).toEqual({ authorId: { _count: { gte: 3 } } });
    expect(groupBy.extract).toBe('authorId');

    const w = result.steps[1] as WhereStep;
    expect(w.operation).toBe('where');
    expect(w.where).toEqual({ id: { in: { __step: 0 } } });
  });

  it('atMost → NOT-IN over an atLeast count+1 step (zero-match roots included)', () => {
    const result = toPrisma(
      {
        field: 'posts',
        arrayOperator: ArrayOperator.atMost,
        count: 5,
        condition: { field: 'published', operator: Operator.equals, value: true },
      },
      { map: blogMap, model: 'User' },
    );
    const groupBy = result.steps[0] as GroupByStep;
    expect(groupBy.args.having).toEqual({ authorId: { _count: { gte: 6 } } });
    expect((result.steps[1] as WhereStep).where).toEqual({ NOT: { id: { in: { __step: 0 } } } });
  });

  it('exactly N>=1 → having equals, direct IN form', () => {
    const result = toPrisma(
      {
        field: 'posts',
        arrayOperator: ArrayOperator.exactly,
        count: 2,
        condition: { field: 'published', operator: Operator.equals, value: true },
      },
      { map: blogMap, model: 'User' },
    );
    const groupBy = result.steps[0] as GroupByStep;
    expect(groupBy.args.having).toEqual({ authorId: { _count: { equals: 2 } } });
  });

  it('missing count throws, as check() does', () => {
    expect(() =>
      toPrisma(
        {
          field: 'posts',
          arrayOperator: ArrayOperator.atLeast,
          condition: { field: 'published', operator: Operator.equals, value: true },
        },
        { map: blogMap, model: 'User' },
      ),
    ).toThrow('requires a count');
  });

  it('atLeast without map → throws', () => {
    expect(() =>
      toPrisma({ field: 'posts', arrayOperator: ArrayOperator.atLeast, count: 2 }),
    ).toThrow();
  });

  it('atMost without map → throws', () => {
    expect(() =>
      toPrisma({ field: 'posts', arrayOperator: ArrayOperator.atMost, count: 2 }),
    ).toThrow();
  });

  it('exactly without map → throws', () => {
    expect(() =>
      toPrisma({ field: 'posts', arrayOperator: ArrayOperator.exactly, count: 1 }),
    ).toThrow();
  });

  it('multiple count conditions → merged when sharing where, sequential step refs when distinct', () => {
    const merged = toPrisma(
      {
        all: [
          {
            field: 'posts',
            arrayOperator: ArrayOperator.atLeast,
            count: 2,
            condition: { field: 'published', operator: Operator.equals, value: true },
          },
          {
            field: 'posts',
            arrayOperator: ArrayOperator.atMost,
            count: 10,
            condition: { field: 'published', operator: Operator.equals, value: true },
          },
        ],
      },
      { map: blogMap, model: 'User' },
    );
    expect(merged.steps).toHaveLength(2);
    expect(merged.steps[0]).toEqual({
      operation: 'groupBy',
      model: 'Post',
      args: {
        by: ['authorId'],
        where: { published: { equals: true } },
        having: { authorId: { _count: { gte: 2, lte: 10 } } },
      },
      extract: 'authorId',
    });
    expect((merged.steps[1] as WhereStep).where).toEqual({ id: { in: { __step: 0 } } });

    const distinct = toPrisma(
      {
        all: [
          {
            field: 'posts',
            arrayOperator: ArrayOperator.atLeast,
            count: 2,
            condition: { field: 'published', operator: Operator.equals, value: true },
          },
          {
            field: 'posts',
            arrayOperator: ArrayOperator.atMost,
            count: 10,
            condition: { field: 'published', operator: Operator.equals, value: false },
          },
        ],
      },
      { map: blogMap, model: 'User' },
    );
    expect(distinct.steps).toHaveLength(3);
    expect(distinct.steps[0].operation).toBe('groupBy');
    expect(distinct.steps[1].operation).toBe('groupBy');
    expect(distinct.steps[2].operation).toBe('where');

    const w = distinct.steps[2] as WhereStep;
    expect(w.where).toEqual({
      AND: [{ id: { in: { __step: 0 } } }, { NOT: { id: { in: { __step: 1 } } } }],
    });
  });
});

// ─── executePrismaPlan ───────────────────────────────────────────────────
describe('executePrismaPlan', () => {
  it('no groupBy steps → returns where directly', async () => {
    const result = toPrisma({ field: 'id', operator: Operator.equals, value: '123' });
    const resolved = await executePrismaPlan(result, {});
    expect(resolved).toEqual({ id: { equals: '123' } });
  });

  it('resolves __step sentinels with groupBy results', async () => {
    const result = toPrisma(
      {
        field: 'posts',
        arrayOperator: ArrayOperator.atLeast,
        count: 2,
        condition: { field: 'published', operator: Operator.equals, value: true },
      },
      { map: blogMap, model: 'User' },
    );

    const mockDelegate = {
      post: {
        groupBy: async () => [{ authorId: 'user-1' }, { authorId: 'user-2' }],
      },
    };

    const resolved = await executePrismaPlan(result, mockDelegate);
    expect(resolved).toEqual({ id: { in: ['user-1', 'user-2'] } });
  });

  it('resolves nested __step sentinels', async () => {
    const plan: ToPrismaResult = {
      steps: [
        {
          operation: 'groupBy',
          model: 'Post',
          args: { by: ['authorId'], where: {}, having: {} },
          extract: 'authorId',
        },
        {
          operation: 'where',
          where: { AND: [{ id: { in: { __step: 0 } } }, { status: { equals: 'active' } }] },
          refs: [{ path: ['AND', 0, 'id', 'in'] }],
        },
      ],
    };

    const mockDelegate = {
      post: { groupBy: async () => [{ authorId: 'u1' }] },
    };

    const resolved = await executePrismaPlan(plan, mockDelegate);
    expect(resolved).toEqual({ AND: [{ id: { in: ['u1'] } }, { status: { equals: 'active' } }] });
  });

  it('resolves only the locations the step records: an unrecorded sentinel is data', async () => {
    const where = { AND: [{ id: { in: { __step: 0 } } }] };
    const plan: ToPrismaResult = {
      steps: [
        {
          operation: 'groupBy',
          model: 'Post',
          args: { by: ['authorId'], where: {}, having: {} },
          extract: 'authorId',
        },
        { operation: 'where', where },
      ],
    };
    const mockDelegate = { post: { groupBy: async () => [{ authorId: 'u1' }] } };
    expect(await executePrismaPlan(plan, mockDelegate)).toEqual(where);
  });

  it('drops rows with a null join FK from the membership set (nullable FK relation)', async () => {
    const result = toPrisma(
      {
        field: 'posts',
        arrayOperator: ArrayOperator.atLeast,
        count: 2,
        condition: { field: 'published', operator: Operator.equals, value: true },
      },
      { map: blogMap, model: 'User' },
    );

    // groupBy over a nullable FK yields a null group for orphaned rows. That null
    // must not ride into the `in` array — Prisma rejects a mixed null+string `in`.
    const mockDelegate = {
      post: {
        groupBy: async () => [{ authorId: 'user-1' }, { authorId: null }, { authorId: 'user-2' }],
      },
    };

    const resolved = await executePrismaPlan(result, mockDelegate);
    expect(resolved).toEqual({ id: { in: ['user-1', 'user-2'] } });
  });

  it('all join FKs null → empty membership set (in: [] matches nothing)', async () => {
    const result = toPrisma(
      {
        field: 'posts',
        arrayOperator: ArrayOperator.atLeast,
        count: 2,
        condition: { field: 'published', operator: Operator.equals, value: true },
      },
      { map: blogMap, model: 'User' },
    );

    const mockDelegate = {
      post: { groupBy: async () => [{ authorId: null }] },
    };

    const resolved = await executePrismaPlan(result, mockDelegate);
    expect(resolved).toEqual({ id: { in: [] } });
  });

  it('throws when delegate missing for model', async () => {
    const result = toPrisma(
      {
        field: 'posts',
        arrayOperator: ArrayOperator.atLeast,
        count: 2,
        condition: { field: 'published', operator: Operator.equals, value: true },
      },
      { map: blogMap, model: 'User' },
    );
    await expect(executePrismaPlan(result, {})).rejects.toThrow('post');
  });

  it('throws when __step index out of range', async () => {
    const plan: ToPrismaResult = {
      steps: [
        {
          operation: 'where',
          where: { id: { in: { __step: 5 } } },
          refs: [{ path: ['id', 'in'] }],
        },
      ],
    };
    await expect(executePrismaPlan(plan, {})).rejects.toThrow('out of range');
  });
});

// ─── Date operators ───────────────────────────────────────────────────────────
describe('toPrisma date operators', () => {
  const d = new Date('2024-01-01');

  it('before', () => {
    expect(
      getWhere(toPrisma({ field: 'createdAt', dateOperator: DateOperator.before, value: d })),
    ).toEqual({ createdAt: { lt: d } });
  });

  it('after', () => {
    expect(
      getWhere(toPrisma({ field: 'createdAt', dateOperator: DateOperator.after, value: d })),
    ).toEqual({ createdAt: { gt: d } });
  });

  it('onOrBefore', () => {
    expect(
      getWhere(toPrisma({ field: 'expiresAt', dateOperator: DateOperator.onOrBefore, value: d })),
    ).toEqual({ expiresAt: { lte: d } });
  });

  it('onOrAfter', () => {
    expect(
      getWhere(toPrisma({ field: 'startDate', dateOperator: DateOperator.onOrAfter, value: d })),
    ).toEqual({ startDate: { gte: d } });
  });

  it('between', () => {
    const end = new Date('2024-12-31');
    expect(
      getWhere(
        toPrisma({ field: 'eventDate', dateOperator: DateOperator.between, value: [d, end] }),
      ),
    ).toEqual({ eventDate: { gte: d, lte: end } });
  });

  it('[P2] between auto-sorts reversed date range', () => {
    const end = new Date('2024-12-31');
    expect(
      getWhere(
        toPrisma({ field: 'eventDate', dateOperator: DateOperator.between, value: [end, d] }),
      ),
    ).toEqual({ eventDate: { gte: d, lte: end } });
  });

  it('notBetween', () => {
    const end = new Date('2024-12-31');
    expect(
      getWhere(
        toPrisma({ field: 'eventDate', dateOperator: DateOperator.notBetween, value: [d, end] }),
      ),
    ).toEqual({ NOT: { eventDate: { gte: d, lte: end } } });
  });

  it('[P2] notBetween auto-sorts reversed date range', () => {
    const end = new Date('2024-12-31');
    expect(
      getWhere(
        toPrisma({ field: 'eventDate', dateOperator: DateOperator.notBetween, value: [end, d] }),
      ),
    ).toEqual({ NOT: { eventDate: { gte: d, lte: end } } });
  });

  it('dayIn → throws (no Prisma equivalent)', () => {
    expect(() =>
      toPrisma({ field: 'scheduledAt', dateOperator: DateOperator.dayIn, value: ['monday'] }),
    ).toThrow();
  });
});

// ─── Logical operators ────────────────────────────────────────────────────────
describe('toPrisma logical operators', () => {
  it('all (AND)', () => {
    const result = toPrisma({
      all: [
        { field: 'status', operator: Operator.equals, value: 'active' },
        { field: 'verified', operator: Operator.equals, value: true },
      ],
    });
    expect(getWhere(result)).toEqual({
      AND: [{ status: { equals: 'active' } }, { verified: { equals: true } }],
    });
  });

  it('empty all → {}', () => {
    expect(getWhere(toPrisma({ all: [] }))).toEqual({});
  });

  it('any (OR)', () => {
    const result = toPrisma({
      any: [
        { field: 'role', operator: Operator.equals, value: 'admin' },
        { field: 'role', operator: Operator.equals, value: 'superadmin' },
      ],
    });
    expect(getWhere(result)).toEqual({
      OR: [{ role: { equals: 'admin' } }, { role: { equals: 'superadmin' } }],
    });
  });

  it('if/then', () => {
    const result = toPrisma({
      if: { field: 'type', operator: Operator.equals, value: 'premium' },
      then: { field: 'credits', operator: Operator.greaterThan, value: 0 },
    });
    expect(getWhere(result)).toEqual({
      OR: [{ type: { not: 'premium' } }, { credits: { gt: 0 } }],
    });
  });

  it('boolean true → empty where', () => {
    expect(getWhere(toPrisma(true))).toEqual({});
  });

  it('boolean false → empty OR (matches nothing, like toSql FALSE)', () => {
    expect(getWhere(toPrisma(false))).toEqual({ OR: [] });
  });
});

// ─── Array operators (Prisma-native) ─────────────────────────────────────────
describe('toPrisma array operators', () => {
  it('all → none in the complement', () => {
    const result = toPrisma({
      field: 'posts',
      arrayOperator: ArrayOperator.all,
      condition: { field: 'published', operator: Operator.equals, value: true },
    });
    // `every` passes a child whose condition is NULL; no child in the complement is exact.
    expect(getWhere(result)).toEqual({ posts: { none: { published: { not: true } } } });
  });

  it('any → some', () => {
    const result = toPrisma({
      field: 'comments',
      arrayOperator: ArrayOperator.any,
      condition: { field: 'approved', operator: Operator.equals, value: true },
    });
    expect(getWhere(result)).toEqual({ comments: { some: { approved: { equals: true } } } });
  });

  it('none → none', () => {
    const result = toPrisma({
      field: 'reports',
      arrayOperator: ArrayOperator.none,
      condition: { field: 'resolved', operator: Operator.equals, value: false },
    });
    expect(getWhere(result)).toEqual({ reports: { none: { resolved: { equals: false } } } });
  });

  it('empty → none: {}', () => {
    expect(getWhere(toPrisma({ field: 'tags', arrayOperator: ArrayOperator.empty }))).toEqual({
      tags: { none: {} },
    });
  });

  it('notEmpty → some: {}', () => {
    expect(getWhere(toPrisma({ field: 'tags', arrayOperator: ArrayOperator.notEmpty }))).toEqual({
      tags: { some: {} },
    });
  });
});

// ─── Error cases ──────────────────────────────────────────────────────────────
describe('toPrisma error cases', () => {
  it('matches → throws (no Prisma equivalent)', () => {
    expect(() => toPrisma({ field: 'phone', operator: Operator.matches, value: '^\\+1' })).toThrow(
      'matches',
    );
  });

  it('notMatches → throws', () => {
    expect(() => toPrisma({ field: 'code', operator: Operator.notMatches, value: 'test' })).toThrow(
      'notMatches',
    );
  });

  it('between without array → throws', () => {
    expect(() => toPrisma({ field: 'age', operator: Operator.between, value: 18 })).toThrow(
      'array',
    );
  });
});

// ─── Multiple relations between same two models ───────────────────────────────
describe('toPrisma multiple relations between same two models', () => {
  it('count on first back-relation finds correct FK via relationName', () => {
    const result = toPrisma(
      {
        field: 'authoredPosts',
        arrayOperator: ArrayOperator.atLeast,
        count: 2,
        condition: { field: 'authorId', operator: Operator.exists },
      },
      { map: multiRelMap, model: 'User' },
    );
    const groupBy = result.steps[0] as GroupByStep;
    expect(groupBy.args.by).toEqual(['authorId']);
    expect(groupBy.extract).toBe('authorId');
  });

  it('count on second back-relation finds correct FK via relationName', () => {
    const result = toPrisma(
      {
        field: 'editedPosts',
        arrayOperator: ArrayOperator.atLeast,
        count: 2,
        condition: { field: 'editorId', operator: Operator.exists },
      },
      { map: multiRelMap, model: 'User' },
    );
    const groupBy = result.steps[0] as GroupByStep;
    expect(groupBy.args.by).toEqual(['editorId']);
    expect(groupBy.extract).toBe('editorId');
  });
});

// ─── Implicit many-to-many error ─────────────────────────────────────────────
describe('toPrisma implicit many-to-many', () => {
  it('count operator on implicit M2M → descriptive error', () => {
    expect(() =>
      toPrisma(
        { field: 'categories', arrayOperator: ArrayOperator.atLeast, count: 2 },
        { map: implicitM2MMap, model: 'Post' },
      ),
    ).toThrow('implicit many-to-many');
  });
});

// ─── Composite FK error in count operators ────────────────────────────────────
describe('toPrisma composite FK', () => {
  it('count operator on composite FK relation → descriptive error', () => {
    expect(() =>
      toPrisma(
        { field: 'items', arrayOperator: ArrayOperator.atLeast, count: 2 },
        { map: compositeFkMap, model: 'Order' },
      ),
    ).toThrow('composite FK');
  });
});

// ─── Aggregate condition compositions ────────────────────────────────────────

describe('toPrisma aggregate with date condition', () => {
  it('date condition generates where with date filter on groupBy step', () => {
    const result = toPrisma(
      {
        field: 'orders',
        aggregate: { mode: 'sum', field: 'total' },
        condition: {
          field: 'createdAt',
          dateOperator: DateOperator.after,
          value: '2026-01-01',
        },
        operator: Operator.greaterThan,
        value: 1000,
      },
      { map: orderMap, model: 'User' },
    );
    expect(result.steps).toHaveLength(2);
    const step = result.steps[0] as GroupByStep;
    expect(step.args.where).toEqual({ createdAt: { gt: new Date('2026-01-01T00:00:00.000Z') } });
    expect(step.args.having).toEqual({ total: { _sum: { gt: 1000 } } });
    expect(getWhere(result)).toEqual({ id: { in: { __step: 0 } } });
  });

  it('date between condition generates gte/lte where', () => {
    const result = toPrisma(
      {
        field: 'orders',
        aggregate: { mode: 'sum', field: 'total' },
        condition: {
          field: 'createdAt',
          dateOperator: DateOperator.between,
          value: ['2026-01-01', '2026-12-31'],
        },
        operator: Operator.greaterThan,
        value: 500,
      },
      { map: orderMap, model: 'User' },
    );
    const step = result.steps[0] as GroupByStep;
    const where = step.args.where as Record<string, unknown>;
    expect(where.createdAt).toBeDefined();
  });
});

describe('toPrisma aggregate with compound conditions', () => {
  it('date + scalar condition combined with all', () => {
    const result = toPrisma(
      {
        field: 'orders',
        aggregate: { mode: 'sum', field: 'total' },
        condition: {
          all: [
            { field: 'status', operator: Operator.equals, value: 'completed' },
            { field: 'createdAt', dateOperator: DateOperator.after, value: '2026-01-01' },
          ],
        },
        operator: Operator.greaterThan,
        value: 1000,
      },
      { map: orderMap, model: 'User' },
    );
    const step = result.steps[0] as GroupByStep;
    expect(step.args.where).toEqual({
      AND: [
        { status: { equals: 'completed' } },
        { createdAt: { gt: new Date('2026-01-01T00:00:00.000Z') } },
      ],
    });
  });

  it('any condition — status in multiple values', () => {
    const result = toPrisma(
      {
        field: 'orders',
        aggregate: { mode: 'avg', field: 'total' },
        condition: {
          any: [
            { field: 'status', operator: Operator.equals, value: 'completed' },
            { field: 'status', operator: Operator.equals, value: 'shipped' },
          ],
        },
        operator: Operator.greaterThan,
        value: 100,
      },
      { map: orderMap, model: 'User' },
    );
    const step = result.steps[0] as GroupByStep;
    expect(step.args.where).toEqual({
      OR: [{ status: { equals: 'completed' } }, { status: { equals: 'shipped' } }],
    });
  });
});

describe('toPrisma aggregate with dot-path and conditions', () => {
  it('dot-path + date condition', () => {
    const result = toPrisma(
      {
        field: 'department.projects',
        aggregate: { mode: 'sum', field: 'budget' },
        condition: { field: 'status', operator: Operator.equals, value: 'active' },
        operator: Operator.greaterThan,
        value: 50000,
      },
      { map: orderMap, model: 'User' },
    );
    expect(result.steps).toHaveLength(2);
    const step = result.steps[0] as GroupByStep;
    expect(step.model).toBe('Project');
    expect(step.args.by).toEqual(['departmentId']);
    expect(step.args.where).toEqual({ status: { equals: 'active' } });
    expect(step.args.having).toEqual({ budget: { _sum: { gt: 50000 } } });
    // Should nest through the intermediate relation
    expect(getWhere(result)).toEqual({ department: { id: { in: { __step: 0 } } } });
  });

  it('aggregate inside all with other conditions', () => {
    const result = toPrisma(
      {
        all: [
          { field: 'departmentId', operator: Operator.exists },
          {
            field: 'orders',
            aggregate: { mode: 'sum', field: 'total' },
            condition: { field: 'status', operator: Operator.equals, value: 'completed' },
            operator: Operator.greaterThan,
            value: 1000,
          },
        ],
      },
      { map: orderMap, model: 'User' },
    );
    const where = getWhere(result);
    expect(where).toEqual({
      AND: [{ departmentId: { not: null } }, { id: { in: { __step: 0 } } }],
    });
    const step = result.steps[0] as GroupByStep;
    expect(step.args.where).toEqual({ status: { equals: 'completed' } });
  });
});

// ─── executePrismaPlan preserves compiled leaf objects ──────────────────
describe('executePrismaPlan — Date leaves survive step-ref resolution', () => {
  it('a compiled Date in the where is returned as the same instant, not {}', async () => {
    const plan = toPrisma(
      { field: 'createdAt', dateOperator: DateOperator.after, value: '2024-01-01T00:00:00.000Z' },
      { map: blogMap, model: 'Post' },
    );
    const where = await executePrismaPlan(plan, {});
    const gt = (where.createdAt as { gt: unknown }).gt;
    expect(gt instanceof Date).toBe(true);
    expect((gt as Date).toISOString()).toBe('2024-01-01T00:00:00.000Z');
  });
});
