import { describe, expect, test } from 'bun:test';
import {
  ArrayOperator,
  DateOperator,
  type LensFieldMap,
  Operator,
  toPrisma,
  toSql,
  validateRule,
} from '../index';

const windowedArray = {
  field: 'fanMissions',
  orderBy: [{ field: 'completedAt', dir: 'desc' as const }],
  take: 1,
  arrayOperator: ArrayOperator.all,
  condition: { field: 'status', operator: Operator.equals, value: 'done' },
};

describe('Windowing — compilers reject windowed rules (no silent miscompile)', () => {
  test('toPrisma throws for a windowed rule', () => {
    expect(() => toPrisma(windowedArray)).toThrow(/window|orderBy|take|skip/i);
  });

  test('toSql throws for a windowed rule', () => {
    expect(() => toSql(windowedArray)).toThrow(/window|orderBy|take|skip/i);
  });

  test('toPrisma throws for a windowed aggregate rule', () => {
    const windowedAgg = {
      field: 'orders',
      orderBy: [{ field: 'createdAt', dir: 'desc' as const }],
      take: 2,
      aggregate: { mode: 'sum' as const, field: 'amount' },
      operator: Operator.greaterThan,
      value: 100,
    };
    expect(() => toPrisma(windowedAgg)).toThrow(/window|orderBy|take|skip/i);
  });
});

describe('Windowing — pre-window filter with ordering', () => {
  const filteredExtremal = {
    field: 'fanMissions',
    filter: { field: 'status', operator: Operator.equals, value: 'completed' },
    orderBy: [{ field: 'completedAt', dir: 'desc' as const }],
    take: 1,
    arrayOperator: ArrayOperator.all,
    condition: {
      field: 'completedAt',
      dateOperator: DateOperator.before,
      value: { ago: { days: 30 } },
    },
  };
  const filteredNonExtremal = { ...filteredExtremal, take: 2 };

  test('toPrisma compiles an aligned filtered extremal window (take:1)', () => {
    const plan = toPrisma(filteredExtremal, { now: new Date('2026-06-11T00:00:00Z') });
    expect(plan.steps).toHaveLength(1);
    expect(validateRule(filteredExtremal, { target: 'toPrisma' }).ok).toBe(true);
  });

  test('toPrisma throws for a non-extremal filtered window (take:2)', () => {
    expect(() => toPrisma(filteredNonExtremal, { now: new Date('2026-06-11T00:00:00Z') })).toThrow(
      /window|filter|check/i,
    );
  });

  test('toSql throws for a filtered window', () => {
    expect(() => toSql(filteredExtremal, { now: new Date('2026-06-11T00:00:00Z') })).toThrow(
      /window|filter|check/i,
    );
  });

  test('validateRule flags a non-extremal filtered window for toPrisma but allows it for check', () => {
    expect(validateRule(filteredNonExtremal, { target: 'toPrisma' }).ok).toBe(false);
    expect(validateRule(filteredNonExtremal, { target: 'check' }).ok).toBe(true);
  });
});

describe('Windowing — validator gates per target', () => {
  test('validateRule flags windowing for toPrisma', () => {
    const r = validateRule(windowedArray, { target: 'toPrisma' });
    expect(r.ok).toBe(false);
    expect(r.errors.some((e) => e.code === 'unsupported_prisma_window')).toBe(true);
  });

  test('validateRule flags windowing for toSql', () => {
    const r = validateRule(windowedArray, { target: 'toSql' });
    expect(r.ok).toBe(false);
    expect(r.errors.some((e) => e.code === 'unsupported_sql_window')).toBe(true);
  });

  test('validateRule allows windowing for check', () => {
    const r = validateRule(windowedArray, { target: 'check' });
    expect(r.ok).toBe(true);
  });
});

