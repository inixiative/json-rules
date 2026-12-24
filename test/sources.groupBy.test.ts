import { describe, expect, test } from 'bun:test';
import {
  assertValidNarrowing,
  type Lens,
  type LensNarrowing,
  materializeSourceQuery,
  materializeSources,
  projectLens,
  type SourceValues,
  toSourceQueries,
  validateNarrowing,
} from '../index';
import type { LensFieldMap } from '../src/fieldMap/types';
import { Operator } from '../src/operator';

// EAV shape: one physical `value` column whose vocabulary is partitioned by a
// related definition label — the case a flat DISTINCT source cannot serve.
const map: LensFieldMap = {
  models: {
    User: {
      fields: {
        id: { kind: 'scalar', type: 'String' },
        tier: { kind: 'scalar', type: 'String' },
        enrichments: {
          kind: 'object',
          type: 'Enrichment',
          isList: true,
          fromFields: ['id'],
          toFields: ['userId'],
        },
      },
    },
    Enrichment: {
      fields: {
        id: { kind: 'scalar', type: 'String' },
        userId: { kind: 'scalar', type: 'String' },
        value: { kind: 'scalar', type: 'String' },
        mapId: { kind: 'scalar', type: 'String' },
        map: {
          kind: 'object',
          type: 'IntegrationMap',
          fromFields: ['mapId'],
          toFields: ['id'],
        },
      },
    },
    IntegrationMap: {
      fields: {
        id: { kind: 'scalar', type: 'String' },
        brandId: { kind: 'scalar', type: 'String' },
        definitionId: { kind: 'scalar', type: 'String' },
        definition: {
          kind: 'object',
          type: 'FieldDef',
          fromFields: ['definitionId'],
          toFields: ['id'],
        },
      },
    },
    FieldDef: {
      fields: {
        id: { kind: 'scalar', type: 'String' },
        label: { kind: 'scalar', type: 'String' },
      },
    },
  },
};

const base: Lens = { maps: { app: map }, mapName: 'app', model: 'User' };
const withParent = (
  parent: Lens | LensNarrowing,
  rest: Omit<LensNarrowing, 'parent'>,
): LensNarrowing => ({ parent, ...rest });

const grouped = (): LensNarrowing =>
  withParent(base, {
    root: {
      picks: ['id'],
      relations: {
        enrichments: {
          picks: ['value'],
          sources: {
            value: {
              where: { field: 'map.brandId', operator: Operator.equals, value: 'b1' },
              groupBy: 'map.definition.label',
            },
          },
          relations: { map: { relations: { definition: {} } } },
        },
      },
    },
  });

describe('validateNarrowing — groupBy on a SourceSpec', () => {
  test('accepts a groupBy path through to-one relations ending on a scalar', () => {
    expect(() => assertValidNarrowing(grouped())).not.toThrow();
  });

  test('accepts a groupBy-only spec (no where, no label)', () => {
    const n = withParent(base, {
      root: {
        relations: {
          enrichments: {
            picks: ['value'],
            sources: { value: { groupBy: 'map.definition.label' } },
            relations: { map: { relations: { definition: {} } } },
          },
        },
      },
    });
    expect(() => assertValidNarrowing(n)).not.toThrow();
  });

  test('accepts a sibling-column groupBy (single segment)', () => {
    const n = withParent(base, {
      root: {
        relations: {
          enrichments: { picks: ['value'], sources: { value: { groupBy: 'mapId' } } },
        },
      },
    });
    expect(() => assertValidNarrowing(n)).not.toThrow();
  });

  test('rejects an unknown segment', () => {
    const n = withParent(base, {
      root: {
        relations: {
          enrichments: {
            picks: ['value'],
            sources: { value: { groupBy: 'map.nope.label' } },
            relations: { map: {} },
          },
        },
      },
    });
    expect(() => assertValidNarrowing(n)).toThrow(/groupBy/);
  });

  test('rejects a to-many hop', () => {
    const n = withParent(base, {
      root: { picks: ['tier'], sources: { tier: { groupBy: 'enrichments.value' } } },
    });
    expect(() => assertValidNarrowing(n)).toThrow(/groupBy/);
  });

  test('rejects a path ending on a relation', () => {
    const n = withParent(base, {
      root: {
        relations: {
          enrichments: {
            picks: ['value'],
            sources: { value: { groupBy: 'map.definition' } },
            relations: { map: { relations: { definition: {} } } },
          },
        },
      },
    });
    expect(() => assertValidNarrowing(n)).toThrow(/groupBy/);
  });
});

