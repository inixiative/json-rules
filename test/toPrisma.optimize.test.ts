import { describe, expect, it } from 'bun:test';
import {
  ArrayOperator,
  check,
  DateOperator,
  executePrismaPlan,
  Operator,
  toPrisma,
  validateRule,
} from '../index';
import type { LensFieldMap } from '../src/fieldMap/types';
import { negate } from '../src/negate';
import { foldRelationFilters } from '../src/toPrisma/foldRelations';
import type { GroupByStep } from '../src/toPrisma/types';
import { getWhere } from './fixtures/helpers';

const map: LensFieldMap = {
  models: {
    User: {
      fields: {
        id: { kind: 'scalar', type: 'String', isRequired: true },
        status: { kind: 'scalar', type: 'String', isRequired: true },
        active: { kind: 'scalar', type: 'Boolean', isRequired: true },
        version: { kind: 'scalar', type: 'Int', isRequired: true },
        createdAt: { kind: 'scalar', type: 'DateTime', isRequired: true },
        expiresAt: { kind: 'scalar', type: 'DateTime', isRequired: false },
        meta: { kind: 'scalar', type: 'Json', isRequired: false },
        org: { kind: 'object', type: 'Org', isRequired: false },
        posts: { kind: 'object', type: 'Post', isList: true, relationName: 'PostToUser' },
        comments: { kind: 'object', type: 'Comment', isList: true, relationName: 'CommentToUser' },
      },
    },
    Org: {
      fields: {
        id: { kind: 'scalar', type: 'String', isRequired: true },
        name: { kind: 'scalar', type: 'String', isRequired: false },
        tier: { kind: 'scalar', type: 'String', isRequired: false },
        posts: { kind: 'object', type: 'Post', isList: true },
      },
    },
    Post: {
      fields: {
        id: { kind: 'scalar', type: 'String', isRequired: true },
        authorId: { kind: 'scalar', type: 'String', isRequired: true },
        views: { kind: 'scalar', type: 'Int', isRequired: false },
        amount: { kind: 'scalar', type: 'Int', isRequired: true },
        published: { kind: 'scalar', type: 'Boolean', isRequired: true },
        author: {
          kind: 'object',
          type: 'User',
          relationName: 'PostToUser',
          fromFields: ['authorId'],
          toFields: ['id'],
        },
      },
    },
    Comment: {
      fields: {
        id: { kind: 'scalar', type: 'String', isRequired: true },
        authorId: { kind: 'scalar', type: 'String', isRequired: true },
        flagged: { kind: 'scalar', type: 'Boolean', isRequired: true },
        author: {
          kind: 'object',
          type: 'User',
          relationName: 'CommentToUser',
          fromFields: ['authorId'],
          toFields: ['id'],
        },
      },
    },
  },
} as never;

const opts = { map, model: 'User' };
const groupBySteps = (plan: ReturnType<typeof toPrisma>) =>
  plan.steps.filter((s): s is GroupByStep => s.operation === 'groupBy');

