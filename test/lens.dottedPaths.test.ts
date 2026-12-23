import { describe, expect, it } from 'bun:test';
import {
  type Bridge,
  type Condition,
  check,
  conditionForRootRowsWithRelatedRows,
  createLens,
  describeRule,
  type LensFieldMap,
  type LensNarrowing,
  materializeSourceQuery,
  materializeSources,
  projectLens,
  projectRows,
  toLensWhereSql,
  toSourceQueries,
  validateNarrowing,
} from '../index';
import { forwardFkWalk, walkFieldPath } from '../src/fieldMap/walk.ts';

const int = { kind: 'scalar', type: 'Int' } as const;
const string = { kind: 'scalar', type: 'String' } as const;

describe("two relations whose paths differ only in where a name's dot falls", () => {
  const app: LensFieldMap = { models: { Org: { fields: { id: int, name: string } } } };
  const crm: LensFieldMap = {
    models: {
      Event: {
        fields: {
          id: int,
          tenant: string,
          payload: { kind: 'object', type: 'Event.payload', relationName: 'payload' },
        },
      },
      'Event.payload': {
        fields: {
          id: int,
          kind: string,
          eventId: int,
          event: {
            kind: 'object',
            type: 'Event',
            relationName: 'payload',
            fromFields: ['eventId'],
            toFields: ['id'],
          },
        },
      },
    },
  };
  const bridgeTo = (model: string): Bridge => ({
    endpoints: [
      { fieldMap: 'app', model: 'Org', on: 'id' },
      { fieldMap: 'crm', model, on: 'id' },
    ],
    cardinality: 'oneToOne',
  });
  const orgs = createLens({
    maps: { app, crm },
    mapName: 'app',
    model: 'Org',
    bridges: [bridgeTo('Event'), bridgeTo('Event.payload')],
  });

  const throughEvent = {
    where: { field: 'tenant', operator: 'equals', value: 't1' },
    relations: {
      payload: {
        where: { field: 'kind', operator: 'notEquals', value: 'draft' },
        sources: { kind: true },
      },
    },
  } as const;
  const direct = {
    where: { field: 'kind', operator: 'notEquals', value: 'secret' },
    sources: { kind: true },
  } as const;
  const both: LensNarrowing = {
    parent: orgs,
    root: { relations: { 'crm:Event': throughEvent, 'crm:Event.payload': direct } },
  };

  const org = { 'app:Org': { id: 1 } };
  const rows = [
    { id: 1, kind: 'mine', event: { id: 1, tenant: 't1', ...org }, ...org },
    { id: 2, kind: 'other tenant', event: { id: 2, tenant: 't2', ...org }, ...org },
    { id: 3, kind: 'secret', event: { id: 1, tenant: 't1', ...org }, ...org },
    { id: 4, kind: 'draft', event: { id: 1, tenant: 't1', ...org }, ...org },
  ];

  it('keep their own clamps in the source queries', () => {
    expect(validateNarrowing(both)).toEqual({ ok: true, errors: [] });
    const offered = toSourceQueries(both).map(({ path, composedWhere }) => [
      path,
      rows.filter((row) => check(composedWhere, row) === true).map(({ kind }) => kind),
    ]);
    expect(offered).toEqual([
      ['Org.crm:Event.payload', ['mine', 'secret']],
      ['Org.["crm:Event.payload"]', ['mine', 'other tenant', 'draft']],
    ]);
  });

  it('are two entries of the projection', () => {
    const projection = projectLens(both);
    expect(projection['Org.crm:Event.payload'].whereClauses).toEqual([
      throughEvent.relations.payload.where,
    ]);
    expect(projection['Org.["crm:Event.payload"]'].whereClauses).toEqual([direct.where]);
  });

  it('are two visits of a rule that reads both', () => {
    const exists = (field: string) => ({ field, operator: 'exists' }) as const;
    const rule = {
      all: [exists('crm:Event.payload.kind'), exists('["crm:Event.payload"].kind')],
    };
    const paths = describeRule(rule, both).modelVisits.map(({ path }) => path);
    expect(paths).toContain('crm:Event.payload');
    expect(paths).toContain('["crm:Event.payload"]');
  });

  it('are two predicates in SQL, each reading its own columns', () => {
    const { relations } = toLensWhereSql(both, {
      columns: {
        'crm:Event.tenant': 'e.tenant',
        'crm:Event.payload.kind': 'nested.kind',
        '["crm:Event.payload"].kind': 'direct.kind',
      },
    });
    expect(relations).toEqual({
      'crm:Event': "e.tenant = 't1'",
      'crm:Event.payload': expect.stringContaining('nested.kind'),
      '["crm:Event.payload"]': expect.stringContaining('direct.kind'),
    });
  });
});

