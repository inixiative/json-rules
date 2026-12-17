import { describe, expect, it } from 'bun:test';
import { ArrayOperator, executePrismaPlan, Operator, toPrisma } from '../index';
import type { LensFieldMap } from '../src/fieldMap/types';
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
});
