import { describe, expect, test } from 'bun:test';
import type { LensFieldMap } from '../src/fieldMap/types';
import { assertValidNarrowing, validateNarrowing } from '../src/lens/narrowing';
import type { Lens, LensNarrowing, ModelNarrowing } from '../src/lens/types';
import { Operator } from '../src/operator';

// Strict narrowing validation rules (v2.1):
// Each narrowing layer can only mention fields/enum-values that remain visible
// from the layers above it. Catches developer errors loudly at construction
// instead of silently producing empty effective sets.

const map: LensFieldMap = {
  models: {
    User: {
      fields: {
        id: { kind: 'scalar', type: 'String' },
        email: { kind: 'scalar', type: 'String' },
        name: { kind: 'scalar', type: 'String' },
        password: { kind: 'scalar', type: 'String' },
        role: { kind: 'enum', type: 'UserRole' },
        posts: { kind: 'object', type: 'Post', isList: true },
      },
    },
    Post: {
      fields: {
        id: { kind: 'scalar', type: 'String' },
        title: { kind: 'scalar', type: 'String' },
      },
    },
  },
  enums: { UserRole: ['admin', 'member', 'owner', 'guest'] },
};
const lens: Lens = { maps: { prisma: map }, mapName: 'prisma', model: 'User' };

// The same map with the way back from a post to its author.
const withAuthor: Lens = {
  ...lens,
  maps: {
    prisma: {
      ...map,
      models: {
        ...map.models,
        Post: {
          fields: { ...map.models.Post.fields, author: { kind: 'object', type: 'User' } },
        },
      },
    },
  },
};

const withParent = (
  parent: Lens | LensNarrowing,
  rest: Omit<LensNarrowing, 'parent'>,
): LensNarrowing => ({ parent, ...rest });

describe('validateNarrowing — pick/omit inheritance strictness', () => {
  test('omits a field already excluded by defaults → error', () => {
    const n: LensNarrowing = {
      parent: lens,
      root: { omits: ['password'] },
      mapDefaults: { prisma: { models: { User: { omits: ['password'] } } } },
    };
    expect(() => assertValidNarrowing(n)).toThrow(/password.*already.*excluded|not.*visible/i);
  });

  test('omits a field that was never visible (defaults.picks excluded it) → error', () => {
    const n: LensNarrowing = {
      parent: lens,
      root: { omits: ['password'] },
      mapDefaults: { prisma: { models: { User: { picks: ['id', 'email'] } } } },
    };
    expect(() => assertValidNarrowing(n)).toThrow(/password.*not.*visible|not.*in.*picks/i);
  });

  test('picks a field excluded by an ancestor → error', () => {
    const parent = withParent(lens, {
      root: { picks: ['id', 'email'] },
    });
    const child: LensNarrowing = {
      parent,
      root: { picks: ['password'] },
    };
    expect(() => assertValidNarrowing(child)).toThrow(/password.*not.*visible|not.*in/i);
  });

  test('picks a field visible from defaults → OK', () => {
    expect(() =>
      assertValidNarrowing({
        parent: lens,
        root: { picks: ['id'] },
        mapDefaults: { prisma: { models: { User: { picks: ['id', 'email'] } } } },
      }),
    ).not.toThrow();
  });

  test('omits a field still visible from defaults → OK', () => {
    expect(() =>
      assertValidNarrowing({
        parent: lens,
        root: { omits: ['email'] },
        mapDefaults: { prisma: { models: { User: { picks: ['id', 'email', 'name'] } } } },
      }),
    ).not.toThrow();
  });
});

describe('validateNarrowing — enum inheritance strictness', () => {
  test('enumPicks references value already excluded by mapDefaults.enums → error', () => {
    const n: LensNarrowing = {
      parent: lens,
      root: { enumPicks: { role: ['admin', 'guest'] } },
      mapDefaults: { prisma: { enums: { UserRole: { omits: ['guest'] } } } },
    };
    expect(() => assertValidNarrowing(n)).toThrow(
      /guest.*(not.*allowed|not.*visible|already.*excluded)/i,
    );
  });

  test('enumOmits references value already excluded by mapDefaults.enums → error', () => {
    const n: LensNarrowing = {
      parent: lens,
      root: { enumOmits: { role: ['guest'] } },
      mapDefaults: { prisma: { enums: { UserRole: { omits: ['guest'] } } } },
    };
    expect(() => assertValidNarrowing(n)).toThrow(/guest.*already.*excluded|not.*visible/i);
  });

  test('enumPicks subset of inherited set → OK', () => {
    expect(() =>
      assertValidNarrowing({
        parent: lens,
        root: { enumPicks: { role: ['admin'] } },
        mapDefaults: { prisma: { enums: { UserRole: { picks: ['admin', 'member'] } } } },
      }),
    ).not.toThrow();
  });

  test('enumPicks references an unknown enum value (not in registry) → error', () => {
    expect(() =>
      assertValidNarrowing({
        parent: lens,
        root: { enumPicks: { role: ['SUPERVISOR'] } },
      }),
    ).toThrow(/SUPERVISOR|unknown.*value/i);
  });

  test('enumPicks on a non-enum field → error', () => {
    expect(() =>
      assertValidNarrowing({
        parent: lens,
        root: { enumPicks: { email: ['x'] } },
      }),
    ).toThrow(/email.*not.*enum|not.*enum.*field/i);
  });
});

