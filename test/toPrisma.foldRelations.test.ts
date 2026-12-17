import { beforeAll, describe, expect, it } from 'bun:test';
import {
  ArrayOperator,
  type Condition,
  check,
  createLens,
  DateOperator,
  executePrismaPlan,
  type LensNarrowing,
  Operator,
  toPrisma,
} from '../index';
import { foldRelationFilters } from '../src/toPrisma/foldRelations';
import { getWhere } from './fixtures/helpers';
import { agree, openRails, map as railsMap } from './rails/harness';

// Prisma emits one LEFT JOIN per relation-filter object. Sibling filters on the same to-one
// relation under one AND or OR read the same (at most one) related row, so they fold into one
// object. Sibling to-many `some` under OR and `none` under AND fold into one subquery, while
// `every`, `isNot`, and `NOT` boundaries stay intact. An OR arm asking for a relation to be
// absent, beside a sibling that requires it present, can never hold and drops out.

const map = {
  models: {
    Enrichment: {
      fields: {
        id: { kind: 'scalar', type: 'String', isRequired: true },
        value: { kind: 'scalar', type: 'String', isRequired: false },
        integrationMap: { kind: 'object', type: 'IntegrationMap', isRequired: false },
        tags: { kind: 'object', type: 'Tag', isList: true },
      },
    },
    IntegrationMap: {
      fields: {
        brandId: { kind: 'scalar', type: 'String', isRequired: true },
        deletedAt: { kind: 'scalar', type: 'DateTime', isRequired: false },
        customFieldDefinition: {
          kind: 'object',
          type: 'CustomFieldDefinition',
          isRequired: false,
        },
      },
    },
    CustomFieldDefinition: {
      fields: {
        label: { kind: 'scalar', type: 'String', isRequired: false },
        deletedAt: { kind: 'scalar', type: 'DateTime', isRequired: false },
      },
    },
    Tag: { fields: { name: { kind: 'scalar', type: 'String', isRequired: false } } },
  },
} as never;

const fold = (where: Record<string, unknown>) => foldRelationFilters(where, map, 'Enrichment');

const BRAND = { brandId: { equals: 'b1' } };
const LIVE = { deletedAt: { equals: null } };
const LABEL = { customFieldDefinition: { label: { equals: 'Industry' } } };

