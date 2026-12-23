import { describe, expect, it } from 'bun:test';
import {
  bindLens,
  type Condition,
  check,
  createLens,
  type LensFieldMap,
  type LensNarrowing,
  type ModelNarrowing,
  materializeSources,
  narrowRule,
  projectLens,
  projectRows,
  toLensSelect,
  toLensWhereSql,
  toSourceQueries,
  validateNarrowing,
  validateRuleInLens,
} from '../index';

const app: LensFieldMap = {
  models: {
    User: {
      fields: {
        id: { kind: 'scalar', type: 'Int' },
        name: { kind: 'scalar', type: 'String' },
        orgId: { kind: 'scalar', type: 'Int' },
        org: {
          kind: 'object',
          type: 'Org',
          relationName: 'members',
          fromFields: ['orgId'],
          toFields: ['id'],
        },
        posts: { kind: 'object', type: 'Post', isList: true, relationName: 'author' },
      },
    },
    Org: {
      fields: {
        id: { kind: 'scalar', type: 'Int' },
        name: { kind: 'scalar', type: 'String' },
        taxId: { kind: 'scalar', type: 'BigInt' },
        settings: { kind: 'scalar', type: 'Json' },
        users: { kind: 'object', type: 'User', isList: true, relationName: 'members' },
      },
    },
    Post: {
      fields: {
        id: { kind: 'scalar', type: 'Int' },
        title: { kind: 'scalar', type: 'String' },
        authorId: { kind: 'scalar', type: 'Int' },
        author: {
          kind: 'object',
          type: 'User',
          relationName: 'author',
          fromFields: ['authorId'],
          toFields: ['id'],
        },
      },
    },
  },
};
const users = createLens({ maps: { app }, mapName: 'app', model: 'User' });

describe('a narrowing object used in two places', () => {
  it('is read by its place: a relation of one model default, and another model default', () => {
    const columns = { 'org.name': 'o.name', 'Org.name': 'Org.name' };
    const acme: ModelNarrowing = { where: { field: 'name', operator: 'equals', value: 'Acme' } };
    const sqlOf = (onRelation: ModelNarrowing, onModel: ModelNarrowing) => {
      const narrowing: LensNarrowing = {
        parent: users,
        mapDefaults: {
          app: { models: { User: { relations: { org: onRelation } }, Org: onModel } },
        },
      };
      return toLensWhereSql(narrowing, { columns });
    };
    expect(sqlOf(acme, acme)).toEqual(sqlOf(acme, structuredClone(acme)));
    expect(sqlOf(acme, acme)).toEqual({
      root: null,
      relations: { org: "o.name = 'Acme'" },
      mapDefaults: { app: { models: { Org: "Org.name = 'Acme'" } } },
    });
  });
});

describe("a BigInt in a model default's where", () => {
  it('reads as it does in any other where', () => {
    const narrowing: LensNarrowing = {
      parent: users,
      root: { relations: { org: {} } },
      mapDefaults: {
        app: { models: { Org: { where: { field: 'taxId', operator: 'equals', bind: 'taxId' } } } },
      },
    };
    const hasOrg: Condition = { field: 'org', operator: 'exists' };
    // What Prisma returns for a BigInt column.
    const taxId = 1n as unknown as number;
    expect(narrowRule(hasOrg, bindLens(narrowing, { taxId }))).toEqual({
      all: [{ field: 'org.taxId', operator: 'equals', value: taxId }, hasOrg],
    });
  });
});

describe('a lens anchored at a model whose name has a dot', () => {
  it('offers its sources, as fieldMapFromJsonSchema names a nested object', () => {
    const maps = {
      app: {
        models: {
          'Event.payload': {
            fields: {
              id: { kind: 'scalar', type: 'Int' },
              kind: { kind: 'scalar', type: 'String' },
            },
          },
        },
      },
    } satisfies Record<string, LensFieldMap>;
    const narrowing: LensNarrowing = {
      parent: createLens({ maps, mapName: 'app', model: 'Event.payload' }),
      root: { where: { field: 'id', operator: 'greaterThan', value: 1 }, sources: { kind: true } },
    };
    const rows = [
      { id: 1, kind: 'opened' },
      { id: 2, kind: 'closed' },
    ];
    expect(validateNarrowing(narrowing)).toEqual({ ok: true, errors: [] });
    expect(toSourceQueries(narrowing).map(({ path }) => path)).toEqual(['Event.payload']);
    expect(materializeSources(narrowing, rows).map(({ options }) => options)).toEqual([
      [{ value: 'closed' }],
    ]);
  });
});