describe('validateNarrowing — where anchoring', () => {
  test('mapDefaults.models[M].where paths validated against model M', () => {
    expect(() =>
      assertValidNarrowing({
        parent: lens,
        mapDefaults: {
          prisma: {
            models: {
              User: {
                where: { field: 'email', operator: Operator.equals, value: 'x' },
              },
            },
          },
        },
      }),
    ).not.toThrow();
  });

  test('mapDefaults.models[M].where referencing a field not on model M → error', () => {
    expect(() =>
      assertValidNarrowing({
        parent: lens,
        mapDefaults: {
          prisma: {
            models: {
              User: {
                // 'title' is on Post, not User
                where: { field: 'title', operator: Operator.equals, value: 'x' },
              },
            },
          },
        },
      }),
    ).toThrow(/title|not.*on.*User/i);
  });

  test('root.relations[R].where validated against R target model', () => {
    // posts → Post. where references Post.title → OK
    expect(() =>
      assertValidNarrowing({
        parent: lens,
        root: {
          relations: {
            posts: {
              where: { field: 'title', operator: Operator.equals, value: 'x' },
            },
          },
        },
      }),
    ).not.toThrow();
  });

  test('root.where validated against the lens anchor model', () => {
    expect(() =>
      assertValidNarrowing({
        parent: lens,
        root: { where: { field: 'email', operator: Operator.equals, value: 'x' } },
      }),
    ).not.toThrow();

    expect(() =>
      assertValidNarrowing({
        parent: lens,
        // 'title' is on Post, not User (the lens anchor)
        root: { where: { field: 'title', operator: Operator.equals, value: 'x' } },
      }),
    ).toThrow(/title|not.*on.*User/i);
  });

  test("root.where on a field excluded by this layer's OWN picks → OK (validated against parent)", () => {
    // picks narrow what's exposed downstream; the where scopes incoming rows, which still carry password.
    expect(() =>
      assertValidNarrowing({
        parent: lens,
        root: {
          picks: ['id', 'email'],
          where: { field: 'password', operator: Operator.equals, value: 'x' },
        },
      }),
    ).not.toThrow();
  });

  test('root.where on a field a PARENT layer picked away → error', () => {
    const parent = withParent(lens, { root: { picks: ['id', 'email'] } });
    expect(() =>
      assertValidNarrowing({
        parent,
        root: { where: { field: 'password', operator: Operator.equals, value: 'x' } },
      }),
    ).toThrow(/password|not.*resolve|narrowed/i);
  });
});

describe('validateNarrowing — enum cross-layer strictness (2.2.0)', () => {
  test('root.enumPicks references value already excluded by same-layer mapDefaults.models[lens.model].enumOmits → error', () => {
    expect(() =>
      assertValidNarrowing({
        parent: lens,
        root: { enumPicks: { role: ['admin', 'owner'] } },
        mapDefaults: { prisma: { models: { User: { enumOmits: { role: ['owner'] } } } } },
      }),
    ).toThrow(/owner.*(already.*excluded|not.*allowed)/i);
  });

  test('root.enumPicks references value already excluded by ancestor mapDefaults.models[lens.model].enumOmits → error', () => {
    const parent: LensNarrowing = {
      parent: lens,
      mapDefaults: { prisma: { models: { User: { enumOmits: { role: ['owner'] } } } } },
    };
    expect(() =>
      assertValidNarrowing({
        parent,
        root: { enumPicks: { role: ['admin', 'owner'] } },
      }),
    ).toThrow(/owner.*(already.*excluded|not.*allowed)/i);
  });

  test('root.enumPicks references value not in ancestor root.enumPicks (same-position chain) → error', () => {
    const parent: LensNarrowing = {
      parent: lens,
      root: { enumPicks: { role: ['admin', 'member'] } },
    };
    expect(() =>
      assertValidNarrowing({
        parent,
        root: { enumPicks: { role: ['admin', 'owner'] } },
      }),
    ).toThrow(/owner.*(not.*allowed|already.*excluded)/i);
  });

  test('all three layers consistent → OK (admin allowed by enums, model defaults, and root picks)', () => {
    expect(() =>
      assertValidNarrowing({
        parent: lens,
        root: { enumPicks: { role: ['admin'] } },
        mapDefaults: {
          prisma: {
            enums: { UserRole: { omits: ['guest'] } },
            models: { User: { enumOmits: { role: ['owner'] } } },
          },
        },
      }),
    ).not.toThrow();
  });
});