describe('foldRelationFilters — siblings on one to-one relation share one filter', () => {
  it('folds two siblings', () => {
    expect(fold({ AND: [{ integrationMap: BRAND }, { integrationMap: LIVE }] })).toEqual({
      integrationMap: { AND: [BRAND, LIVE] },
    });
  });

  it('folds three siblings, keeping the other conjuncts in place', () => {
    const value = { value: { equals: 'Tech' } };
    expect(
      fold({
        AND: [
          { integrationMap: BRAND },
          value,
          { integrationMap: LIVE },
          { integrationMap: LABEL },
        ],
      }),
    ).toEqual({ AND: [{ integrationMap: { AND: [BRAND, LIVE, LABEL] } }, value] });
  });

  it('folds across nested ANDs and multi-key objects', () => {
    expect(
      fold({ AND: [{ AND: [{ integrationMap: BRAND }] }, { integrationMap: LIVE, id: 'x' }] }),
    ).toEqual({ AND: [{ integrationMap: { AND: [BRAND, LIVE] } }, { id: 'x' }] });
  });

  it('treats `is` as the bare form', () => {
    expect(fold({ AND: [{ integrationMap: { is: BRAND } }, { integrationMap: LIVE }] })).toEqual({
      integrationMap: { is: { AND: [BRAND, LIVE] } },
    });
    expect(fold({ AND: [{ integrationMap: { is: {} } }, { integrationMap: LIVE }] })).toEqual({
      integrationMap: { is: LIVE },
    });
  });

  it('recurses into the folded relation', () => {
    const cfdLive = { customFieldDefinition: LIVE };
    expect(fold({ AND: [{ integrationMap: cfdLive }, { integrationMap: LABEL }] })).toEqual({
      integrationMap: {
        customFieldDefinition: { AND: [LIVE, { label: { equals: 'Industry' } }] },
      },
    });
  });

  it('recurses into OR arms, NOT and to-many filters without folding across them', () => {
    const pair = { AND: [{ integrationMap: BRAND }, { integrationMap: LIVE }] };
    const folded = { integrationMap: { AND: [BRAND, LIVE] } };
    expect(fold({ OR: [pair, { id: 'x' }] })).toEqual({ OR: [folded, { id: 'x' }] });
    expect(fold({ NOT: pair })).toEqual({ NOT: folded });
    const tagPair = { AND: [{ name: { equals: 'a' } }, { name: { not: 'b' } }] };
    expect(fold({ tags: { some: tagPair } })).toEqual({ tags: { some: tagPair } });
  });

  it('leaves to-many siblings apart: two `some` can be met by different rows', () => {
    const where = {
      AND: [
        { tags: { some: { name: { equals: 'a' } } } },
        { tags: { some: { name: { equals: 'b' } } } },
      ],
    };
    expect(fold(where)).toBe(where);
  });

  it('folds to-one siblings under OR into one filter', () => {
    const where = { OR: [{ integrationMap: BRAND }, { integrationMap: LIVE }] };
    expect(fold(where)).toEqual({ integrationMap: { OR: [BRAND, LIVE] } });
  });

  it('folds to-many `some` siblings under OR and `none` siblings under AND', () => {
    expect(
      fold({
        OR: [
          { tags: { some: { name: { equals: 'a' } } } },
          { tags: { some: { name: { equals: 'b' } } } },
        ],
      }),
    ).toEqual({ tags: { some: { name: { in: ['a', 'b'] } } } });
    expect(
      fold({
        AND: [
          { tags: { none: { name: { equals: 'a' } } } },
          { tags: { none: { name: { equals: 'b' } } } },
        ],
      }),
    ).toEqual({ tags: { none: { name: { in: ['a', 'b'] } } } });
  });

  it('leaves `isNot` and a bare `{}` sibling alone, and collapses an `is: null` contradiction to match-nothing', () => {
    for (const other of [{ isNot: LIVE }, {}]) {
      const where = { AND: [{ integrationMap: BRAND }, { integrationMap: other }] };
      expect(fold(where)).toBe(where);
    }
    const contradiction = { AND: [{ integrationMap: BRAND }, { integrationMap: { is: null } }] };
    expect(fold(contradiction)).toEqual({ OR: [] });
  });

  it('without a map nothing folds: the relation kind is unknown', () => {
    const where = { AND: [{ integrationMap: BRAND }, { integrationMap: LIVE }] };
    expect(foldRelationFilters(where, undefined, undefined)).toBe(where);
  });

  it('collapses an absorbing match-nothing inside a relation filter to match-nothing', () => {
    expect(fold({ AND: [{ integrationMap: { OR: [] } }, { integrationMap: LIVE }] })).toEqual({
      OR: [],
    });
  });
});

describe('foldRelationFilters — an absent-relation arm beside a present one is dead', () => {
  it('drops `is: null` when a sibling requires the relation', () => {
    expect(
      fold({
        AND: [
          { integrationMap: BRAND },
          { OR: [{ integrationMap: LIVE }, { integrationMap: { is: null } }] },
        ],
      }),
    ).toEqual({ integrationMap: { AND: [BRAND, LIVE] } });
  });

  it('drops a nested hop absence when a sibling requires that hop', () => {
    expect(
      fold({
        AND: [
          { integrationMap: LABEL },
          {
            OR: [
              { integrationMap: { customFieldDefinition: LIVE } },
              { integrationMap: { is: null } },
              { integrationMap: { customFieldDefinition: { is: null } } },
            ],
          },
        ],
      }),
    ).toEqual({
      integrationMap: {
        customFieldDefinition: { AND: [{ label: { equals: 'Industry' } }, LIVE] },
      },
    });
  });

  it('keeps the arm where no sibling requires the relation', () => {
    const where = {
      AND: [
        { value: { equals: 'x' } },
        { OR: [{ integrationMap: LIVE }, { integrationMap: { is: null } }] },
      ],
    };
    expect(fold(where)).toBe(where);
  });

  it('collapses to match-nothing when every arm of an OR contradicts a required sibling', () => {
    const where = { AND: [{ integrationMap: BRAND }, { OR: [{ integrationMap: { is: null } }] }] };
    expect(fold(where)).toEqual({ OR: [] });
  });
});