describe('a label or axis written with a bracketed key', () => {
  it('is checked by the keys it reads, as the option query reads it', () => {
    const issues = (sources: ModelNarrowing['sources']) =>
      validateNarrowing({ parent: users, root: { relations: { org: {} }, sources } }).errors.map(
        ({ message }) => message,
      );
    expect(issues({ name: { groupBy: 'org["nope"].name' } })).toContain(
      "groupBy segment 'nope' not on model 'Org'",
    );
    expect(issues({ name: { label: 'org["nope"].name' } })).toContain(
      "label segment 'nope' not on model 'Org'",
    );
    expect(issues({ name: { groupBy: '["org"].name' } })).toEqual([]);
  });

  it('is refused, by validation and the runtime, where it names no column', () => {
    const labelled: LensNarrowing = { parent: users, root: { sources: { name: { label: '.' } } } };
    expect(validateNarrowing(labelled).errors.map(({ message }) => message)).toContain(
      "label '.' names no column",
    );
    expect(() => toSourceQueries(labelled)).toThrow(/names no column/);
  });
});

describe('a clamp on a Json key that has a dot', () => {
  it('fetches its column, so the re-check hides the row', () => {
    const narrowing: LensNarrowing = {
      parent: users,
      root: {
        picks: ['id'],
        relations: {
          org: {
            picks: ['name'],
            where: { field: 'settings["billing.closed"]', operator: 'notEquals', value: true },
          },
        },
      },
    };
    expect(toLensSelect(narrowing).select).toEqual({
      id: true,
      org: { select: { name: true, settings: true } },
    });
    const closed = { name: 'Acme', settings: { 'billing.closed': true } };
    expect(projectRows(narrowing, [{ id: 1, org: closed }])).toEqual([{ id: 1, org: null }]);
  });
});

describe('a bridge to a model whose name has a dot', () => {
  it('carries what the path narrows', () => {
    const crm: LensFieldMap = {
      models: {
        'Event.payload': {
          fields: {
            id: { kind: 'scalar', type: 'Int' },
            stage: { kind: 'scalar', type: 'String' },
          },
        },
      },
    };
    const lens = createLens({
      maps: { app, crm },
      bridges: [
        {
          endpoints: [
            { fieldMap: 'app', model: 'Org', on: 'id' },
            { fieldMap: 'crm', model: 'Event.payload', on: 'id' },
          ],
          cardinality: 'oneToOne',
        },
      ],
      mapName: 'app',
      model: 'Org',
    });
    const narrowing: LensNarrowing = {
      parent: lens,
      root: {
        relations: {
          'crm:Event.payload': {
            omits: ['id'],
            where: { field: 'stage', operator: 'notEquals', value: 'closed' },
          },
        },
      },
    };
    expect(validateNarrowing(narrowing)).toEqual({ ok: true, errors: [] });
    const readsId = { field: '["crm:Event.payload"].id', operator: 'equals', value: 1 } as const;
    expect(validateRuleInLens(readsId, narrowing).ok).toBe(false);
    const readsStage = { field: '["crm:Event.payload"].stage', operator: 'exists' } as const;
    expect(validateRuleInLens(readsStage, narrowing).ok).toBe(true);
    const narrowed = narrowRule(readsStage, narrowing);
    expect(check(narrowed, { id: 1, 'crm:Event.payload': { id: 1, stage: 'open' } })).toBe(true);
    expect(check(narrowed, { id: 1, 'crm:Event.payload': { id: 1, stage: 'closed' } })).not.toBe(
      true,
    );
  });
});