describe('projectPaths — groupBy exposure', () => {
  test('exposes sourceGroupBys per sourced field', () => {
    const visit = projectLens(grouped())['User.enrichments'];
    expect(visit?.sourceGroupBys).toEqual({ value: ['map.definition.label'] });
  });
});

describe('toSourceQueries — grouped compile', () => {
  test('carries groupBy, drops distinct, nests the group path into the prisma select', () => {
    const [q] = toSourceQueries(grouped());
    expect(q.groupBy).toEqual(['map.definition.label']);
    expect(q.prisma?.distinct).toBeUndefined();
    expect(q.prisma?.select).toEqual({
      value: true,
      map: { select: { definition: { select: { label: true } } } },
    });
  });

  test('selects the joined group column as "__group" in sql', () => {
    const [q] = toSourceQueries(grouped());
    expect(q.sql.sql).toContain('SELECT DISTINCT');
    expect(q.sql.sql).toContain('AS "__group_0"');
    expect(q.sql.sql).toContain('LEFT JOIN "FieldDef"');
  });

  test('ungrouped sources keep the flat DISTINCT shape', () => {
    const n = withParent(base, {
      root: {
        relations: {
          enrichments: { picks: ['value'], sources: { value: true } },
        },
      },
    });
    const [q] = toSourceQueries(n);
    expect(q.groupBy).toBeUndefined();
    expect(q.prisma?.distinct).toEqual(['value']);
    expect(q.prisma?.select).toEqual({ value: true });
  });
});

describe('materializeSources — grouped materialization', () => {
  test('partitions options by group and dedupes per (group, value)', () => {
    const rows = [
      {
        id: 'u1',
        enrichments: [
          { value: 'marketing', map: { brandId: 'b1', definition: { label: 'business unit' } } },
          { value: 'sales', map: { brandId: 'b1', definition: { label: 'business unit' } } },
          // same value under a second group must yield a second option
          { value: 'marketing', map: { brandId: 'b1', definition: { label: 'department' } } },
          { value: 'dup', map: { brandId: 'b1', definition: { label: 'department' } } },
          { value: 'dup', map: { brandId: 'b1', definition: { label: 'department' } } },
          // fails the source where → excluded entirely
          { value: 'foreign', map: { brandId: 'b2', definition: { label: 'business unit' } } },
        ],
      },
    ];
    const [sv] = materializeSources(grouped(), rows);
    expect(sv.path).toBe('User.enrichments');
    expect(sv.field).toBe('value');
    expect(sv.options).toEqual([
      { value: 'marketing', groups: ['business unit'] },
      { value: 'sales', groups: ['business unit'] },
      { value: 'dup', groups: ['department'] },
      { value: 'marketing', groups: ['department'] },
    ]);
  });

  test('an eligible row whose group path is unreachable contributes an ungrouped option', () => {
    const n = withParent(base, {
      root: {
        picks: ['id'],
        relations: {
          enrichments: {
            picks: ['value'],
            sources: { value: { groupBy: 'map.definition.label' } },
            relations: { map: { relations: { definition: {} } } },
          },
        },
      },
    });
    const rows = [
      {
        id: 'u1',
        enrichments: [
          { value: 'grouped', map: { brandId: 'b1', definition: { label: 'business unit' } } },
          { value: 'orphan', map: null },
        ],
      },
    ];
    const [sv] = materializeSources(n, rows);
    expect(sv.options).toEqual([
      { value: 'orphan' },
      { value: 'grouped', groups: ['business unit'] },
    ]);
  });
});