describe('toPrisma under a lens — an enrichment clause reads integrationMap once', () => {
  const base = createLens({ maps: { prisma: map }, mapName: 'prisma', model: 'Enrichment' });
  const lens: LensNarrowing = {
    parent: base,
    root: { relations: { integrationMap: { relations: { customFieldDefinition: {} } } } },
    mapDefaults: {
      prisma: {
        models: {
          IntegrationMap: {
            where: {
              all: [
                { field: 'brandId', operator: Operator.equals, value: 'b1' },
                { field: 'deletedAt', operator: Operator.notExists },
              ],
            },
          },
          CustomFieldDefinition: { where: { field: 'deletedAt', operator: Operator.notExists } },
        },
      },
    },
  };

  it('compiles to one integrationMap filter and one customFieldDefinition filter', () => {
    const rule: Condition = {
      all: [
        {
          field: 'integrationMap.customFieldDefinition.label',
          operator: Operator.equals,
          value: 'Industry',
        },
        { field: 'value', operator: Operator.equals, value: 'Tech' },
      ],
    };
    expect(getWhere(toPrisma(rule, { lens }))).toEqual({
      AND: [
        {
          integrationMap: {
            AND: [
              BRAND,
              LIVE,
              { customFieldDefinition: { AND: [LIVE, { label: { equals: 'Industry' } }] } },
            ],
          },
        },
        { value: { equals: 'Tech' } },
      ],
    });
  });
});

