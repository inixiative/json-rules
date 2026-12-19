import { describe, expect, it } from 'bun:test';
import {
  ArrayOperator,
  check,
  DateOperator,
  executePrismaPlan,
  Operator,
  simplifyCondition,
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

  it('prunes unreachable groupBy steps and renumbers surviving step refs', () => {
    const unreachable = {
      field: 'posts',
      arrayOperator: ArrayOperator.atLeast,
      count: 2,
      condition: { field: 'published', operator: Operator.equals, value: true },
    };
    const reachable = {
      field: 'comments',
      arrayOperator: ArrayOperator.atLeast,
      count: 3,
      condition: { field: 'flagged', operator: Operator.equals, value: false },
    };
    const plan = toPrisma(
      {
        all: [{ any: [unreachable, true] }, reachable],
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

  it('folds OR to-one, lowers Json/Boolean `in` safely, and works cleanly with simplifyCondition', () => {
    const plan = toPrisma(
      simplifyCondition({
        all: [
          { field: 'org', operator: Operator.exists },
          {
            any: [
              { field: 'org.id', operator: Operator.equals, value: 'o1', caseInsensitive: false },
              { field: 'org.id', operator: Operator.equals, value: 'o2', caseInsensitive: false },
            ],
          },
        ],
      }),
      opts,
    );
    expect(getWhere(plan)).toEqual({ org: { id: { in: ['o1', 'o2'] } } });

    // Prisma Json filters have no `in`, so Json `in` lowers to OR of equals.
    const jsonPlan = toPrisma(
      simplifyCondition({
        any: [
          { field: 'meta', operator: Operator.equals, value: 'a', caseInsensitive: false },
          { field: 'meta', operator: Operator.equals, value: 'b', caseInsensitive: false },
        ],
      }),
      opts,
    );
    expect(getWhere(jsonPlan)).toEqual({
      OR: [{ meta: { equals: 'a' } }, { meta: { equals: 'b' } }],
    });

    // Prisma BoolFilter has no `in`/`notIn`, so Boolean `in`/`notIn` lowers to OR/AND of equals/not.
    expect(
      getWhere(toPrisma({ field: 'active', operator: Operator.in, value: [true, false] }, opts)),
    ).toEqual({
      OR: [{ active: { equals: true } }, { active: { equals: false } }],
    });
    expect(
      getWhere(toPrisma({ field: 'active', operator: Operator.notIn, value: [true, false] }, opts)),
    ).toEqual({
      AND: [{ active: { not: true } }, { active: { not: false } }],
    });
    const boolPlan = toPrisma(
      simplifyCondition({
        any: [
          { field: 'active', operator: Operator.equals, value: true },
          { field: 'active', operator: Operator.equals, value: false },
        ],
      }),
      opts,
    );
    expect(getWhere(boolPlan)).toEqual({
      OR: [{ active: { equals: true } }, { active: { equals: false } }],
    });
  });

  it('folds NOT of matchAll/matchNothing, wraps bare to-one collapsing to {}, and composes with simplifyCondition', () => {
    // NOT(matchAll) must become matchNothing ({ OR: [] }), never { NOT: {} }.
    expect(foldRelationFilters({ NOT: { posts: { none: { OR: [] } } } }, map, 'User')).toEqual({
      OR: [],
    });
    expect(foldRelationFilters({ NOT: { posts: { some: { OR: [] } } } }, map, 'User')).toEqual({});

    // Bare to-one filter whose inner collapses to {} must wrap as { is: {} }, never bare { org: {} }.
    expect(foldRelationFilters({ org: { posts: { none: { OR: [] } } } }, map, 'User')).toEqual({
      org: { is: {} },
    });

    // Explicit `simplifyCondition` catches exact AND scalar contradictions and drops redundant `exists`.
    expect(
      getWhere(
        toPrisma(
          simplifyCondition({
            all: [
              {
                field: 'status',
                operator: Operator.equals,
                value: 'open',
                caseInsensitive: false,
                coerceType: 'String',
              },
              {
                field: 'status',
                operator: Operator.equals,
                value: 'closed',
                caseInsensitive: false,
                coerceType: 'String',
              },
            ],
          }),
          opts,
        ),
      ),
    ).toEqual({ OR: [] });

    // Redundant `exists(expiresAt)` drops beside a positive date filter on `expiresAt`.
    const now = new Date('2026-12-17T00:00:00Z');
    expect(
      getWhere(
        toPrisma(
          simplifyCondition({
            all: [
              { field: 'expiresAt', operator: Operator.exists },
              { field: 'expiresAt', dateOperator: DateOperator.after, value: now },
            ],
          }),
          opts,
        ),
      ),
    ).toEqual({ expiresAt: { gt: now } });
  });

  it('tightens DateTime & numeric bounds via simplifyCondition and preserves collation safety', () => {
    const d1 = new Date('2026-01-01T00:00:00Z');
    const d2 = new Date('2026-02-01T00:00:00Z');
    const d3 = new Date('2026-03-01T00:00:00Z');

    // DateTime closed interval merge (`between`) + contradiction.
    expect(
      getWhere(
        toPrisma(
          simplifyCondition({
            all: [
              { field: 'expiresAt', dateOperator: DateOperator.onOrAfter, value: d1 },
              { field: 'expiresAt', dateOperator: DateOperator.onOrBefore, value: d3 },
            ],
          }),
          opts,
        ),
      ),
    ).toEqual({ expiresAt: { gte: d1, lte: d3 } });

    expect(
      getWhere(
        toPrisma(
          simplifyCondition({
            all: [
              { field: 'expiresAt', dateOperator: DateOperator.after, value: d3 },
              { field: 'expiresAt', dateOperator: DateOperator.before, value: d1 },
            ],
          }),
          opts,
        ),
      ),
    ).toEqual({ OR: [] });

    // exists(expiresAt) AND notAfter(expiresAt, d2) rewrites to onOrBefore and drops `{ equals: null }` + `{ not: null }`.
    expect(
      getWhere(
        toPrisma(
          simplifyCondition({
            all: [
              { field: 'expiresAt', operator: Operator.exists },
              { field: 'expiresAt', dateOperator: DateOperator.notAfter, value: d2 },
            ],
          }),
          opts,
        ),
      ),
    ).toEqual({ expiresAt: { lte: d2 } });

    // Continuous numeric bounds: >= 3 AND <= 3 → equals 3; > 5 AND < 2 → matchNothing.
    expect(
      getWhere(
        toPrisma(
          simplifyCondition({
            all: [
              { field: 'version', operator: Operator.greaterThanEquals, value: 3 },
              { field: 'version', operator: Operator.lessThanEquals, value: 3 },
            ],
          }),
          opts,
        ),
      ),
    ).toEqual({ version: { equals: 3 } });

    expect(
      getWhere(
        toPrisma(
          simplifyCondition({
            all: [
              { field: 'version', operator: Operator.greaterThan, value: 5 },
              { field: 'version', operator: Operator.lessThan, value: 2 },
            ],
          }),
          opts,
        ),
      ),
    ).toEqual({ OR: [] });

    // Collation safety: when `caseInsensitive` is omitted, string equality is not folded in simplifyCondition.
    const unspecifiedCase = toPrisma(
      simplifyCondition({
        all: [
          { field: 'status', operator: Operator.equals, value: 'Admin' },
          { field: 'status', operator: Operator.equals, value: 'admin' },
        ],
      }),
      { ...opts, datasource: { provider: 'mysql' } },
    );
    expect(getWhere(unspecifiedCase)).not.toEqual({ OR: [] });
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

  it('tightens balance sum ranges via simplifyCondition into one groupBy step and collapses impossible bounds to zero steps', () => {
    const published = { field: 'published', operator: Operator.equals, value: true };

    // Balance range: sum >= 100 AND sum <= 500 folds to `between` → 1 groupBy step!
    const balanceRange = toPrisma(
      simplifyCondition({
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
      }),
      opts,
    );
    expect(groupBySteps(balanceRange)).toHaveLength(1);
    expect(groupBySteps(balanceRange)[0].args.having).toEqual({
      amount: { _sum: { gte: 100, lte: 500 } },
    });

    // Contradictory balance bounds collapse to matchNothing with 0 groupBy steps!
    const balanceImpossible = toPrisma(
      simplifyCondition({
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
      }),
      opts,
    );
    expect(groupBySteps(balanceImpossible)).toHaveLength(0);
    expect(getWhere(balanceImpossible)).toEqual({ OR: [] });

    // Nullable `views` `sum >= 10 AND sum <= 50` excludes 0, so `between [10, 50]` compiles safely to 1 positive step.
    const nullablePositiveRange = toPrisma(
      simplifyCondition({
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
      }),
      opts,
    );
    expect(groupBySteps(nullablePositiveRange)).toHaveLength(1);
    expect(groupBySteps(nullablePositiveRange)[0].args.having).toEqual({
      views: { _sum: { gte: 10, lte: 50 } },
    });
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

  it('preserves mode:insensitive LIKE escaping cleanly when membership folds before escaping', () => {
    // AND: insensitive `equals` ∩ `in` narrows on Condition before `escapeLikePattern` runs.
    expect(
      getWhere(
        toPrisma(
          simplifyCondition({
            all: [
              { field: 'status', operator: Operator.equals, value: 'a_b', caseInsensitive: true },
              {
                field: 'status',
                operator: Operator.in,
                value: ['a_b', 'other'],
                caseInsensitive: true,
              },
            ],
          }),
          opts,
        ),
      ),
    ).toEqual({ status: { equals: 'a\\_b', mode: 'insensitive' } });

    // OR: insensitive `equals` + `equals` with LIKE metacharacters merges to unescaped `in`.
    expect(
      getWhere(
        toPrisma(
          simplifyCondition({
            any: [
              { field: 'status', operator: Operator.equals, value: 'a_b', caseInsensitive: true },
              { field: 'status', operator: Operator.equals, value: 'c%d', caseInsensitive: true },
            ],
          }),
          opts,
        ),
      ),
    ).toEqual({ status: { in: ['a_b', 'c%d'], mode: 'insensitive' } });

    // AND: insensitive `in` ∩ `in` narrowing to 1 value escapes LIKE metacharacters for `equals`.
    expect(
      getWhere(
        toPrisma(
          simplifyCondition({
            all: [
              {
                field: 'status',
                operator: Operator.in,
                value: ['a_b', 'c%d'],
                caseInsensitive: true,
                coerceType: 'String',
              },
              {
                field: 'status',
                operator: Operator.in,
                value: ['a_b', 'x'],
                caseInsensitive: true,
                coerceType: 'String',
              },
            ],
          }),
          opts,
        ),
      ),
    ).toEqual({ status: { equals: 'a\\_b', mode: 'insensitive' } });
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

  it('preserves refusal-before-fold, rejects extremal per-item path, and preserves STEP scope in nested array rules', () => {
    // Refusal-before-fold: unsupported arms inside dead branches still throw in toPrisma.
    expect(() =>
      toPrisma({ all: [{ field: 'status', operator: Operator.matches, value: 'a' }, false] }, opts),
    ).toThrow();
    expect(() =>
      toPrisma(
        {
          if: true,
          then: { field: 'status', operator: Operator.equals, value: 'a' },
          else: { field: 'status', operator: Operator.matches, value: 'a' },
        },
        opts,
      ),
    ).toThrow();

    // Extremal window rejects per-item `path` on both validateRule and toPrisma.
    const extremalPath = {
      field: 'posts',
      orderBy: [{ field: 'amount', dir: 'desc' as const }],
      take: 1,
      arrayOperator: ArrayOperator.any,
      condition: { field: 'amount', operator: Operator.greaterThan, path: '$.views' },
    };
    expect(validateRule(extremalPath, { target: 'toPrisma', map, model: 'User' }).ok).toBe(false);
    expect(() => toPrisma(extremalPath, opts)).toThrow();

    // Nested ArrayRule inside a groupBy counting step keeps its STEP scope tag and refuses column refs.
    const nestedStepPath = {
      field: 'posts',
      arrayOperator: ArrayOperator.atLeast,
      count: 2,
      condition: {
        field: 'author.comments',
        arrayOperator: ArrayOperator.any,
        condition: { field: 'authorId', operator: Operator.equals, path: '$.id' },
      },
    };
    expect(validateRule(nestedStepPath, { target: 'toPrisma', map, model: 'User' }).ok).toBe(false);
    expect(() => toPrisma(nestedStepPath, opts)).toThrow();

    // Mixed-type Json `in` with `caseInsensitive: true` applies mode per element, never throwing on numeric lists.
    expect(
      getWhere(
        toPrisma(
          { field: 'meta.tag', operator: Operator.in, value: ['a', [1, 2]], caseInsensitive: true },
          opts,
        ),
      ),
    ).toEqual({
      OR: [
        { meta: { path: ['tag'], equals: 'a', mode: 'insensitive' } },
        { meta: { path: ['tag'], equals: [1, 2] } },
      ],
    });
    expect(
      getWhere(
        toPrisma(
          { field: 'meta.tag', operator: Operator.in, value: ['a', 42], caseInsensitive: true },
          opts,
        ),
      ),
    ).toEqual({
      OR: [
        { meta: { path: ['tag'], equals: 'a', mode: 'insensitive' } },
        { meta: { path: ['tag'], equals: 42 } },
      ],
    });

    // `foldOr` flattens nested OR / absorbs AND even when the final arm count matches the input length.
    const a = { status: { equals: 'active' } };
    const b = { active: { equals: true } };
    expect(foldRelationFilters({ OR: [{ OR: [a, b] }, a] }, map, 'User')).toEqual({ OR: [a, b] });
    expect(foldRelationFilters({ OR: [{ OR: [a, b] }, { AND: [a, b] }] }, map, 'User')).toEqual({
      OR: [a, b],
    });

    // `matches` / `notMatches` preserve `noCompiledForm` pattern-filter error after comparisonFilter split.
    expect(() =>
      toPrisma({ field: 'status', operator: Operator.matches, value: '^a' }, opts),
    ).toThrow(/pattern filter/i);
    expect(() =>
      toPrisma({ field: 'status', operator: Operator.notMatches, value: '^a' }, opts),
    ).toThrow(/pattern filter/i);

    // `avg` presence keeps aggregate inner conditions step-scoped so validateRule and toPrisma agree.
    const avgStepPath = {
      field: 'posts',
      aggregate: { mode: 'avg' as const, field: 'views' },
      operator: Operator.exists,
      condition: { field: 'views', operator: Operator.greaterThan, path: '$.amount' },
    };
    expect(validateRule(avgStepPath, { target: 'toPrisma', map, model: 'User' }).ok).toBe(false);
    expect(() => toPrisma(avgStepPath, opts)).toThrow();

    // Pruning dead absent hops re-folds newly exposed sibling to-one filters into one join.
    expect(
      getWhere(
        toPrisma(
          {
            all: [
              { field: 'org.name', operator: Operator.equals, value: 'x' },
              {
                any: [
                  { field: 'org.name', operator: Operator.equals, value: 'y' },
                  { field: 'org.tier', operator: Operator.notEquals, value: 'pro' },
                ],
              },
            ],
          },
          opts,
        ),
      ),
    ).toEqual({
      org: {
        AND: [
          { name: { equals: 'x' } },
          {
            OR: [{ name: { equals: 'y' } }, { tier: { not: 'pro' } }, { tier: { equals: null } }],
          },
        ],
      },
    });
  });

  it('pushes parent-key filters into unshared groupBy steps and short-circuits forward FKs', () => {
    const fkMap: LensFieldMap = {
      models: {
        User: {
          fields: {
            id: { kind: 'scalar', type: 'String', isRequired: true },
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
            slotAt: { kind: 'scalar', type: 'DateTime', isRequired: true },
            slot: {
              kind: 'object',
              type: 'Slot',
              isRequired: true,
              fromFields: ['slotAt'],
              toFields: ['at'],
            },
            posts: { kind: 'object', type: 'Post', isList: true, relationName: 'PostToUser' },
          },
        },
        Slot: {
          fields: {
            at: { kind: 'scalar', type: 'DateTime', isRequired: true },
          },
        },
        Org: {
          fields: {
            id: { kind: 'scalar', type: 'String', isRequired: true },
            name: { kind: 'scalar', type: 'String', isRequired: false },
          },
        },
        Post: {
          fields: {
            id: { kind: 'scalar', type: 'String', isRequired: true },
            authorId: { kind: 'scalar', type: 'String', isRequired: true },
            published: { kind: 'scalar', type: 'Boolean', isRequired: true },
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
    const fkOpts = { map: fkMap, model: 'User' };

    // Forward-FK short-circuit: `org.id` & `org` existence query `orgId` directly (no relation join).
    expect(
      getWhere(toPrisma({ field: 'org.id', operator: Operator.equals, value: 'o1' }, fkOpts)),
    ).toEqual({ orgId: { equals: 'o1' } });
    expect(
      getWhere(toPrisma({ field: 'org.id', operator: Operator.in, value: ['o1', 'o2'] }, fkOpts)),
    ).toEqual({ orgId: { in: ['o1', 'o2'] } });
    expect(
      getWhere(toPrisma({ field: 'org.id', operator: Operator.notEquals, value: 'o1' }, fkOpts)),
    ).toEqual({ OR: [{ orgId: { not: 'o1' } }, { orgId: { equals: null } }] });
    expect(
      getWhere(toPrisma({ field: 'tenant.id', operator: Operator.notEquals, value: 't1' }, fkOpts)),
    ).toEqual({ tenantId: { not: 't1' } });
    expect(getWhere(toPrisma({ field: 'org', operator: Operator.exists }, fkOpts))).toEqual({
      orgId: { not: null },
    });
    expect(getWhere(toPrisma({ field: 'org', operator: Operator.isEmpty }, fkOpts))).toEqual({
      orgId: { equals: null },
    });
    expect(getWhere(toPrisma({ field: 'tenant', operator: Operator.exists }, fkOpts))).toEqual({});
    expect(getWhere(toPrisma({ field: 'tenant', operator: Operator.notExists }, fkOpts))).toEqual({
      OR: [],
    });

    // Forward-FK parity across columnCompare (LHS & RHS), validateRule, and DateRule.
    const fkLhsCol = { field: 'org.id', operator: Operator.equals, path: 'tenantId' };
    const fkRhsCol = { field: 'tenantId', operator: Operator.equals, path: 'org.id' };
    expect(validateRule(fkLhsCol, { target: 'toPrisma', ...fkOpts }).ok).toBe(true);
    expect(validateRule(fkRhsCol, { target: 'toPrisma', ...fkOpts }).ok).toBe(true);
    expect(getWhere(toPrisma(fkLhsCol, fkOpts))).toEqual({
      orgId: { equals: { __field: { model: 'User', field: 'tenantId' } } },
    });
    expect(getWhere(toPrisma(fkRhsCol, fkOpts))).toEqual({
      tenantId: { equals: { __field: { model: 'User', field: 'orgId' } } },
    });
    const cutoff = new Date('2026-01-01T00:00:00.000Z');
    expect(
      getWhere(
        toPrisma({ field: 'slot.at', dateOperator: DateOperator.after, value: cutoff }, fkOpts),
      ),
    ).toEqual({ slotAt: { gt: cutoff } });

    // Parent-key pushdown into positive `groupBy` step.
    const posPlan = toPrisma(
      {
        all: [
          { field: 'id', operator: Operator.equals, value: 'u1' },
          {
            field: 'posts',
            arrayOperator: ArrayOperator.atLeast,
            count: 3,
            condition: { field: 'published', operator: Operator.equals, value: true },
          },
        ],
      },
      fkOpts,
    );
    expect(posPlan.steps).toHaveLength(2);
    expect((posPlan.steps[0] as GroupByStep).args.where).toEqual({
      AND: [{ authorId: { equals: 'u1' } }, { published: { equals: true } }],
    });

    // Parent-key pushdown into complement (`atMost`) `groupBy` step as well.
    const compPlan = toPrisma(
      {
        all: [
          { field: 'id', operator: Operator.in, value: ['u1', 'u2'] },
          {
            field: 'posts',
            arrayOperator: ArrayOperator.atMost,
            count: 2,
            condition: { field: 'published', operator: Operator.equals, value: true },
          },
        ],
      },
      fkOpts,
    );
    expect((compPlan.steps[0] as GroupByStep).args.where).toEqual({
      AND: [{ authorId: { in: ['u1', 'u2'] } }, { published: { equals: true } }],
    });

    // Shared deduplicated step across two OR branches is NOT narrowed by only one branch's `id`.
    const countPosts = {
      field: 'posts',
      arrayOperator: ArrayOperator.atLeast,
      count: 3,
      condition: { field: 'published', operator: Operator.equals, value: true },
    };
    const sharedPlan = toPrisma(
      {
        any: [
          { all: [{ field: 'id', operator: Operator.equals, value: 'u1' }, countPosts] },
          { all: [{ field: 'id', operator: Operator.equals, value: 'u2' }, countPosts] },
        ],
      },
      fkOpts,
    );
    expect(sharedPlan.steps).toHaveLength(2);
    expect((sharedPlan.steps[0] as GroupByStep).args.where).toEqual({
      published: { equals: true },
    });
  });
});