describe('grouped sources — traversed narrowing wheres fold into the compile', () => {
  // The groupBy traversal must honor the same guards as any lens traversal:
  // a relation node's `where` (tenancy/soft-delete) re-roots onto the anchor,
  // exactly like narrowRule folds hop wheres for rules.
  const guarded = (): LensNarrowing =>
    withParent(base, {
      root: {
        picks: ['id'],
        relations: {
          enrichments: {
            picks: ['value'],
            sources: { value: { groupBy: 'map.definition.label' } },
            relations: {
              map: {
                picks: [],
                where: { field: 'brandId', operator: Operator.equals, value: 'b1' },
                relations: { definition: {} },
              },
            },
          },
        },
      },
    });

  test('toSourceQueries ANDs the hop where, re-rooted, into composedWhere', () => {
    const [q] = toSourceQueries(guarded());
    expect(q.composedWhere).toEqual({
      field: 'map.brandId',
      operator: Operator.equals,
      value: 'b1',
    });
  });

  test('materializeSources excludes rows whose traversed hop fails the guard', () => {
    const rows = [
      {
        id: 'u1',
        enrichments: [
          { value: 'kept', map: { brandId: 'b1', definition: { label: 'business unit' } } },
          { value: 'foreign', map: { brandId: 'b2', definition: { label: 'business unit' } } },
        ],
      },
    ];
    const [sv] = materializeSources(guarded(), rows);
    expect(sv.options).toEqual([{ value: 'kept', groups: ['business unit'] }]);
  });
});

describe('materializeSourceQuery — materialize fetched query rows', () => {
  test('extracts the group from prisma-shaped nested rows, deduping per group', () => {
    const [q] = toSourceQueries(grouped());
    const rows = [
      { value: 'marketing', map: { definition: { label: 'business unit' } } },
      { value: 'marketing', map: { definition: { label: 'business unit' } } },
      { value: 'sales', map: { definition: { label: 'department' } } },
    ];
    const sv = materializeSourceQuery(q, rows);
    expect(sv).toEqual({
      path: 'User.enrichments',
      mapName: 'app',
      model: 'Enrichment',
      field: 'value',
      options: [
        { value: 'marketing', groups: ['business unit'] },
        { value: 'sales', groups: ['department'] },
      ],
    });
  });

  test('sql row shape reads the "__group_0" alias explicitly', () => {
    const [q] = toSourceQueries(grouped());
    const sv = materializeSourceQuery(q, [{ value: 'marketing', __group_0: 'business unit' }], {
      rowShape: 'sql',
    });
    expect(sv.options).toEqual([{ value: 'marketing', groups: ['business unit'] }]);
  });

  test('prisma row shape (the default) never reads a stray "__group" column', () => {
    const [q] = toSourceQueries(grouped());
    // Null hop → ungrouped; a stray scalar column named __group must not mis-group it.
    const sv = materializeSourceQuery(q, [{ value: 'v', map: null, __groups: ['STRAY'] }]);
    expect(sv.options).toEqual([{ value: 'v' }]);
  });

  test('materializes ungrouped queries with a label sibling unchanged', () => {
    const n = withParent(base, {
      root: {
        relations: {
          enrichments: {
            picks: ['value'],
            sources: { value: { where: true, label: 'mapId' } },
          },
        },
      },
    });
    const [q] = toSourceQueries(n);
    const sv = materializeSourceQuery(q, [
      { value: 'b', mapId: 'Bee' },
      { value: 'a', mapId: 'Ay' },
    ]);
    expect(sv.options).toEqual([
      { value: 'a', label: 'Ay' },
      { value: 'b', label: 'Bee' },
    ]);
  });
});