// The fold changes the shape, never the rows: each where and its fold, run by Prisma on Postgres.
describe('foldRelationFilters — the same rows on a real database', () => {
  let rails: Awaited<ReturnType<typeof openRails>>;
  beforeAll(async () => {
    rails = await openRails();
  });

  const ids = async (where: Record<string, unknown>) =>
    (
      await rails.prisma.user.findMany({
        where: where as never,
        select: { id: true },
        orderBy: { id: 'asc' },
      })
    ).map((row) => row.id);

  const wheres: Record<string, unknown>[] = [
    { AND: [{ org: { plan: { equals: 'pro' } } }, { org: { name: { equals: 'Acme' } } }] },
    { AND: [{ org: { seats: { lt: 10 } } }, { org: { plan: { equals: null } } }] },
    { AND: [{ org: { is: {} } }, { org: { NOT: { plan: { equals: 'pro' } } } }] },
    {
      AND: [
        { org: { parent: { name: { equals: 'Acme' } } } },
        { org: { parent: { plan: { equals: 'pro' } } } },
        { org: { plan: { equals: null } } },
      ],
    },
    {
      AND: [
        { org: { seats: { gte: 0 } } },
        { OR: [{ org: { name: { equals: null } } }, { org: { is: null } }] },
      ],
    },
    {
      AND: [
        { org: { NOT: { plan: { equals: 'pro' } } } },
        { OR: [{ org: { name: { equals: null } } }, { org: { is: null } }] },
      ],
    },
    {
      AND: [
        { org: { parent: { name: { not: 'x' } } } },
        {
          OR: [
            { org: { parent: { plan: { equals: 'free' } } } },
            { org: { is: null } },
            { org: { parent: { is: null } } },
          ],
        },
      ],
    },
    // To-one folding under OR
    { OR: [{ org: { plan: { equals: 'pro' } } }, { org: { name: { equals: 'Acme' } } }] },
    {
      OR: [
        { org: { name: { not: 'Acme' } } },
        { org: { name: { equals: null } } },
        { org: { is: null } },
      ],
    },
    // To-many `some` under OR and `none` under AND
    {
      OR: [
        { posts: { some: { title: { equals: 'a' } } } },
        { posts: { some: { views: { gt: 10 } } } },
      ],
    },
    {
      AND: [
        { posts: { none: { title: { equals: 'a' } } } },
        { posts: { none: { views: { gt: 10 } } } },
      ],
    },
    // Common-factor extraction + scalar `equals`→`in` merge under OR
    {
      OR: [
        { AND: [{ org: { plan: { equals: 'pro' } } }, { name: { equals: 'Alice' } }] },
        { AND: [{ org: { plan: { equals: 'pro' } } }, { name: { equals: 'Bob' } }] },
      ],
    },
  ];

  it('folds each where, and each fold returns the same users', async () => {
    for (const where of wheres) {
      const folded = foldRelationFilters(where, railsMap, 'User');
      expect(folded).not.toEqual(where);
      expect(await ids(folded)).toEqual(await ids(where));
    }
  });

  it('a lens with a to-one clamp: the rails still agree', async () => {
    const base = createLens({ maps: { prisma: railsMap }, mapName: 'prisma', model: 'User' });
    const lens: LensNarrowing = {
      parent: base,
      root: { relations: { org: { relations: { parent: {} } } } },
      mapDefaults: {
        prisma: { models: { Org: { where: { field: 'seats', operator: Operator.exists } } } },
      },
    };
    const rules: Condition[] = [
      { field: 'org.name', operator: Operator.equals, value: 'acme' },
      { field: 'org.parent.plan', operator: Operator.equals, value: 'pro' },
      { field: 'org.name', operator: Operator.notEquals, value: 'Acme' },
      { field: 'org.parent.name', operator: Operator.notEquals, value: 'x' },
    ];
    for (const rule of rules) {
      const result = await rails.run(rule, { lens });
      expect(result).toEqual(agree(result.check as number[]));
    }
  });

  it('date, discrete Int, balance groupBy merges, and filtered extremal windows agree on a real DB', async () => {
    const d1 = new Date('2024-01-01T00:00:00Z');
    const d2 = new Date('2025-01-01T00:00:00Z');
    const d3 = new Date('2026-01-01T00:00:00Z');

    const scalarRules: Condition[] = [
      // Discrete Int bounds (`age > 24 AND age < 26` → `equals: 25`)
      {
        all: [
          { field: 'age', operator: Operator.greaterThan, value: 24 },
          { field: 'age', operator: Operator.lessThan, value: 26 },
        ],
      },
      // DateTime range narrowed against NOT BETWEEN + dead null arm pruned
      {
        all: [
          { field: 'createdAt', operator: Operator.exists },
          { field: 'createdAt', dateOperator: DateOperator.notAfter, value: d3 },
          { field: 'createdAt', dateOperator: DateOperator.notBetween, value: [d1, d2] },
        ],
      },
    ];
    for (const rule of scalarRules) {
      const result = await rails.run(rule);
      expect(result).toEqual(agree(result.check as number[]));
    }

    const relationRules: Condition[] = [
      // Merged count range (atLeast 1 AND atMost 2 → 1 groupBy step!)
      {
        all: [
          { field: 'posts', arrayOperator: ArrayOperator.atLeast, count: 1, condition: true },
          { field: 'posts', arrayOperator: ArrayOperator.atMost, count: 2, condition: true },
        ],
      },
      // Merged sum + count on same relation (both positive → 1 groupBy step!)
      {
        all: [
          {
            field: 'posts',
            aggregate: { mode: 'sum', field: 'views' },
            operator: Operator.greaterThanEquals,
            value: 5,
          },
          { field: 'posts', arrayOperator: ArrayOperator.atLeast, count: 1, condition: true },
        ],
      },
      // Nullable views: sum >= 5 AND sum <= 50 (safe complement — must agree on all-NULL rows!)
      {
        all: [
          {
            field: 'posts',
            aggregate: { mode: 'sum', field: 'views' },
            operator: Operator.greaterThanEquals,
            value: 5,
          },
          {
            field: 'posts',
            aggregate: { mode: 'sum', field: 'views' },
            operator: Operator.lessThanEquals,
            value: 50,
          },
        ],
      },
      // Contradictory sum bounds (0 groupBy steps → empty set)
      {
        all: [
          {
            field: 'posts',
            aggregate: { mode: 'sum', field: 'views' },
            operator: Operator.greaterThanEquals,
            value: 100,
          },
          {
            field: 'posts',
            aggregate: { mode: 'sum', field: 'views' },
            operator: Operator.lessThanEquals,
            value: 10,
          },
        ],
      },
    ];

    for (const rule of relationRules) {
      const result = await rails.run(rule);
      expect(result.prisma).toEqual(result.check);
    }

    // Filtered aligned extremal windows (`any`, `none`, `all`) — Prisma vs check() parity on real DB.
    const extremalRules: Condition[] = [
      {
        field: 'posts',
        filter: { field: 'title', operator: Operator.exists },
        orderBy: [{ field: 'views', dir: 'desc' }],
        take: 1,
        arrayOperator: ArrayOperator.any,
        condition: { field: 'views', operator: Operator.greaterThan, value: 10 },
      },
      {
        field: 'posts',
        filter: { field: 'title', operator: Operator.exists },
        orderBy: [{ field: 'views', dir: 'desc' }],
        take: 1,
        arrayOperator: ArrayOperator.none,
        condition: { field: 'views', operator: Operator.greaterThan, value: 10 },
      },
      {
        field: 'posts',
        filter: { field: 'title', operator: Operator.exists },
        orderBy: [{ field: 'views', dir: 'desc' }],
        take: 1,
        arrayOperator: ArrayOperator.all,
        condition: { field: 'views', operator: Operator.lessThan, value: 20 },
      },
    ];
    for (const rule of extremalRules) {
      const plan = toPrisma(rule, { map: railsMap, model: 'User' });
      const where = await executePrismaPlan(plan, rails.prisma as never);
      const prismaIds = (
        await rails.prisma.user.findMany({ where: where as never, orderBy: { id: 'asc' } })
      ).map((u) => u.id);
      const checkIds = rails.rows
        .filter((r) => check(rule, r) === true)
        .map((r) => r.id as number)
        .sort((a, b) => a - b);
      expect(prismaIds).toEqual(checkIds);
    }
  });
});
