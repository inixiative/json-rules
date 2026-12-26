import { describe, expect, test } from 'bun:test';
import {
  type Condition,
  DateOperator,
  type LensFieldMap,
  LensRefusal,
  type ModelNarrowing,
  Operator,
  projectLens,
  projectRows,
  toLensWhereSql,
  validateNarrowing,
} from '../index';

// A typo in a lens must not read as "hides nothing".

const modelsOf = (): LensFieldMap['models'] => ({
  User: {
    fields: {
      id: { kind: 'scalar', type: 'Int' },
      name: { kind: 'scalar', type: 'String' },
      secret: { kind: 'scalar', type: 'String' },
      meta: { kind: 'scalar', type: 'Json' },
      tier: { kind: 'enum', type: 'Tier' },
      orgId: { kind: 'scalar', type: 'Int' },
      createdAt: { kind: 'scalar', type: 'DateTime' },
      days: { kind: 'scalar', type: 'Float' },
      posts: { kind: 'object', type: 'Post', isList: true },
      org: { kind: 'object', type: 'Org', fromFields: ['orgId'], toFields: ['id'] },
    },
  },
  Post: { fields: { title: { kind: 'scalar', type: 'String' } } },
  Org: {
    fields: { id: { kind: 'scalar', type: 'Int' }, plan: { kind: 'scalar', type: 'String' } },
  },
});
const listed: LensFieldMap = { models: modelsOf(), enums: { Tier: ['free', 'internal'] } };
const unlisted: LensFieldMap = { models: modelsOf() };
const parentOver = (map: LensFieldMap) => ({ maps: { app: map }, mapName: 'app', model: 'User' });
const rootOver = (root: unknown, map = listed) => ({
  parent: parentOver(map),
  root: root as ModelNarrowing,
});

const rows = [
  {
    id: 1,
    name: 'a',
    secret: 's',
    meta: { k: 1 },
    tier: 'free',
    orgId: 1,
    org: { id: 1, plan: 'p' },
  },
  {
    id: 2,
    name: 'b',
    secret: 't',
    meta: {},
    tier: 'internal',
    orgId: 2,
    org: { id: 2, plan: 'q' },
  },
];
const issuesOf = (narrowing: unknown) =>
  validateNarrowing(narrowing as Parameters<typeof validateNarrowing>[0]).errors.map(
    ({ path, code }) => `${path} ${code}`,
  );

describe('a key nothing reads', () => {
  test.each([
    ['a node', { root: { omit: ['secret'] } }, 'root.omit'],
    [
      'a node under a relation',
      { root: { relations: { org: { pick: ['id'] } } } },
      'root.relations.org.pick',
    ],
    [
      'a model default',
      { mapDefaults: { app: { models: { User: { omit: ['secret'] } } } } },
      'mapDefaults.app.models.User.omit',
    ],
    ["a map's defaults", { mapDefaults: { app: { model: {} } } }, 'mapDefaults.app.model'],
    [
      "an enum's narrowing",
      { mapDefaults: { app: { enums: { Tier: { omit: ['internal'] } } } } },
      'mapDefaults.app.enums.Tier.omit',
    ],
    [
      'a source',
      { root: { sources: { name: { where: true, lable: 'secret' } } } },
      'root.sources.name.lable',
    ],
    ['a layer', { mapDefault: {} }, '$.mapDefault'],
  ])('is reported on %s', (_where, part, path) => {
    expect(issuesOf({ parent: parentOver(listed), ...part })).toEqual([`${path} unknown_key`]);
  });

  test('counts as absent when undefined', () => {
    expect(issuesOf(rootOver({ omit: undefined, omits: ['secret'] }))).toEqual([]);
  });
});

describe('enum values', () => {
  test.each(['enumPicks', 'enumOmits'])('%s needs the enum listed in the map', (kind) => {
    const root = { [kind]: { tier: ['free'] } };
    expect(issuesOf(rootOver(root))).toEqual([]);
    expect(issuesOf(rootOver(root, unlisted))).toEqual([`root.${kind}.tier not_in_lens`]);
  });

  test('are read off the options a projected lens carries', () => {
    const options = [{ value: 'free' }, { value: 'internal' }];
    const parent = projectLens(rootOver({ sources: { tier: true } }, unlisted), {
      by: 'model',
      sourceValues: [{ path: 'User', mapName: 'app', model: 'User', field: 'tier', options }],
    });
    const pick = (value: string) => issuesOf({ parent, root: { enumPicks: { tier: [value] } } });
    expect(pick('free')).toEqual([]);
    expect(pick('fre')).toEqual(['root.enumPicks.tier value_not_allowed']);
  });
});

describe("a first layer's where", () => {
  const whereOf = (where: Condition) => rootOver({ omits: ['secret'], where });

  test.each<[string, Condition]>([
    ['a column', { field: 'teir', operator: Operator.notEquals, value: 'internal' }],
    ['a column across a relation', { field: 'org.pln', operator: Operator.notExists }],
    [
      'a column straight through a to-many relation',
      { field: 'posts.title', operator: Operator.notExists },
    ],
    ['a compared column', { field: 'name', operator: Operator.notEquals, path: '$.nmae' }],
  ])('is refused when it misreads %s', (_what, where) => {
    expect(() => projectRows(whereOf(where), rows)).toThrow(LensRefusal);
    expect(() => toLensWhereSql(whereOf(where), { columns: {} })).toThrow(LensRefusal);
  });

  test.each<[string, Condition, number[]]>([
    ['a column it hides', { field: 'secret', operator: Operator.notEquals, value: 't' }, [1]],
    ['any key in a Json column', { field: 'meta.k', operator: Operator.notExists }, [2]],
    ['a relation it leaves off', { field: 'org.plan', operator: Operator.equals, value: 'p' }, [1]],
  ])('may read %s', (_what, where, ids) => {
    expect(issuesOf(whereOf(where))).toEqual([]);
    expect(projectRows(whereOf(where), rows).map((row) => row.id as number)).toEqual(ids);
  });

  // why: the gate's other findings ran before; refusing them would stop a stored lens that works
  test('still runs with a leftover value the operator does not read', () => {
    const where = { field: 'secret', operator: Operator.exists, value: null } as Condition;
    expect(projectRows(whereOf(where), rows)).toHaveLength(2);
  });

  test('still runs with an amount read from a column that is not whole', () => {
    const where: Condition = {
      field: 'createdAt',
      dateOperator: DateOperator.within,
      value: { ago: { days: { path: 'days' } } },
    };
    const at = [
      { id: 1, createdAt: '2026-12-20T00:00:00Z', days: 30 },
      { id: 2, createdAt: '2026-12-01T00:00:00Z', days: 1 },
    ];
    const kept = projectRows(whereOf(where), at, { now: new Date('2026-12-24T00:00:00Z') });
    expect(kept.map(({ id }) => id as number)).toEqual([1]);
    expect(issuesOf(whereOf(where))).toEqual(['root.where operator_kind_mismatch']);
  });
});