describe('grouped sources — mapDefaults tenancy guards hold on every hop (adversarial findings)', () => {
  // The natural production spelling: groupBy-only source, the hops declared bare, tenancy
  // carried entirely by mapDefaults applies-everywhere wheres. No relation node carries a
  // where — the guard must fold anyway, because the join always ships.
  const tenanted = (): LensNarrowing =>
    withParent(base, {
      root: {
        picks: ['id'],
        relations: {
          enrichments: {
            picks: ['value'],
            sources: { value: { groupBy: 'map.definition.label' } },
            relations: { map: { relations: { definition: {} } } },
          },
        },
      },
      mapDefaults: {
        app: {
          models: {
            IntegrationMap: {
              where: { field: 'brandId', operator: Operator.equals, value: 'b1' },
            },
            FieldDef: {
              where: { field: 'id', operator: Operator.notEquals, value: 'hidden' },
            },
          },
        },
      },
    });

  test('mapDefaults wheres on traversed models fold into composedWhere with no node wheres', () => {
    const [q] = toSourceQueries(tenanted());
    expect(q.composedWhere).toEqual({
      all: [
        { field: 'map.brandId', operator: Operator.equals, value: 'b1' },
        { field: 'map.definition.id', operator: Operator.notEquals, value: 'hidden' },
      ],
    });
  });

  test('in-memory executor excludes rows failing a mapDefaults hop guard', () => {
    const rows = [
      {
        id: 'u1',
        enrichments: [
          {
            value: 'kept',
            map: { brandId: 'b1', definition: { id: 'd1', label: 'business unit' } },
          },
          { value: 'foreign', map: { brandId: 'b2', definition: { id: 'd2', label: 'SECRET' } } },
          {
            value: 'shadow',
            map: { brandId: 'b1', definition: { id: 'hidden', label: 'HIDDEN' } },
          },
        ],
      },
    ];
    const [sv] = materializeSources(tenanted(), rows);
    expect(sv.options).toEqual([{ value: 'kept', groups: ['business unit'] }]);
  });

  test('a where on the first hop does not drop the mapDefaults guard on the deeper hop', () => {
    const partial = withParent(base, {
      root: {
        picks: ['id'],
        relations: {
          enrichments: {
            picks: ['value'],
            sources: { value: { groupBy: 'map.definition.label' } },
            relations: {
              map: {
                picks: [],
                where: { field: 'brandId', operator: Operator.equals, value: 'b1' },
                relations: { definition: {} },
              },
            },
          },
        },
      },
      mapDefaults: {
        app: {
          models: {
            FieldDef: {
              where: { field: 'id', operator: Operator.notEquals, value: 'hidden' },
            },
          },
        },
      },
    });
    const [q] = toSourceQueries(partial);
    expect(q.composedWhere).toEqual({
      all: [
        { field: 'map.brandId', operator: Operator.equals, value: 'b1' },
        { field: 'map.definition.id', operator: Operator.notEquals, value: 'hidden' },
      ],
    });
  });

  test('a groupBy through hops the lens does not turn on is refused, and never projected', () => {
    const undeclared = withParent(base, {
      root: {
        picks: ['id'],
        relations: {
          enrichments: {
            picks: ['value'],
            sources: { value: { groupBy: 'map.definition.label' } },
          },
        },
      },
    });
    expect(() => assertValidNarrowing(undeclared)).toThrow(/does not show there/);
    expect(projectLens(undeclared)['User.enrichments'].sourceGroupBys).toEqual({});
    const [q] = toSourceQueries(undeclared);
    expect(q.groupBy).toBeUndefined();
  });
});

describe('projectModels — grouped options survive the per-model union', () => {
  test('options sharing a value across groups are all preserved', () => {
    const sourceValues: SourceValues[] = [
      {
        path: 'User.enrichments',
        mapName: 'app',
        model: 'Enrichment',
        field: 'value',
        options: [
          { value: 'marketing', groups: ['business unit'] },
          { value: 'marketing', groups: ['department'] },
        ],
      },
    ];
    const surface = projectLens(grouped(), { ...{ sourceValues }, by: 'model' });
    expect(surface.maps.app.models.Enrichment.fields.value.options).toEqual([
      { value: 'marketing', groups: ['business unit'] },
      { value: 'marketing', groups: ['department'] },
    ]);
  });
});