describe('sources read through names with a dot in them', () => {
  const org = (relationName: string) =>
    ({
      kind: 'object',
      type: 'Org',
      isRequired: true,
      relationName,
      fromFields: ['orgId'],
      toFields: ['id'],
    }) as const;
  const users = createLens({
    maps: {
      app: {
        models: {
          User: {
            fields: {
              id: int,
              'full.name': string,
              nick: string,
              orgId: int,
              org: org('members'),
              'home.org': org('home'),
            },
          },
          Org: { fields: { id: int, name: string, closed: { kind: 'scalar', type: 'Boolean' } } },
        },
      },
    },
    mapName: 'app',
    model: 'User',
  });
  const isOpen = { field: 'closed', operator: 'equals', value: false } as const;
  const user = (id: number, name: string, closed: boolean) => {
    const place = { id, name: `${name}'s`, closed };
    return { id, 'full.name': name, nick: `${id}`, orgId: id, org: place, 'home.org': place };
  };
  const rows = [user(1, 'Ada', false), user(2, 'Bo', true)];
  const offered = (narrowing: LensNarrowing) => {
    expect(validateNarrowing(narrowing)).toEqual({ ok: true, errors: [] });
    const kept = projectRows(narrowing, rows, { keepClampColumns: true });
    const fromRows = materializeSources(narrowing, rows)[0].options;
    expect(materializeSources(narrowing, kept)[0].options).toEqual(fromRows);
    return fromRows;
  };

  it('offers a relation’s values', () => {
    const narrowing: LensNarrowing = {
      parent: users,
      root: { relations: { 'home.org': { where: isOpen, sources: { name: true } } } },
    };
    expect(offered(narrowing)).toEqual([{ value: "Ada's" }]);
  });

  it('offers a column’s values', () => {
    const narrowing: LensNarrowing = {
      parent: users,
      root: { sources: { 'full.name': true } },
    };
    expect(offered(narrowing)).toEqual([{ value: 'Ada' }, { value: 'Bo' }]);
    const [query] = toSourceQueries(narrowing);
    expect(query.prisma.select).toEqual({ 'full.name': true });
    expect(materializeSourceQuery(query, rows).options).toEqual(offered(narrowing));
  });

  it.each(['org.name', 'org["name"]'])('reads a label through a relation: %s', (label) => {
    const narrowing: LensNarrowing = {
      parent: users,
      root: { sources: { id: { label } }, relations: { org: { where: isOpen } } },
    };
    expect(offered(narrowing)).toEqual([{ value: '1', label: "Ada's" }]);
    const [query] = toSourceQueries(narrowing);
    expect(query.prisma.select).toEqual({ id: true, org: { select: { name: true } } });
    expect(query.composedWhere).toEqual({ field: 'org.closed', operator: 'equals', value: false });
  });

  it.each([
    ['["full.name"]', 'full.name', 'Ada'],
    ['["nick"]', 'nick', '1'],
  ])('reads a label column in brackets: %s', (label, column, firstLabel) => {
    const narrowing: LensNarrowing = { parent: users, root: { sources: { id: { label } } } };
    expect(offered(narrowing)[0]).toEqual({ value: '1', label: firstLabel });
    const [query] = toSourceQueries(narrowing);
    expect(query.prisma).toMatchObject({
      select: { id: true, [column]: true },
      distinct: ['id', column],
    });
    expect(query.sql.sql).toContain(`"t0"."${column}"`);
  });

  describe('toLensWhereSql on a to-one relation', () => {
    const named = (relation: string): LensNarrowing => ({
      parent: { parent: users, root: { relations: { [relation]: { where: isOpen } } } },
      root: { where: { field: `["${relation}"].name`, operator: 'equals', value: 'Acme' } },
    });
    const orgs = {
      from: 'orgs',
      columns: { id: 'orgs.id', name: 'orgs.name', closed: 'orgs.closed' },
    };

    it('carries the clamp of the layer above into the subquery', () => {
      const { root } = toLensWhereSql(named('home.org'), {
        columns: { orgId: 'u.org_id', '["home.org"].closed': 'h.closed' },
        tables: { '["home.org"]': orgs },
      });
      expect(root).toContain('orgs.closed = FALSE');
      expect(root).toBe(
        toLensWhereSql(named('org'), {
          columns: { orgId: 'u.org_id', 'org.closed': 'o.closed' },
          tables: { org: orgs },
        }).root,
      );
    });

    it('refuses a joined read of one the lens hides', () => {
      const hides: LensNarrowing = {
        parent: users,
        root: { where: { field: '["home.org"].name', operator: 'equals', value: 'Acme' } },
      };
      expect(() => toLensWhereSql(hides, { columns: { '["home.org"].name': 'h.name' } })).toThrow(
        /a relation the lens hides/,
      );
    });

    it('reads the key of a present row under the same path', () => {
      const linked: LensNarrowing = {
        parent: users,
        root: {
          relations: { 'home.org': {} },
          where: { field: '["home.org"]', operator: 'exists' },
        },
      };
      const { root } = toLensWhereSql(linked, { columns: { '["home.org"].id': 'h.id' } });
      expect(root).toBe('h.id IS NOT NULL');
    });
  });
});