describe('Windowing — extremal rewrite to Prisma (take:1, aligned)', () => {
  const now = new Date('2026-06-11T00:00:00Z');
  const lastWhere = (plan: { steps: ReadonlyArray<Record<string, unknown>> }) =>
    plan.steps[plan.steps.length - 1].where;

  test('all + desc + before {ago} → empty, or a dated mission and none dated past the bound', () => {
    const rule = {
      field: 'fanMissions',
      orderBy: [{ field: 'completedAt', dir: 'desc' as const }],
      take: 1,
      arrayOperator: ArrayOperator.all,
      condition: {
        field: 'completedAt',
        dateOperator: DateOperator.before,
        value: { ago: { days: 30 } },
      },
    };
    expect(lastWhere(toPrisma(rule, { now, timeZone: 'UTC' }))).toEqual({
      OR: [
        { fanMissions: { none: {} } },
        {
          AND: [
            { fanMissions: { some: { completedAt: { not: null } } } },
            {
              fanMissions: {
                none: {
                  AND: [
                    { completedAt: { not: null } },
                    { completedAt: { gte: new Date('2026-05-12T00:00:00.000Z') } },
                  ],
                },
              },
            },
          ],
        },
      ],
    });
  });

  test('any + desc + after V → some (most recent after bound)', () => {
    const rule = {
      field: 'orders',
      orderBy: [{ field: 'amount', dir: 'desc' as const }],
      take: 1,
      arrayOperator: ArrayOperator.any,
      condition: { field: 'amount', operator: Operator.greaterThan, value: 100 },
    };
    expect(lastWhere(toPrisma(rule))).toEqual({
      orders: { some: { amount: { gt: 100 } } },
    });
  });

  test('atLeast:1 maps to some', () => {
    const rule = {
      field: 'orders',
      orderBy: [{ field: 'amount', dir: 'desc' as const }],
      take: 1,
      arrayOperator: ArrayOperator.atLeast,
      count: 1,
      condition: { field: 'amount', operator: Operator.greaterThan, value: 100 },
    };
    expect(lastWhere(toPrisma(rule))).toEqual({
      orders: { some: { amount: { gt: 100 } } },
    });
  });

  test('validateRule accepts an aligned extremal rule for toPrisma', () => {
    const rule = {
      field: 'fanMissions',
      orderBy: [{ field: 'completedAt', dir: 'desc' as const }],
      take: 1,
      arrayOperator: ArrayOperator.all,
      condition: {
        field: 'completedAt',
        dateOperator: DateOperator.before,
        value: { ago: { days: 30 } },
      },
    };
    expect(validateRule(rule, { target: 'toPrisma' }).ok).toBe(true);
  });

  test('misaligned (all + desc + after) still throws — max>V ≠ every>V', () => {
    const rule = {
      field: 'orders',
      orderBy: [{ field: 'amount', dir: 'desc' as const }],
      take: 1,
      arrayOperator: ArrayOperator.all,
      condition: { field: 'amount', operator: Operator.greaterThan, value: 100 },
    };
    expect(() => toPrisma(rule)).toThrow(/window|check/i);
  });

  test('take:2 is not extremal — still throws', () => {
    const rule = {
      field: 'orders',
      orderBy: [{ field: 'amount', dir: 'desc' as const }],
      take: 2,
      arrayOperator: ArrayOperator.all,
      condition: { field: 'amount', operator: Operator.lessThan, value: 100 },
    };
    expect(() => toPrisma(rule)).toThrow(/window|check/i);
  });

  test('toSql still throws for an aligned extremal rule (no relation subqueries)', () => {
    const rule = {
      field: 'fanMissions',
      orderBy: [{ field: 'completedAt', dir: 'desc' as const }],
      take: 1,
      arrayOperator: ArrayOperator.all,
      condition: {
        field: 'completedAt',
        dateOperator: DateOperator.before,
        value: { ago: { days: 30 } },
      },
    };
    expect(() => toSql(rule, { now })).toThrow(/window|check/i);
  });

  test('filter-only array rules preserve missing-condition errors and validateRule/toPrisma parity', () => {
    const map: LensFieldMap = {
      models: {
        User: {
          fields: {
            id: { kind: 'scalar', type: 'String', isRequired: true },
            amount: { kind: 'scalar', type: 'Int', isRequired: true },
            tags: { kind: 'scalar', type: 'String', isList: true, isRequired: true },
            posts: {
              kind: 'object',
              type: 'Post',
              isList: true,
              relationName: 'PostToUser',
            },
          },
        },
        Post: {
          fields: {
            id: { kind: 'scalar', type: 'String', isRequired: true },
            authorId: { kind: 'scalar', type: 'String', isRequired: true },
            published: { kind: 'scalar', type: 'Boolean', isRequired: true },
            views: { kind: 'scalar', type: 'Int', isRequired: true },
            amount: { kind: 'scalar', type: 'Int', isRequired: true },
            author: {
              kind: 'object',
              type: 'User',
              relationName: 'PostToUser',
              fromFields: ['authorId'],
              toFields: ['id'],
            },
          },
        },
      },
    };

    // Omitting `condition` on a predicate/count array operator still throws even when `filter` is set.
    const missingCond = {
      field: 'posts',
      filter: { field: 'published', operator: Operator.equals, value: true },
      arrayOperator: ArrayOperator.any,
    };
    expect(() => toPrisma(missingCond, { map, model: 'User' })).toThrow(/condition/i);

    // Filtered `empty` over a scalar list fails validation just as toPrisma rejects it.
    const filteredList = {
      field: 'tags',
      filter: { field: 'value', operator: Operator.equals, value: 'a' },
      arrayOperator: ArrayOperator.empty,
    };
    expect(validateRule(filteredList, { target: 'toPrisma', map, model: 'User' }).ok).toBe(false);
    expect(() => toPrisma(filteredList, { map, model: 'User' })).toThrow();

    // `atLeast: 1` with `filter` + boolean `condition: true` compiles as presence (`some`), not a groupBy step.
    const presenceFiltered = {
      field: 'posts',
      filter: { field: 'views', operator: Operator.greaterThan, path: '$.amount' },
      arrayOperator: ArrayOperator.atLeast,
      count: 1,
      condition: true,
    };
    expect(validateRule(presenceFiltered, { target: 'toPrisma', map, model: 'User' }).ok).toBe(
      true,
    );
    expect(toPrisma(presenceFiltered, { map, model: 'User' }).steps).toHaveLength(1);
  });
});