describe('validateNarrowing — conflicting groupBy across layers', () => {
  const parentLayer = (): LensNarrowing =>
    withParent(base, {
      root: {
        relations: {
          enrichments: {
            picks: ['value'],
            sources: { value: { groupBy: 'map.definition.label' } },
            relations: { map: { relations: { definition: {} } } },
          },
        },
      },
    });

  test('a child layer declaring a DIFFERENT groupBy for the same field is an error', () => {
    const child = withParent(parentLayer(), {
      root: {
        relations: {
          enrichments: { sources: { value: { groupBy: 'mapId' } } },
        },
      },
    });
    expect(() => assertValidNarrowing(child)).toThrow(/groupBy/);
  });

  test('a child layer re-declaring the SAME groupBy is fine', () => {
    const child = withParent(parentLayer(), {
      root: {
        relations: {
          enrichments: {
            sources: { value: { groupBy: 'map.definition.label' } },
            relations: { map: { relations: { definition: {} } } },
          },
        },
      },
    });
    expect(() => assertValidNarrowing(child)).not.toThrow();
  });
});

describe('validateNarrowing — a later groupBy is held to the axes in force', () => {
  const byLabel = 'map.definition.label';
  const onPath = (groupBy: string): LensNarrowing['root'] => ({
    relations: { enrichments: { sources: { value: { groupBy } } } },
  });
  const onModel = (groupBy: string): LensNarrowing['mapDefaults'] => ({
    app: { models: { Enrichment: { sources: { value: { groupBy } } } } },
  });
  const issues = (narrowing: LensNarrowing) =>
    validateNarrowing(narrowing).errors.map(({ path, code }) => `${code} ${path}`);
  const groupedOnPath = withParent(base, {
    root: {
      relations: {
        enrichments: {
          sources: { value: { groupBy: byLabel } },
          relations: { map: { relations: { definition: {} } } },
        },
      },
    },
  });

  test("a model default can't regroup what a path above grouped", () => {
    expect(issues(withParent(groupedOnPath, { mapDefaults: onModel('mapId') }))).toEqual([
      'not_visible mapDefaults.app.models.Enrichment.sources.value',
    ]);
  });

  test("a path restates its own axes, not the model default's they replaced", () => {
    const parent = { ...groupedOnPath, mapDefaults: onModel('mapId') };
    expect(issues(parent)).toEqual([]);
    expect(issues(withParent(parent, { root: onPath(byLabel) }))).toEqual([]);
    expect(issues(withParent(parent, { root: onPath('mapId') }))).toEqual([
      'not_visible root.relations.enrichments.sources.value',
    ]);
  });

  test("a model default restates a path's axes, not the ones that path replaced", () => {
    const parent = { ...groupedOnPath, mapDefaults: onModel('mapId') };
    const underDefault = (groupBy: string): LensNarrowing['mapDefaults'] => ({
      app: { models: { User: onPath(groupBy) ?? {} } },
    });
    expect(issues(withParent(parent, { mapDefaults: onModel(byLabel) }))).toEqual([]);
    expect(issues(withParent(parent, { mapDefaults: underDefault(byLabel) }))).toEqual([]);
    expect(issues(withParent(parent, { mapDefaults: underDefault('mapId') }))).toEqual([
      'not_visible mapDefaults.app.models.User.relations.enrichments.sources.value',
    ]);
  });

  test('a default on a model no path shows has no options to regroup, whatever clamps it carries', () => {
    const byOrg = { field: 'map.definition.label', operator: Operator.exists };
    const hidden = withParent(
      withParent(groupedOnPath, {
        mapDefaults: { app: { models: { Enrichment: { where: byOrg } } } },
      }),
      { root: { omits: ['enrichments'] } },
    );
    expect(issues(withParent(hidden, { mapDefaults: onModel(byLabel) }))).toEqual([]);
    expect(issues(withParent(hidden, { mapDefaults: onModel('mapId') }))).toEqual([]);
  });
});

describe('option sort — ungrouped is its own leading tier', () => {
  test('ungrouped options precede every group, including the empty-string group', () => {
    const n = withParent(base, {
      root: {
        picks: ['id'],
        relations: {
          enrichments: {
            picks: ['value'],
            sources: { value: { groupBy: 'map.definition.label' } },
            relations: { map: { relations: { definition: {} } } },
          },
        },
      },
    });
    const rows = [
      {
        id: 'u1',
        enrichments: [
          { value: 'zzz', map: null }, // ungrouped
          { value: 'aaa', map: { definition: { label: '' } } }, // real empty-string group
          { value: 'mmm', map: { definition: { label: 'B' } } },
        ],
      },
    ];
    const [sv] = materializeSources(n, rows);
    expect(sv.options).toEqual([
      { value: 'zzz' },
      { value: 'aaa', groups: [''] },
      { value: 'mmm', groups: ['B'] },
    ]);
  });
});