describe('a layer over one whose model default reads a relation only a path turns on', () => {
  // posts.author is on at that path alone, and the second layer's default reads it there.
  const byAuthor: LensNarrowing = {
    parent: {
      parent: users,
      root: { relations: { posts: { relations: { author: {} } } } },
    },
    mapDefaults: {
      app: {
        models: {
          Post: {
            where: { field: 'author.name', operator: 'equals', value: 'Ada' },
            orderBy: [{ field: 'id', dir: 'asc' }],
            sources: { title: true },
          },
        },
      },
    },
  };

  it('is accepted, as it runs', () => {
    expect(validateNarrowing(byAuthor)).toEqual({ ok: true, errors: [] });
    const hidesTitle: LensNarrowing = {
      parent: byAuthor,
      mapDefaults: { app: { models: { Post: { omits: ['title'] } } } },
    };
    expect(Object.keys(projectLens(hidesTitle)['User.posts'].fields)).not.toContain('title');
    expect(validateNarrowing(hidesTitle)).toEqual({ ok: true, errors: [] });
  });

  // The model's own source offers every post's title, reached by the path or not, and the parent
  // shows no author off that path.
  it("is refused where it offers the model's own source, by validation and the runtime", () => {
    const pointsAtTitle: LensNarrowing = {
      parent: byAuthor,
      root: { relations: { posts: { sources: { title: { from: 'mapDefaults' } } } } },
    };
    const refusal = /does not show: 'author.name'/;
    expect(
      validateNarrowing(pointsAtTitle)
        .errors.map(({ message }) => message)
        .join(),
    ).toMatch(refusal);
    expect(() => toSourceQueries(pointsAtTitle)).toThrow(refusal);
    expect(() => projectLens(pointsAtTitle)).toThrow(refusal);
  });

  it("offers the model's own source where the model's default turns the relation on", () => {
    const onEverywhere: LensNarrowing = {
      parent: {
        parent: users,
        root: { relations: { posts: { relations: { author: {} } } } },
        mapDefaults: { app: { models: { Post: { relations: { author: {} } } } } },
      },
      root: { relations: { posts: { sources: { title: { from: 'mapDefaults' } } } } },
      mapDefaults: byAuthor.mapDefaults,
    };
    expect(validateNarrowing(onEverywhere)).toEqual({ ok: true, errors: [] });
    expect(toSourceQueries(onEverywhere).map(({ path, field }) => [path, field])).toEqual([
      ['User.posts', 'title'],
    ]);
  });
});

describe("a relation with the name a model's own source was once read under", () => {
  const org = {
    kind: 'object',
    type: 'Org',
    relationName: 'org',
    fromFields: ['orgId'],
    toFields: ['id'],
  } as const;
  const people = (relation: string): LensNarrowing => ({
    parent: createLens({
      maps: {
        app: {
          models: {
            Person: {
              fields: { orgId: { kind: 'scalar', type: 'Int' }, team: org, [relation]: org },
            },
            Org: {
              fields: {
                id: { kind: 'scalar', type: 'Int' },
                name: { kind: 'scalar', type: 'String' },
              },
            },
          },
        },
      },
      mapName: 'app',
      model: 'Person',
    }),
    root: {
      relations: {
        [relation]: { sources: { name: true } },
        team: { sources: { name: { from: 'mapDefaults' } } },
      },
    },
  });

  it.each(['employer', '__offpath__'])('%s lends no source to another path', (relation) => {
    expect(validateNarrowing(people(relation)).ok).toBe(false);
    expect(() => toSourceQueries(people(relation))).toThrow(/which no layer declares/);
  });

  // Joined on the separator, ['', 'offpath'] reads as the marker's own one segment.
  it.each(['mid', ''])("'%s' then offpath lends none either", (first) => {
    const toTag = { kind: 'object', type: 'Tag', relationName: 'tag' } as const;
    const id = { kind: 'scalar', type: 'Int' } as const;
    const posts: LensNarrowing = {
      parent: createLens({
        maps: {
          app: {
            models: {
              Post: {
                fields: { id, tag: toTag, [first]: { ...toTag, type: 'Mid', relationName: 'mid' } },
              },
              Mid: { fields: { id, offpath: toTag } },
              Tag: { fields: { id, name: { kind: 'scalar', type: 'String' } } },
            },
          },
        },
        mapName: 'app',
        model: 'Post',
      }),
      root: {
        relations: {
          [first]: { relations: { offpath: { sources: { name: true } } } },
          tag: { sources: { name: { from: 'mapDefaults' } } },
        },
      },
    };
    expect(validateNarrowing(posts).ok).toBe(false);
    expect(() => toSourceQueries(posts)).toThrow(/which no layer declares/);
  });
});