// A foreign key spelled as the path it stands for: read as that path, it would lead back to itself.
describe('a foreign key named <relation>.<key>', () => {
  const plan = {
    kind: 'object',
    type: 'Plan',
    relationName: 'plan',
    fromFields: ['plan.id'],
    toFields: ['id'],
  } as const;
  const org = {
    kind: 'object',
    type: 'Org',
    relationName: 'org',
    fromFields: ['orgId'],
    toFields: ['id'],
  } as const;
  const map: LensFieldMap = {
    models: {
      User: { fields: { orgId: int, org, 'home.org': org } },
      Org: { fields: { id: int, 'plan.id': int, plan } },
      Plan: { fields: { id: int } },
    },
  };

  it.each([
    ['Org', 'plan.id', '["plan.id"]'],
    ['User', 'org.plan.id', 'org["plan.id"]'],
    ['User', '["home.org"].plan.id', '["home.org"]["plan.id"]'],
  ])('%s: %s ends on the key', (model, path, foreignKey) => {
    expect(forwardFkWalk(walkFieldPath(path, map, model), map)?.path).toBe(foreignKey);
  });
});

describe('a path through a relation with a dot in its name', () => {
  const homes = createLens({
    maps: {
      app: {
        models: {
          Team: {
            fields: {
              id: int,
              lead: {
                kind: 'object',
                type: 'User',
                isList: false,
                fromFields: ['id'],
                toFields: ['id'],
              },
            },
          },
          User: {
            fields: {
              id: int,
              'home.org': {
                kind: 'object',
                type: 'Org',
                isList: false,
                fromFields: ['id'],
                toFields: ['id'],
              },
            },
          },
          Org: {
            fields: {
              id: int,
              name: string,
              'plan.id': int,
              plan: {
                kind: 'object',
                type: 'Plan',
                isList: false,
                fromFields: ['plan.id'],
                toFields: ['id'],
              },
            },
          },
          Plan: { fields: { id: int } },
        },
      },
    },
    mapName: 'app',
    model: 'Team',
  });

  it('names a column by one key in SQL, whichever where reads it', () => {
    const isAcme = { operator: 'equals', value: 'Acme' } as const;
    const narrowing: LensNarrowing = {
      parent: homes,
      root: {
        where: { field: 'lead["home.org"].name', ...isAcme },
        relations: {
          lead: {
            where: { field: '["home.org"].name', ...isAcme },
            relations: { 'home.org': { where: { field: 'name', ...isAcme } } },
          },
        },
      },
    };
    const { root, relations } = toLensWhereSql(narrowing, {
      columns: { 'lead["home.org"].name': 'h.name' },
    });
    expect([root, ...Object.values(relations)]).toEqual(Array(3).fill("h.name = 'Acme'"));
  });

  it('selects the root rows that reach a related one', () => {
    const narrowing: LensNarrowing = {
      parent: homes,
      root: { relations: { lead: { relations: { 'home.org': { relations: { plan: {} } } } } } },
    };
    const reachesPlan = conditionForRootRowsWithRelatedRows(narrowing, 'lead["home.org"].plan', [
      { id: 9 },
    ]) as Condition;
    const team = (planId: number) => ({
      id: 1,
      lead: { id: 1, 'home.org': { 'plan.id': planId } },
    });
    expect(check(reachesPlan, team(9))).toBe(true);
    expect(check(reachesPlan, team(8))).not.toBe(true);
  });
});