describe('validateNarrowing — "__group" is reserved on grouped sources', () => {
  const collisionMap: LensFieldMap = {
    models: {
      Thing: {
        fields: {
          id: { kind: 'scalar', type: 'String' },
          __group: { kind: 'scalar', type: 'String' },
          catId: { kind: 'scalar', type: 'String' },
          cat: { kind: 'object', type: 'Cat', fromFields: ['catId'], toFields: ['id'] },
        },
      },
      Cat: {
        fields: {
          id: { kind: 'scalar', type: 'String' },
          name: { kind: 'scalar', type: 'String' },
        },
      },
    },
  };
  const collisionBase: Lens = { maps: { app: collisionMap }, mapName: 'app', model: 'Thing' };

  test('rejects a grouped source on a field named __group', () => {
    const n = withParent(collisionBase, {
      root: { picks: ['__group'], sources: { __group: { groupBy: 'cat.name' } } },
    });
    expect(() => assertValidNarrowing(n)).toThrow(/names are reserved/);
  });

  test('rejects a grouped source whose label column is named __group', () => {
    const n = withParent(collisionBase, {
      root: { picks: ['id'], sources: { id: { label: '__group', groupBy: 'cat.name' } } },
    });
    expect(() => assertValidNarrowing(n)).toThrow(/names are reserved/);
  });

  test('ungrouped sources may still use a __group column (no alias in play)', () => {
    const n = withParent(collisionBase, {
      root: { picks: ['id'], sources: { id: { label: '__group' } } },
    });
    expect(() => assertValidNarrowing(n)).not.toThrow();
  });
});

describe('groupBy/label — ancestor removals bind materialization targets', () => {
  // Within one layer, visibility ≠ materialization: an author may groupBy/label
  // their own unpicked columns. But a PARENT layer's removals bind descendants —
  // otherwise a child source could exfiltrate a locked-down column's values
  // through the option channel (group keys / display labels are client-visible).

  test('own-layer unpicked targets stay allowed (single layer)', () => {
    const n = withParent(base, {
      root: {
        picks: ['id'],
        relations: {
          enrichments: {
            picks: ['value'],
            sources: { value: { label: 'mapId', groupBy: 'map.definition.label' } },
            relations: { map: { relations: { definition: {} } } },
          },
        },
      },
    });
    expect(() => assertValidNarrowing(n)).not.toThrow();
  });

  test('a hop the ancestor does not turn on is an error', () => {
    // The parent turns enrichments on but not `map`, so a child groupBy may not cross it (nor may
    // the child turn it on).
    const parent = withParent(base, {
      root: {
        picks: ['id'],
        relations: { enrichments: { picks: ['value'] } },
      },
    });
    const child = withParent(parent, {
      root: {
        relations: {
          enrichments: { sources: { value: { groupBy: 'map.definition.label' } } },
        },
      },
    });
    expect(() => assertValidNarrowing(child)).toThrow(/does not show there/);
  });

  test('a hop an ancestor turns on but hides is an error', () => {
    const parent = withParent(base, {
      root: {
        picks: ['id'],
        relations: {
          enrichments: { omits: ['map'], relations: { map: { relations: { definition: {} } } } },
        },
      },
    });
    const child = withParent(parent, {
      root: {
        relations: { enrichments: { sources: { value: { groupBy: 'map.definition.label' } } } },
      },
    });
    expect(() => assertValidNarrowing(child)).toThrow(/does not show there/);
  });

  test('a hop the ancestor turns on stays traversable', () => {
    const parent = withParent(base, {
      root: {
        picks: ['id'],
        relations: {
          enrichments: { picks: ['value'], relations: { map: { relations: { definition: {} } } } },
        },
      },
    });
    const child = withParent(parent, {
      root: {
        relations: {
          enrichments: {
            sources: { value: { groupBy: 'map.definition.label' } },
            relations: { map: { relations: { definition: {} } } },
          },
        },
      },
    });
    expect(() => assertValidNarrowing(child)).not.toThrow();
  });

  test('a terminal column omitted by an ancestor mapDefaults is an error', () => {
    const parent = withParent(base, {
      root: {
        relations: { enrichments: { relations: { map: { relations: { definition: {} } } } } },
      },
      mapDefaults: { app: { models: { FieldDef: { omits: ['label'] } } } },
    });
    const child = withParent(parent, {
      root: {
        picks: ['id'],
        relations: {
          enrichments: {
            picks: ['value'],
            sources: { value: { groupBy: 'map.definition.label' } },
          },
        },
      },
    });
    expect(() => assertValidNarrowing(child)).toThrow(/hidden by another layer/);
  });

  test('a label column omitted by an ancestor is an error', () => {
    const parent = withParent(base, {
      root: { relations: { enrichments: {} } },
      mapDefaults: { app: { models: { Enrichment: { omits: ['mapId'] } } } },
    });
    const child = withParent(parent, {
      root: {
        picks: ['id'],
        relations: {
          enrichments: { picks: ['value'], sources: { value: { label: 'mapId' } } },
        },
      },
    });
    expect(() => assertValidNarrowing(child)).toThrow(/hidden by another layer/);
  });
});