describe("validateNarrowing — a model default's relation object hides fields as a path's does", () => {
  const userPosts = (posts: ModelNarrowing): LensNarrowing['mapDefaults'] => ({
    prisma: { models: { User: { relations: { posts } } } },
  });
  const posts = (node: ModelNarrowing): ModelNarrowing => ({ relations: { posts: node } });
  const issues = (narrowing: LensNarrowing) =>
    validateNarrowing(narrowing).errors.map(({ path, code }) => `${code} ${path}`);

  test("a path names a column an ancestor's default left out", () => {
    const parent = withParent(lens, { mapDefaults: userPosts({ picks: ['id'] }) });
    expect(issues(withParent(parent, { root: posts({ picks: ['id'] }) }))).toEqual([]);
    expect(issues(withParent(parent, { root: posts({ picks: ['id', 'title'] }) }))).toEqual([
      'not_visible root.relations.posts.picks',
    ]);
  });

  test("a path names a column its own layer's default omits", () => {
    const layer = {
      mapDefaults: userPosts({ omits: ['title'] }),
      root: posts({ picks: ['title'] }),
    };
    expect(issues(withParent(lens, layer))).toEqual(['not_visible root.relations.posts.picks']);
  });

  test("a default names an enum value an ancestor's left out", () => {
    const authorOf = (author: ModelNarrowing) => ({
      parent: withAuthor,
      mapDefaults: { prisma: { models: { Post: { relations: { author } } } } },
    });
    const parent: LensNarrowing = {
      ...authorOf({ enumOmits: { role: ['owner'] } }),
      root: posts({ relations: { author: {} } }),
    };
    const child = { ...authorOf({ enumPicks: { role: ['admin', 'owner'] } }), parent };
    expect(issues(child)).toEqual([
      'not_visible mapDefaults.prisma.models.Post.relations.author.enumPicks.role',
    ]);
  });
});

describe('validateNarrowing — a model default is held to every path that shows its model', () => {
  test('it regroups options one of two paths grouped', () => {
    const sources = (groupBy: string) => ({ sources: { name: { groupBy } } });
    const parent = withParent(withAuthor, {
      root: { relations: { posts: { relations: { author: sources('email') } } } },
    });
    const later = (groupBy: string): LensNarrowing =>
      withParent(parent, { mapDefaults: { prisma: { models: { User: sources(groupBy) } } } });
    const issues = (narrowing: LensNarrowing) =>
      validateNarrowing(narrowing).errors.map(({ path, code }) => `${code} ${path}`);
    expect(issues(later('email'))).toEqual([]);
    expect(issues(later('role'))).toEqual([
      'not_visible mapDefaults.prisma.models.User.sources.name',
    ]);
  });
});

describe('validateNarrowing — a model default turns a relation on wherever the model is visited', () => {
  test('`relations` inside mapDefaults.models[M] in the first narrowing is accepted', () => {
    // Type system rejects this at compile time, but runtime check is safety net.
    const on: LensNarrowing = {
      parent: lens,
      mapDefaults: { prisma: { models: { User: { relations: { posts: { picks: ['id'] } } } } } },
    };
    expect(validateNarrowing(on).ok).toBe(true);
  });
});