describe('toPrisma plan optimizations', () => {
  it('deduplicates identical groupBy steps across if/then/else', () => {
    const twoPosts = {
      field: 'posts',
      arrayOperator: ArrayOperator.atLeast,
      count: 2,
      condition: { field: 'published', operator: Operator.equals, value: true },
    };
    const plan = toPrisma(
      {
        if: twoPosts,
        then: { field: 'status', operator: Operator.equals, value: 'pro' },
        else: { field: 'status', operator: Operator.equals, value: 'free' },
      },
      opts,
    );
    expect(groupBySteps(plan)).toHaveLength(1);
    expect(getWhere(plan)).toEqual({
      AND: [
        { OR: [{ NOT: { id: { in: { __step: 0 } } } }, { status: { equals: 'pro' } }] },
        { OR: [{ id: { in: { __step: 0 } } }, { status: { equals: 'free' } }] },
      ],
    });
  });

  it('prunes unreferenced groupBy steps and renumbers surviving step refs', () => {
    const dead = {
      field: 'posts',
      arrayOperator: ArrayOperator.atLeast,
      count: 2,
      condition: { field: 'published', operator: Operator.equals, value: true },
    };
    const live = {
      field: 'comments',
      arrayOperator: ArrayOperator.atLeast,
      count: 3,
      condition: { field: 'flagged', operator: Operator.equals, value: false },
    };
    const plan = toPrisma(
      {
        all: [{ any: [dead, true] }, live],
      },
      opts,
    );
    const steps = groupBySteps(plan);
    expect(steps).toHaveLength(1);
    expect(steps[0].model).toBe('Comment');
    expect(getWhere(plan)).toEqual({ id: { in: { __step: 0 } } });
  });

  it('executes independent groupBy steps concurrently in executePrismaPlan', async () => {
    const plan = toPrisma(
      {
        all: [
          {
            field: 'posts',
            arrayOperator: ArrayOperator.atLeast,
            count: 2,
            condition: { field: 'published', operator: Operator.equals, value: true },
          },
          {
            field: 'comments',
            arrayOperator: ArrayOperator.atLeast,
            count: 3,
            condition: { field: 'flagged', operator: Operator.equals, value: false },
          },
        ],
      },
      opts,
    );
    expect(groupBySteps(plan)).toHaveLength(2);

    let inFlight = 0;
    let peakInFlight = 0;
    const makeDelegate = (ids: string[]) => ({
      groupBy: async () => {
        inFlight += 1;
        peakInFlight = Math.max(peakInFlight, inFlight);
        await new Promise((r) => setTimeout(r, 15));
        inFlight -= 1;
        return ids.map((authorId) => ({ authorId }));
      },
    });

    const where = await executePrismaPlan(plan, {
      post: makeDelegate(['u1', 'u2']),
      comment: makeDelegate(['u2', 'u3']),
    });
    expect(peakInFlight).toBe(2);
    expect(where).toEqual({
      AND: [{ id: { in: ['u1', 'u2'] } }, { id: { in: ['u2', 'u3'] } }],
    });
  });

  it('compiles avg exists / notExists as some / none with zero groupBy steps', () => {
    const existsPlan = toPrisma(
      {
        field: 'posts',
        aggregate: { mode: 'avg', field: 'views' },
        condition: { field: 'published', operator: Operator.equals, value: true },
        operator: Operator.exists,
      },
      opts,
    );
    expect(groupBySteps(existsPlan)).toHaveLength(0);
    expect(getWhere(existsPlan)).toEqual({
      posts: { some: { AND: [{ published: { equals: true } }, { views: { not: null } }] } },
    });

    const notExistsPlan = toPrisma(
      {
        field: 'posts',
        aggregate: { mode: 'avg', field: 'views' },
        operator: Operator.notExists,
      },
      opts,
    );
    expect(groupBySteps(notExistsPlan)).toHaveLength(0);
    expect(getWhere(notExistsPlan)).toEqual({
      posts: { none: { views: { not: null } } },
    });
  });

  it('folds OR to-one, merges scalar equals→in, factors common conjuncts, and does not merge Json', () => {
    const plan = toPrisma(
      {
        all: [
          { field: 'org', operator: Operator.exists },
          {
            any: [
              { field: 'org.id', operator: Operator.equals, value: 'o1' },
              { field: 'org.id', operator: Operator.equals, value: 'o2' },
            ],
          },
        ],
      },
      opts,
    );
    expect(getWhere(plan)).toEqual({ org: { is: { id: { in: ['o1', 'o2'] } } } });

    // Prisma Json filters have no `in`, so Json OR branches must stay separate equals.
    const jsonPlan = toPrisma(
      {
        any: [
          { field: 'meta', operator: Operator.equals, value: 'a' },
          { field: 'meta', operator: Operator.equals, value: 'b' },
        ],
      },
      opts,
    );
    expect(getWhere(jsonPlan)).toEqual({
      OR: [{ meta: { equals: 'a' } }, { meta: { equals: 'b' } }],
    });

    // Prisma BoolFilter has no `in`, so Boolean OR branches must stay separate equals.
    const boolPlan = toPrisma(
      {
        any: [
          { field: 'active', operator: Operator.equals, value: true },
          { field: 'active', operator: Operator.equals, value: false },
        ],
      },
      opts,
    );
    expect(getWhere(boolPlan)).toEqual({
      OR: [{ active: { equals: true } }, { active: { equals: false } }],
    });
  });

  it('folds NOT of matchAll/matchNothing, wraps bare to-one collapsing to {}, and intersects exact AND scalars', () => {
    // NOT(matchAll) must become matchNothing ({ OR: [] }), never { NOT: {} }.
    expect(foldRelationFilters({ NOT: { posts: { none: { OR: [] } } } }, map, 'User')).toEqual({
      OR: [],
    });
    expect(foldRelationFilters({ NOT: { posts: { some: { OR: [] } } } }, map, 'User')).toEqual({});

    // Bare to-one filter whose inner collapses to {} must wrap as { is: {} }, never bare { org: {} }.
    expect(foldRelationFilters({ org: { posts: { none: { OR: [] } } } }, map, 'User')).toEqual({
      org: { is: {} },
    });

    // Schema-aware AND scalar intersection catches contradictions on String/Boolean columns,
    // while leaving DateTime string representations alone.
    expect(
      getWhere(
        toPrisma(
          {
            all: [
              { field: 'status', operator: Operator.equals, value: 'open' },
              { field: 'status', operator: Operator.equals, value: 'closed' },
            ],
          },
          opts,
        ),
      ),
    ).toEqual({ OR: [] });

    // Redundant `{ expiresAt: { not: null } }` drops beside a positive filter on `expiresAt`.
    const now = new Date('2026-12-17T00:00:00Z');
    expect(
      foldRelationFilters(
        { AND: [{ expiresAt: { not: null } }, { expiresAt: { gt: now } }] },
        map,
        'User',
      ),
    ).toEqual({ expiresAt: { gt: now } });
  });

  it('tightens DateTime & discrete Int bounds, prunes dead null arms, and narrows range complements', () => {
    const d1 = new Date('2026-01-01T00:00:00Z');
    const d2 = new Date('2026-02-01T00:00:00Z');
    const d3 = new Date('2026-03-01T00:00:00Z');

    // DateTime interval merge + contradiction.
    expect(
      getWhere(
        toPrisma(
          {
            all: [
              { field: 'expiresAt', dateOperator: DateOperator.onOrAfter, value: d1 },
              { field: 'expiresAt', dateOperator: DateOperator.before, value: d3 },
            ],
          },
          opts,
        ),
      ),
    ).toEqual({ expiresAt: { gte: d1, lt: d3 } });

    expect(
      getWhere(
        toPrisma(
          {
            all: [
              { field: 'expiresAt', dateOperator: DateOperator.after, value: d3 },
              { field: 'expiresAt', dateOperator: DateOperator.before, value: d1 },
            ],
          },
          opts,
        ),
      ),
    ).toEqual({ OR: [] });

    // exists(expiresAt) AND notAfter(expiresAt, d2) prunes `{ equals: null }` and `{ not: null }`.
    expect(
      getWhere(
        toPrisma(
          {
            all: [
              { field: 'expiresAt', operator: Operator.exists },
              { field: 'expiresAt', dateOperator: DateOperator.notAfter, value: d2 },
            ],
          },
          opts,
        ),
      ),
    ).toEqual({ expiresAt: { lte: d2 } });

    // Range complement narrowed by an overlapping lower bound: >= d2 AND NOT [d1, d3] → > d3.
    expect(
      getWhere(
        toPrisma(
          {
            all: [
              { field: 'createdAt', dateOperator: DateOperator.onOrAfter, value: d2 },
              { field: 'createdAt', dateOperator: DateOperator.notBetween, value: [d1, d3] },
            ],
          },
          opts,
        ),
      ),
    ).toEqual({ createdAt: { gt: d3 } });

    // Range complement completely enclosing a positive interval collapses to matchNothing.
    expect(
      getWhere(
        toPrisma(
          {
            all: [
              { field: 'createdAt', dateOperator: DateOperator.between, value: [d1, d2] },
              { field: 'createdAt', dateOperator: DateOperator.notBetween, value: [d1, d3] },
            ],
          },
          opts,
        ),
      ),
    ).toEqual({ OR: [] });

    // Discrete Int bounds: > 2 AND < 4 → equals 3; > 2 AND < 3 → matchNothing.
    expect(
      getWhere(
        toPrisma(
          {
            all: [
              { field: 'version', operator: Operator.greaterThan, value: 2 },
              { field: 'version', operator: Operator.lessThan, value: 4 },
            ],
          },
          opts,
        ),
      ),
    ).toEqual({ version: { equals: 3 } });

    expect(
      getWhere(
        toPrisma(
          {
            all: [
              { field: 'version', operator: Operator.greaterThan, value: 2 },
              { field: 'version', operator: Operator.lessThan, value: 3 },
            ],
          },
          opts,
        ),
      ),
    ).toEqual({ OR: [] });

    // MySQL collation safety: case-only String contradiction is NOT collapsed under mysql.
    const mysqlFold = foldRelationFilters(
      { AND: [{ status: { equals: 'Admin' } }, { status: { equals: 'admin' } }] },
      map,
      'User',
      'mysql',
    );
    expect(mysqlFold).not.toEqual({ OR: [] });
    expect(
      foldRelationFilters(
        { AND: [{ status: { equals: 'Admin' } }, { status: { equals: 'other' } }] },
        map,
        'User',
        'mysql',
      ),
    ).toEqual({ OR: [] });
  });

  it('compiles same-model DateTime column comparisons via prisma.fields in toPrisma & validateRule', async () => {
    const rule = {
      field: 'expiresAt',
      dateOperator: DateOperator.notBefore,
      path: 'createdAt',
    };
    expect(validateRule(rule, { target: 'toPrisma', map, model: 'User' }).ok).toBe(true);
    const plan = toPrisma(rule, opts);
    expect(groupBySteps(plan)).toHaveLength(0);
    const fieldRef = { __col: 'createdAt' };
    const where = await executePrismaPlan(plan, {
      user: { fields: { createdAt: fieldRef } },
    });
    expect(where).toEqual({
      OR: [{ expiresAt: { gte: fieldRef } }, { expiresAt: { equals: null } }],
    });

    // Positive DateTime column comparison needs no null arm.
    const afterRule = {
      field: 'expiresAt',
      dateOperator: DateOperator.after,
      path: 'createdAt',
    };
    expect(validateRule(afterRule, { target: 'toPrisma', map, model: 'User' }).ok).toBe(true);
    const afterWhere = await executePrismaPlan(toPrisma(afterRule, opts), {
      user: { fields: { createdAt: fieldRef } },
    });
    expect(afterWhere).toEqual({ expiresAt: { gt: fieldRef } });
  });

  it('merges compatible groupBy steps, tightens balance having bounds, and guards nullable SUM', () => {
    const published = { field: 'published', operator: Operator.equals, value: true };

    // Balance range on required `amount`: sum >= 100 AND sum <= 500 merges into 1 groupBy step!
    const balanceRange = toPrisma(
      {
        all: [
          {
            field: 'posts',
            aggregate: { mode: 'sum', field: 'amount' },
            condition: published,
            operator: Operator.greaterThanEquals,
            value: 100,
          },
          {
            field: 'posts',
            aggregate: { mode: 'sum', field: 'amount' },
            condition: published,
            operator: Operator.lessThanEquals,
            value: 500,
          },
        ],
      },
      opts,
    );
    expect(groupBySteps(balanceRange)).toHaveLength(1);
    expect(groupBySteps(balanceRange)[0].args.having).toEqual({
      amount: { _sum: { gte: 100, lte: 500 } },
    });

    // Contradictory balance bounds collapse to matchNothing with 0 groupBy steps!
    const balanceImpossible = toPrisma(
      {
        all: [
          {
            field: 'posts',
            aggregate: { mode: 'sum', field: 'amount' },
            condition: published,
            operator: Operator.greaterThanEquals,
            value: 500,
          },
          {
            field: 'posts',
            aggregate: { mode: 'sum', field: 'amount' },
            condition: published,
            operator: Operator.lessThanEquals,
            value: 100,
          },
        ],
      },
      opts,
    );
    expect(groupBySteps(balanceImpossible)).toHaveLength(0);
    expect(getWhere(balanceImpossible)).toEqual({ OR: [] });

    // Multi-aggregate merge: sum(amount) >= 100 AND atLeast 3 published posts → 1 groupBy step!
    const sumAndCount = toPrisma(
      {
        all: [
          {
            field: 'posts',
            aggregate: { mode: 'sum', field: 'amount' },
            condition: published,
            operator: Operator.greaterThanEquals,
            value: 100,
          },
          {
            field: 'posts',
            arrayOperator: ArrayOperator.atLeast,
            count: 3,
            condition: published,
          },
        ],
      },
      opts,
    );
    expect(groupBySteps(sumAndCount)).toHaveLength(1);
    expect(groupBySteps(sumAndCount)[0].args.having).toEqual({
      AND: [{ amount: { _sum: { gte: 100 } } }, { authorId: { _count: { gte: 3 } } }],
    });

    // Redundant `posts: { some: {} }` drops beside a positive groupBy step on `posts`.
    const sumAndNotEmpty = toPrisma(
      {
        all: [
          {
            field: 'posts',
            aggregate: { mode: 'sum', field: 'amount' },
            operator: Operator.greaterThanEquals,
            value: 100,
          },
          { field: 'posts', arrayOperator: ArrayOperator.notEmpty },
        ],
      },
      opts,
    );
    expect(groupBySteps(sumAndNotEmpty)).toHaveLength(1);
    expect(getWhere(sumAndNotEmpty)).toEqual({ id: { in: { __step: 0 } } });

    // Nullable `views` `sum <= 50` (NOT-IN complement) must NOT merge with a positive step
    // because SQL SUM over all-NULL rows returns NULL rather than 0.
    const nullableComplement = toPrisma(
      {
        all: [
          {
            field: 'posts',
            aggregate: { mode: 'sum', field: 'views' },
            operator: Operator.greaterThanEquals,
            value: 10,
          },
          {
            field: 'posts',
            aggregate: { mode: 'sum', field: 'views' },
            operator: Operator.lessThanEquals,
            value: 50,
          },
        ],
      },
      opts,
    );
    // `views` is nullable: positive step stays IN and complement step stays NOT-IN (2 steps).
    expect(groupBySteps(nullableComplement)).toHaveLength(2);
  });

  it('supports filtered aligned extremal windows (any, none, all) with exact check() parity', () => {
    const filteredNone = {
      field: 'posts',
      filter: { field: 'published', operator: Operator.equals, value: true },
      orderBy: [{ field: 'amount', dir: 'desc' as const }],
      take: 1,
      arrayOperator: ArrayOperator.none,
      condition: { field: 'amount', operator: Operator.greaterThan, value: 100 },
    };
    expect(validateRule(filteredNone, { target: 'toPrisma', map, model: 'User' }).ok).toBe(true);
    expect(getWhere(toPrisma(filteredNone, opts))).toEqual({
      posts: {
        none: { AND: [{ published: { equals: true } }, { amount: { gt: 100 } }] },
      },
    });

    // Verify check() semantics on empty, all-filtered-out, and matching latest rows.
    const rows = [
      { posts: [] },
      { posts: [{ published: false, amount: 500 }] },
      {
        posts: [
          { published: true, amount: 50 },
          { published: false, amount: 999 },
        ],
      },
      {
        posts: [
          { published: true, amount: 50 },
          { published: true, amount: 150 },
        ],
      },
    ];
    expect(rows.map((r) => check(filteredNone, r) === true)).toEqual([true, true, true, false]);
  });

  it('reconciles mode:insensitive LIKE escaping between equals and in, drops reversed OR ranges, and chains NOT ranges', () => {
    // AND: insensitive `equals` ('a\\_b') ∩ `in` (['a_b', 'other']) must match 'a_b' (escaped).
    expect(
      getWhere(
        toPrisma(
          {
            all: [
              { field: 'status', operator: Operator.equals, value: 'a_b', caseInsensitive: true },
              {
                field: 'status',
                operator: Operator.in,
                value: ['a_b', 'other'],
                caseInsensitive: true,
              },
            ],
          },
          opts,
        ),
      ),
    ).toEqual({ status: { equals: 'a\\_b', mode: 'insensitive' } });

    // OR: insensitive `equals` + `equals` with LIKE metacharacters must emit unescaped `in`.
    expect(
      getWhere(
        toPrisma(
          {
            any: [
              { field: 'status', operator: Operator.equals, value: 'a_b', caseInsensitive: true },
              { field: 'status', operator: Operator.equals, value: 'c%d', caseInsensitive: true },
            ],
          },
          opts,
        ),
      ),
    ).toEqual({ status: { in: ['a_b', 'c%d'], mode: 'insensitive' } });

    // AND: insensitive `in` ∩ `in` narrowing to 1 value must escape LIKE metacharacters for `equals`.
    expect(
      getWhere(
        toPrisma(
          {
            all: [
              {
                field: 'status',
                operator: Operator.in,
                value: ['a_b', 'c%d'],
                caseInsensitive: true,
              },
              {
                field: 'status',
                operator: Operator.in,
                value: ['a_b', 'x'],
                caseInsensitive: true,
              },
            ],
          },
          opts,
        ),
      ),
    ).toEqual({ status: { equals: 'a\\_b', mode: 'insensitive' } });

    // Reversed `{ gte: 10, lte: 5 }` in OR is dead and must NOT swallow sibling `{ equals: 7 }`.
    expect(
      foldRelationFilters(
        { OR: [{ version: { gte: 10, lte: 5 } }, { version: { equals: 7 } }] },
        map,
        'User',
      ),
    ).toEqual({ version: { equals: 7 } });

    // Multiple overlapping `NOT` ranges chain cleanly against an outer bound.
    expect(
      foldRelationFilters(
        {
          AND: [
            { version: { gte: 1 } },
            { NOT: { version: { gte: 0, lte: 5 } } },
            { NOT: { version: { gte: 4, lte: 8 } } },
          ],
        },
        map,
        'User',
      ),
    ).toEqual({ version: { gte: 9 } });
  });

  it('supports DateTime columnCompare inside if/then and preserves 3VL negate() parity on NULL rhs', () => {
    const cond = {
      if: { field: 'expiresAt', dateOperator: DateOperator.before, path: 'createdAt' },
      then: { field: 'status', operator: Operator.equals, value: 'expired' },
    };
    expect(validateRule(cond, { target: 'toPrisma', map, model: 'User' }).ok).toBe(true);
    expect(() => toPrisma(cond, opts)).not.toThrow();

    // Exhaustive 4-quadrant 3VL parity for negate() across all 6 ordered date column-compare ops.
    const d1 = new Date('2026-01-01T00:00:00Z');
    const d2 = new Date('2026-06-01T00:00:00Z');
    const rows = [
      { expiresAt: null, createdAt: null },
      { expiresAt: null, createdAt: d1 },
      { expiresAt: d1, createdAt: null },
      { expiresAt: d1, createdAt: d2 },
      { expiresAt: d1, createdAt: d1 },
      { expiresAt: d2, createdAt: d1 },
    ];
    for (const dateOperator of [
      DateOperator.before,
      DateOperator.after,
      DateOperator.onOrBefore,
      DateOperator.onOrAfter,
      DateOperator.notBefore,
      DateOperator.notAfter,
    ]) {
      const rule = { field: 'expiresAt', dateOperator, path: 'createdAt' };
      const neg = negate(rule);
      for (const row of rows) {
        expect(check(neg, row) === true).toBe(check(rule, row) !== true);
      }
    }

    // validateRule rejects same-model path inside `filter` of an AggregateRule / counting ArrayRule.
    const badAggFilter = {
      field: 'posts',
      filter: { field: 'views', operator: Operator.greaterThan, path: '$.amount' },
      aggregate: { mode: 'sum' as const, field: 'amount' },
      operator: Operator.greaterThanEquals,
      value: 100,
    };
    expect(validateRule(badAggFilter, { target: 'toPrisma', map, model: 'User' }).ok).toBe(false);
    expect(() => toPrisma(badAggFilter, opts)).toThrow();
  });
});