describe('asymmetric traversal — the same model narrowed differently per path', () => {
  // A model has no canonical schema: its shape is composed per VISIT. Two sibling
  // paths reach the same Enrichment model; each grouped source must compose only
  // its own path's narrowing — plus mapDefaults, the one symmetric layer.
  const twoPathMap: LensFieldMap = {
    models: {
      ...map.models,
      User: {
        fields: {
          ...map.models.User.fields,
          archived: {
            kind: 'object',
            type: 'Enrichment',
            isList: true,
            fromFields: ['id'],
            toFields: ['userId'],
          },
        },
      },
    },
  };
  const twoPathBase: Lens = { maps: { app: twoPathMap }, mapName: 'app', model: 'User' };

  const asym = (): LensNarrowing =>
    withParent(twoPathBase, {
      root: {
        picks: ['id'],
        relations: {
          enrichments: {
            picks: ['value'],
            sources: { value: { groupBy: 'map.definition.label' } },
            relations: {
              map: {
                where: { field: 'brandId', operator: Operator.equals, value: 'b1' },
                relations: { definition: {} },
              },
            },
          },
          archived: {
            picks: ['value'],
            sources: { value: { groupBy: 'map.definition.label' } },
            relations: {
              map: {
                where: { field: 'brandId', operator: Operator.equals, value: 'b2' },
                relations: { definition: {} },
              },
            },
          },
        },
      },
    });

  test('each grouped source composes only its own path narrowing', () => {
    const byPath = Object.fromEntries(toSourceQueries(asym()).map((query) => [query.path, query]));
    expect(byPath['User.enrichments'].composedWhere).toEqual({
      field: 'map.brandId',
      operator: Operator.equals,
      value: 'b1',
    });
    expect(byPath['User.archived'].composedWhere).toEqual({
      field: 'map.brandId',
      operator: Operator.equals,
      value: 'b2',
    });
  });

  test('mapDefaults folds into every path; declared narrowing stays per-visit', () => {
    const n = withParent(twoPathBase, {
      root: {
        picks: ['id'],
        relations: {
          enrichments: {
            picks: ['value'],
            sources: { value: { groupBy: 'map.definition.label' } },
            relations: {
              map: {
                where: { field: 'brandId', operator: Operator.equals, value: 'b1' },
                relations: { definition: {} },
              },
            },
          },
          archived: {
            picks: ['value'],
            sources: { value: { groupBy: 'map.definition.label' } },
            relations: { map: { relations: { definition: {} } } },
          },
        },
      },
      mapDefaults: {
        app: {
          models: {
            FieldDef: { where: { field: 'id', operator: Operator.notEquals, value: 'hidden' } },
          },
        },
      },
    });
    const byPath = Object.fromEntries(toSourceQueries(n).map((query) => [query.path, query]));
    expect(byPath['User.enrichments'].composedWhere).toEqual({
      all: [
        { field: 'map.brandId', operator: Operator.equals, value: 'b1' },
        { field: 'map.definition.id', operator: Operator.notEquals, value: 'hidden' },
      ],
    });
    expect(byPath['User.archived'].composedWhere).toEqual({
      field: 'map.definition.id',
      operator: Operator.notEquals,
      value: 'hidden',
    });
  });

  test('in-memory: identical rows yield a different grouped vocabulary per path', () => {
    const enrichmentRows = [
      { value: 'engineering', map: { brandId: 'b1', definition: { label: 'department' } } },
      { value: 'acme', map: { brandId: 'b2', definition: { label: 'account' } } },
    ];
    const rows = [{ id: 'u1', enrichments: enrichmentRows, archived: enrichmentRows }];
    const byPath = Object.fromEntries(materializeSources(asym(), rows).map((sv) => [sv.path, sv]));
    expect(byPath['User.enrichments'].options).toEqual([
      { value: 'engineering', groups: ['department'] },
    ]);
    expect(byPath['User.archived'].options).toEqual([{ value: 'acme', groups: ['account'] }]);
  });

  test('an ancestor removal on one path does not bind the sibling path', () => {
    const parent = withParent(twoPathBase, {
      root: {
        picks: ['id'],
        relations: {
          // map removed on this visit only
          enrichments: {
            picks: ['value'],
            omits: ['map'],
            relations: { map: { relations: { definition: {} } } },
          },
          archived: { picks: ['value'], relations: { map: { relations: { definition: {} } } } },
        },
      },
    });
    const throughKeptPath = withParent(parent, {
      root: {
        relations: {
          archived: {
            sources: { value: { groupBy: 'map.definition.label' } },
          },
        },
      },
    });
    expect(() => assertValidNarrowing(throughKeptPath)).not.toThrow();

    const throughRemovedPath = withParent(parent, {
      root: {
        relations: {
          enrichments: {
            sources: { value: { groupBy: 'map.definition.label' } },
          },
        },
      },
    });
    expect(() => assertValidNarrowing(throughRemovedPath)).toThrow(/does not show there/);
  });
});