describe('validateNarrowing reports what is wrong, by code and path', () => {
  const codes = (n: LensNarrowing) =>
    validateNarrowing(n).errors.map(({ path, code }) => ({ path, code }));

  test('a missing field, a conflict, and a field an ancestor hid', () => {
    expect(codes(withParent(lens, { root: { picks: ['nope'] } }))).toEqual([
      { path: 'root.picks', code: 'not_in_lens' },
    ]);
    expect(codes(withParent(lens, { root: { picks: ['id'], omits: ['name'] } }))).toContainEqual({
      path: 'root',
      code: 'conflicting_selection',
    });
    const hidden = withParent(lens, { root: { omits: ['password'] } });
    expect(codes(withParent(hidden, { root: { picks: ['password'] } }))).toEqual([
      { path: 'root.picks', code: 'not_visible' },
    ]);
  });

  test('what the runtime refuses hides no other problem of the layer', () => {
    const root: ModelNarrowing = {
      orderBy: [{ field: 'email', dir: 'asc' }],
      sources: { name: { label: 'email' } },
      relations: { posts: { omits: ['nope'] } },
    };
    const parent = withParent(lens, { root: { relations: { posts: {} } } });
    expect(codes(withParent(parent, { root }))).toEqual([
      { path: 'root.orderBy[0]', code: 'wrong_kind' },
      { path: 'root.relations.posts.omits', code: 'not_in_lens' },
    ]);
  });

  test.each<[string, ModelNarrowing, ModelNarrowing, string]>([
    [
      "the node's own clamp, a source with no model default",
      {},
      {
        where: { field: 'nope', operator: Operator.equals, value: 1 },
        sources: { name: { from: 'mapDefaults' } },
      },
      'root.sources.name',
    ],
    [
      "a parent's clamp, a source's where",
      { where: { field: 'id', operator: Operator.equals, path: '$$.id' } },
      {
        sources: {
          id: { groupBy: 'name', where: { field: 'nope', operator: Operator.equals, value: 1 } },
        },
      },
      'root.sources.id',
    ],
  ])('a refused clamp hides no problem of a source: %s', (_, above, root, path) => {
    const parent = withParent(lens, { root: above });
    expect(codes(withParent(parent, { root })).map((issue) => issue.path)).toContain(path);
  });

  test('a clamp on a relation reads its own row, not the root row', () => {
    const where = { field: 'title', operator: Operator.equals, path: 'name' };
    expect(codes(withParent(lens, { root: { relations: { posts: { where } } } }))).toEqual([
      { path: 'root.relations.posts.where', code: 'invalid_value_source' },
    ]);
  });

  test('a problem found at two visits is one issue', () => {
    const onUsers = (user: ModelNarrowing) => ({
      mapDefaults: { prisma: { models: { User: user } } },
    });
    const parent = withParent(withAuthor, {
      ...onUsers({ omits: ['password'] }),
      root: { relations: { posts: { relations: { author: {} } } } },
    });
    const where = { field: 'password', operator: Operator.equals, value: 'x' };
    expect(codes(withParent(parent, onUsers({ where })))).toEqual([
      { path: 'mapDefaults.prisma.models.User.where', code: 'not_in_lens' },
    ]);
  });

  test("a default's label is not held to a visit whose path sets its own", () => {
    const postLabel = (label: string) => ({ sources: { title: { label } } });
    const n = withParent(withAuthor, {
      mapDefaults: { prisma: { models: { Post: postLabel('author.name') } } },
      root: { relations: { posts: postLabel('id') } },
    });
    expect(codes(n)).toEqual([]);
  });

  test("a later layer names an enum value its ancestor's enum default left out", () => {
    const ofEnum = (narrowing: { picks?: string[]; omits?: string[] }) => ({
      mapDefaults: { prisma: { enums: { UserRole: narrowing } } },
    });
    const parent = withParent(lens, ofEnum({ omits: ['guest'] }));
    expect(codes(withParent(parent, ofEnum({ picks: ['guest', 'admin'] })))).toEqual([
      { path: 'mapDefaults.prisma.enums.UserRole.picks', code: 'not_visible' },
    ]);
  });

  test('picks never hide a relation, so a later layer may omit one', () => {
    const parent = withParent(lens, { root: { picks: ['id'], relations: { posts: {} } } });
    expect(codes(withParent(parent, { root: { omits: ['posts'] } }))).toEqual([]);
  });

  test("a where keeps the lens gate's own code", () => {
    const hidden = withParent(lens, { root: { omits: ['password'] } });
    const where = { field: 'password', operator: Operator.equals, value: 'x' };
    expect(codes(withParent(hidden, { root: { where } }))).toEqual([
      { path: 'root.where', code: 'not_in_lens' },
    ]);
  });
});

describe('validateNarrowing runs the layer as the postures do', () => {
  const codes = (n: LensNarrowing) => validateNarrowing(n).errors.map(({ code }) => code);

  test("an ancestor's clamp that can't stand is refused, even on a relation this layer hides", () => {
    // Only the root's own where stands on the root row a bare `path` reads.
    const where = { field: 'title', operator: Operator.equals, path: 'name' };
    const parent = withParent(lens, { root: { relations: { posts: { where } } } });
    expect(codes(withParent(parent, { root: { omits: ['posts'] } }))).toEqual([
      'invalid_value_source',
    ]);
  });

  test('a model two paths project with options grouped apart is refused', () => {
    const author = { sources: { name: { groupBy: 'email' } } };
    const root: ModelNarrowing = {
      sources: { name: { groupBy: 'role' } },
      relations: { posts: { relations: { author } } },
    };
    expect(codes(withParent(withAuthor, { root }))).toEqual(['invalid_source']);
  });

  test('a layer carrying a base lens key throws: its chain has no reading', () => {
    const parent = withParent(lens, { root: { omits: ['password'] } });
    const stray = { ...withParent(parent, { root: {} }), model: 'User' };
    expect(() => validateNarrowing(stray)).toThrow(/base lens key/);
  });
});