describe('a stored layer that holds null for its enum narrowing', () => {
  const withRole = createLens({
    maps: {
      app: {
        models: { User: { fields: { role: { kind: 'enum', type: 'Role' } } } },
        enums: { Role: ['ADMIN', 'MEMBER'] },
      },
    },
    mapName: 'app',
    model: 'User',
  });

  it.each([
    ['enumOmits', { root: { enumOmits: null } }],
    ['enums', { mapDefaults: { app: { enums: null } } }],
  ])('narrows no value (%s)', (_, layer) => {
    const narrowing = { parent: withRole, ...layer } as unknown as LensNarrowing;
    expect(validateNarrowing(narrowing)).toEqual({ ok: true, errors: [] });
    expect(projectLens(narrowing).User.fields.role.values).toEqual(['ADMIN', 'MEMBER']);
  });

  it('allows no value where a pick holds none', () => {
    const narrowing = {
      parent: withRole,
      root: { enumPicks: { role: null } },
    } as unknown as LensNarrowing;
    expect(projectLens(narrowing).User.fields.role.values).toEqual([]);
  });
});

describe('the relations model defaults turn on', () => {
  const int = { kind: 'scalar', type: 'Int' } as const;
  const org = {
    kind: 'object',
    type: 'Org',
    relationName: 'org',
    fromFields: ['orgId'],
    toFields: ['id'],
  } as const;
  // Both people and posts belong to an org; `badge` names a model the map doesn't have.
  const people = createLens({
    maps: {
      app: {
        models: {
          Person: {
            fields: {
              id: int,
              orgId: int,
              org,
              posts: { kind: 'object', type: 'Post', isList: true, relationName: 'posts' },
              badge: { kind: 'object', type: 'Badge', relationName: 'badge' },
            },
          },
          Post: { fields: { id: int, orgId: int, org } },
          Org: { fields: { id: int } },
        },
      },
    },
    mapName: 'app',
    model: 'Person',
  });
  const everywhere = (root: ModelNarrowing, person: ModelNarrowing['relations']) =>
    ({
      parent: people,
      root,
      mapDefaults: {
        app: { models: { Person: { relations: person }, Post: { relations: { org: {} } } } },
      },
    }) as LensNarrowing;

  it('reach a model by another way where the nearest is omitted', () => {
    const lens = everywhere({ omits: ['org'] }, { org: {}, posts: {} });
    expect(Object.keys(projectLens(lens))).toEqual(['Person', 'Person.posts', 'Person.posts.org']);
  });

  it('reach a model by another way where a path spells the nearest', () => {
    const lens = everywhere({ relations: { org: {} } }, { org: {}, posts: {} });
    expect(Object.keys(projectLens(lens)).sort()).toEqual([
      'Person',
      'Person.org',
      'Person.posts',
      'Person.posts.org',
    ]);
  });

  it('cross none to a model the map does not have, turned on by a default or by a path', () => {
    const byDefault = projectLens(everywhere({}, { badge: {} }));
    expect(Object.keys(byDefault)).toEqual(['Person']);
    expect(Object.keys(byDefault.Person.fields)).not.toContain('badge');
    expect(
      Object.keys(projectLens({ parent: people, root: { relations: { badge: {} } } })),
    ).toEqual(['Person']);
  });
});

describe('what a later layer leaves as it was', () => {
  it('keeps the order above under an empty one', () => {
    const newest: LensNarrowing = {
      parent: users,
      root: { orderBy: [{ field: 'id', dir: 'desc' }] },
    };
    const { orderBy } = toLensSelect(newest);
    expect(orderBy).toBeDefined();
    expect(toLensSelect({ parent: newest, root: { orderBy: [] } }).orderBy).toEqual(
      orderBy as NonNullable<typeof orderBy>,
    );
  });
});

describe('an axis or label the lens hides from a viewer', () => {
  it('is fetched for the source that reads it, so the fetched rows materialize', () => {
    const byOrg: LensNarrowing = {
      parent: users,
      root: { omits: ['orgId', 'id'], sources: { name: { groupBy: 'orgId', label: 'id' } } },
    };
    expect(toLensSelect(byOrg).select).toEqual({ id: true, name: true, orgId: true });
    expect(materializeSources(byOrg, [{ id: 1, name: 'Ada', orgId: 7 }])[0].options).toEqual([
      { value: 'Ada', label: '1', groups: ['7'] },
    ]);
  });
});