describe('re-declaring an ancestor label or axis never revives what a layer between hid', () => {
  for (const spec of [{ label: 'id' }, { groupBy: 'id' }])
    test(JSON.stringify(spec), () => {
      const declares = withParent(base, { root: { sources: { tier: spec } } });
      const hides = withParent(declares, { root: { omits: ['id'] } });
      const redeclares = withParent(hides, { root: { sources: { tier: spec } } });
      expect(() => assertValidNarrowing(redeclares)).toThrow(/hidden by another layer/);
      const [q] = toSourceQueries(redeclares);
      expect(q.label).toBeUndefined();
      expect(q.groupBy).toBeUndefined();
      expect(q.sql?.sql ?? '').not.toContain('"id"');
    });

  test('a hidden axis drops from the projected fields too, by path and by model', () => {
    const declares = withParent(base, { root: { sources: { tier: { groupBy: 'id' } } } });
    const hides = withParent(declares, { root: { omits: ['id'] } });
    const [visit] = Object.values(projectLens(hides));
    expect(visit.sourceGroupBys.tier).toBeUndefined();
    expect(visit.fields.tier.groupBy).toBeUndefined();
    expect(
      projectLens(hides, { by: 'model' }).maps.app.models.User.fields.tier.groupBy,
    ).toBeUndefined();
  });
});

test('a sourced field named after an Object.prototype key plans without inherited label or axes', () => {
  const proto: Lens = {
    maps: {
      app: {
        models: {
          User: { fields: { toString: { kind: 'scalar' as const, type: 'String' as const } } },
        },
      },
    },
    mapName: 'app',
    model: 'User',
  };
  const [q] = toSourceQueries(withParent(proto, { root: { sources: { toString: true } } }));
  expect(q.field).toBe('toString');
  expect(q.label).toBeUndefined();
  expect(q.groupBy).toBeUndefined();
});
