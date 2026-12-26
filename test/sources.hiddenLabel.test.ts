import { describe, expect, test } from 'bun:test';
import {
  type Condition,
  describeRuleSources,
  isMatchNothing,
  type Lens,
  type LensNarrowing,
  materializeSourceQuery,
  materializeSources,
  projectLens,
  type SourceValues,
  toLensSelect,
  toSourceQueries,
  validateNarrowing,
} from '../index';
import type { LensFieldMap } from '../src/fieldMap/types';
import { Operator } from '../src/operator';

const text = { kind: 'scalar', type: 'String' } as const;
const map: LensFieldMap = {
  models: {
    Product: {
      fields: {
        id: text,
        sku: text,
        categoryId: text,
        category: {
          kind: 'object',
          type: 'Category',
          fromFields: ['categoryId'],
          toFields: ['id'],
        },
        formerCategoryId: text,
        formerCategory: {
          kind: 'object',
          type: 'Category',
          fromFields: ['formerCategoryId'],
          toFields: ['id'],
        },
      },
    },
    Category: {
      fields: { id: text, name: text, code: text, tier: { kind: 'enum', type: 'Tier' } },
    },
  },
  enums: { Tier: ['basic', 'gold'] },
};
const base: Lens = { maps: { app: map }, mapName: 'app', model: 'Product' };
const rows = [
  { id: 'p1', category: { id: 'c1', name: 'Shoes', code: 'SH', tier: 'gold' } },
  { id: 'p2', category: { id: 'c2', name: 'Hats', code: 'HA', tier: 'basic' } },
];
const ruleById: Condition = { field: 'category.id', operator: Operator.equals, value: 'c1' };

/** A layer whose only say is over the category. */
const onCategory = (parent: Lens | LensNarrowing, category: object): LensNarrowing => ({
  parent,
  root: { relations: { category } },
});
const byName = onCategory(base, {
  picks: ['id', 'name', 'code'],
  sources: { id: { label: 'name' } },
});
const named = [
  { value: 'c2', label: 'Hats' },
  { value: 'c1', label: 'Shoes' },
];
const PATH = 'root.relations.category.sources.id';

const errorsOf = (lens: LensNarrowing) =>
  validateNarrowing(lens).errors.map(({ code, path, message }) => ({ code, path, message }));
const optionsOf = (lens: Lens | LensNarrowing) => materializeSources(lens, rows)[0]?.options;
/** The options each projection carries, handed `sourceValues`. */
const projectedOptions = (lens: LensNarrowing, sourceValues: SourceValues[]) => ({
  byPath: projectLens(lens, { sourceValues })['Product.category'].fields.id.options,
  byModel: projectLens(lens, { by: 'model', sourceValues }).maps.app.models.Category.fields.id
    .options,
});
const SHUT = { byPath: [], byModel: [] };

describe('the declaring layer of a labelled source shows both halves or neither', () => {
  const sources = { id: { label: 'name' } };
  const pointer = { id: { from: 'mapDefaults' as const } };
  const labelledByDefault: LensNarrowing['mapDefaults'] = {
    app: { models: { Category: { sources } } },
  };
  const DEFAULT_PATH = 'mapDefaults.app.models.Category.sources.id';

  test.each<[string, object]>([
    ['both picked', { picks: ['id', 'name'], sources }],
    ['both hidden', { picks: ['code'], sources }],
    ['unlabelled source with key alone', { picks: ['id'], sources: { id: true } }],
    ['self-labelled source', { picks: ['name'], sources: { name: { label: 'name' } } }],
  ])('is valid with %s', (_what, category) => {
    expect(errorsOf(onCategory(base, category))).toEqual([]);
  });

  test('is refused when showing the key and hiding the label', () => {
    expect(errorsOf(onCategory(base, { picks: ['id'], sources }))).toEqual([
      {
        code: 'invalid_source',
        path: PATH,
        message: "'id' is shown and its label 'name' is hidden: show both or hide both",
      },
    ]);
  });

  test('is refused when hiding the key and showing the label', () => {
    expect(errorsOf(onCategory(base, { picks: ['name'], sources }))).toEqual([
      {
        code: 'invalid_source',
        path: PATH,
        message: "'id' is hidden and its label 'name' is shown: show both or hide both",
      },
    ]);
  });

  test('is refused when a new pointer hides the key or hides the label', () => {
    const parent: LensNarrowing = {
      ...onCategory(base, { picks: ['id', 'name'] }),
      mapDefaults: labelledByDefault,
    };
    expect(errorsOf(parent)).toEqual([]);
    expect(errorsOf(onCategory(parent, { picks: ['name'], sources: pointer }))).toEqual([
      {
        code: 'invalid_source',
        path: PATH,
        message: "'id' is hidden and its label 'name' is shown: show both or hide both",
      },
    ]);
    expect(errorsOf(onCategory(parent, { picks: ['id'], sources: pointer }))).toEqual([
      {
        code: 'invalid_source',
        path: PATH,
        message: "'id' is shown and its label 'name' is hidden: show both or hide both",
      },
    ]);
  });

  test('enforces both-or-neither for a model default across every visit of the model', () => {
    expect(
      errorsOf({ ...onCategory(base, { picks: ['code'] }), mapDefaults: labelledByDefault }),
    ).toEqual([]);
    expect(
      errorsOf({ ...onCategory(base, { picks: ['id', 'name'] }), mapDefaults: labelledByDefault }),
    ).toEqual([]);
    expect(
      errorsOf({ ...onCategory(base, { picks: ['id'] }), mapDefaults: labelledByDefault }),
    ).toEqual([
      {
        code: 'invalid_source',
        path: DEFAULT_PATH,
        message: "'id' is shown and its label 'name' is hidden: show both or hide both",
      },
    ]);
    expect(
      errorsOf({ ...onCategory(base, { picks: ['name'] }), mapDefaults: labelledByDefault }),
    ).toEqual([
      {
        code: 'invalid_source',
        path: DEFAULT_PATH,
        message: "'id' is hidden and its label 'name' is shown: show both or hide both",
      },
    ]);
  });

  test('a path that overrides the default label is checked against its own label, not the default', () => {
    const overridden: LensNarrowing = {
      ...onCategory(base, { picks: ['id', 'code'], sources: { id: { label: 'code' } } }),
      mapDefaults: labelledByDefault,
    };
    expect(errorsOf(overridden)).toEqual([]);
  });

  test('may restate a parent pointer while hiding the field', () => {
    const pointed: LensNarrowing = {
      ...onCategory(base, { picks: ['id', 'name'], sources: pointer }),
      mapDefaults: labelledByDefault,
    };
    expect(errorsOf(pointed)).toEqual([]);
    expect(errorsOf(onCategory(pointed, { omits: ['id'], sources: pointer }))).toEqual([]);
  });

  test('a declared groupBy axis must be shown when the field is shown, and may be hidden when both halves are hidden', () => {
    expect(
      errorsOf(
        onCategory(base, {
          picks: ['id', 'name'],
          sources: { id: { label: 'name', groupBy: 'tier' } },
        }),
      ),
    ).toEqual([
      {
        code: 'invalid_source',
        path: PATH,
        message: "groupBy 'tier' reads a hidden column",
      },
    ]);
    expect(
      errorsOf(
        onCategory(base, { picks: ['code'], sources: { id: { label: 'name', groupBy: 'tier' } } }),
      ),
    ).toEqual([]);
  });
});

describe('a model default with a labelled source and a path showing only its label', () => {
  const invitation: Lens = {
    maps: {
      app: {
        models: {
          Inquiry: {
            fields: { id: text, sourceOrganization: { kind: 'object', type: 'Organization' } },
          },
          Organization: { fields: { id: text, name: text } },
        },
      },
    },
    mapName: 'app',
    model: 'Inquiry',
  };

  test('is refused until the path shows both halves or neither', () => {
    const nameOnly: LensNarrowing = {
      parent: invitation,
      root: { picks: ['id'], relations: { sourceOrganization: { picks: ['name'] } } },
      mapDefaults: { app: { models: { Organization: { sources: { id: { label: 'name' } } } } } },
    };
    expect(errorsOf(nameOnly)).toEqual([
      {
        code: 'invalid_source',
        path: 'mapDefaults.app.models.Organization.sources.id',
        message: "'id' is hidden and its label 'name' is shown: show both or hide both",
      },
    ]);

    const both: LensNarrowing = {
      parent: invitation,
      root: { picks: ['id'], relations: { sourceOrganization: { picks: ['id', 'name'] } } },
      mapDefaults: { app: { models: { Organization: { sources: { id: { label: 'name' } } } } } },
    };
    expect(errorsOf(both)).toEqual([]);
  });
});

describe('a later layer that hides the label shuts the source', () => {
  const later = onCategory(byName, { omits: ['name'] });
  const wide = materializeSources(byName, rows);

  test('it is a valid layer', () => {
    expect(errorsOf(later)).toEqual([]);
  });

  test('it offers nothing, never values with no label, off fetched rows or its own query', () => {
    expect(optionsOf(byName)).toEqual(named);
    expect(optionsOf(later)).toEqual([]);
    const [query] = toSourceQueries(later);
    expect(query.composedWhere).toBe(false);
    expect(query.label).toBeUndefined();
    expect(query.sql?.sql).toEndWith('WHERE FALSE');
    expect(isMatchNothing(query.prisma?.where ?? {})).toBe(true);
  });

  test('options fetched above it bring nothing back', () => {
    expect(wide[0].label).toBe('name');
    expect(projectedOptions(later, wide)).toEqual(SHUT);
  });

  test('the field stays readable and a rule by it is still reported', () => {
    expect(toLensSelect(later).select).toEqual({
      id: true,
      sku: true,
      categoryId: true,
      formerCategoryId: true,
      category: { select: { id: true, code: true } },
    });
    const reference = { path: 'Product.category', field: 'id', values: ['c1'] };
    expect(describeRuleSources(ruleById, byName)).toMatchObject([reference]);
    expect(describeRuleSources(ruleById, later)).toEqual(describeRuleSources(ruleById, byName));
  });

  test('hiding a relation its label crosses shuts it too', () => {
    const across: LensNarrowing = {
      parent: base,
      root: { sources: { id: { label: 'category.name' } }, relations: { category: {} } },
    };
    expect(errorsOf(across)).toEqual([]);
    expect(optionsOf(across)).toEqual([
      { value: 'p2', label: 'Hats' },
      { value: 'p1', label: 'Shoes' },
    ]);
    const hidden: LensNarrowing = { parent: across, root: { omits: ['category'] } };
    expect(errorsOf(hidden)).toEqual([]);
    expect(materializeSources(hidden, rows)[0].options).toEqual([]);
  });

  test.each([
    ['the label', 'name'],
    ['the field', 'id'],
  ])('a layer adding its own `where` may hide %s', (_what, hidden) => {
    const where = { field: 'code', operator: Operator.equals, value: 'SH' } as const;
    const narrowed = onCategory(byName, { omits: [hidden], sources: { id: { where } } });
    expect(errorsOf(narrowed)).toEqual([]);
    expect(optionsOf(narrowed) ?? []).toEqual([]);
  });

  test('a layer below may offer it under a label the lens shows', () => {
    const relabelled = onCategory(later, { sources: { id: { label: 'code' } } });
    expect(errorsOf(relabelled)).toEqual([]);
    const byCode = [
      { value: 'c2', label: 'HA' },
      { value: 'c1', label: 'SH' },
    ];
    expect(projectedOptions(relabelled, materializeSources(relabelled, rows))).toEqual({
      byPath: byCode,
      byModel: byCode,
    });
    // The parent's options still carry the hidden name.
    expect(projectedOptions(relabelled, wide)).toEqual(SHUT);
    // Where the name still shows, they may stay under it.
    const nameShown = onCategory(byName, { sources: { id: { label: 'code' } } });
    expect(projectedOptions(nameShown, wide)).toEqual({ byPath: named, byModel: named });
  });
});

test('a later layer that hides the field drops the source and leaves the label readable', () => {
  const later = onCategory(byName, { omits: ['id'] });
  expect(errorsOf(later)).toEqual([]);
  expect(toSourceQueries(later)).toEqual([]);
  const { fields, sources } = projectLens(later, {
    sourceValues: materializeSources(byName, rows),
  })['Product.category'];
  expect(Object.keys(fields)).toEqual(['name', 'code']);
  expect(sources).toEqual({});
});

describe('options fetched under a wider lens', () => {
  const wide = materializeSources(byName, rows);

  test('never reopen a source a layer shut', () => {
    const shut = onCategory(byName, { sources: { id: false } });
    expect(projectedOptions(shut, wide)).toEqual(SHUT);
  });

  test('never come back through another path to the model', () => {
    const both: LensNarrowing = {
      parent: base,
      root: { relations: { category: {}, formerCategory: {} } },
      mapDefaults: { app: { models: { Category: { sources: { id: { label: 'name' } } } } } },
    };
    const later: LensNarrowing = {
      parent: both,
      root: { relations: { category: { omits: ['name'] } } },
    };
    const fetched = materializeSources(both, [
      { ...rows[0], formerCategory: { id: 'c9', name: 'Belts' } },
    ]);
    const optionsUnder = (lens: LensNarrowing) =>
      projectLens(lens, { by: 'model', sourceValues: fetched }).maps.app.models.Category.fields.id
        .options;
    expect(optionsUnder(both)).toEqual([
      { value: 'c1', label: 'Shoes' },
      { value: 'c9', label: 'Belts' },
    ]);
    expect(optionsUnder(later)).toEqual([{ value: 'c9', label: 'Belts' }]);
    expect(optionsUnder({ parent: later, root: { omits: ['formerCategory'] } })).toEqual([]);
  });

  test.each([
    ['category', [{ value: 'gold' }]],
    ['formerCategory', [{ value: 'basic' }]],
  ])('by model, each path adds only the values it shows (%s hides its own)', (hides, offered) => {
    const both: LensNarrowing = {
      parent: base,
      root: { relations: { category: {}, formerCategory: {} } },
      mapDefaults: { app: { models: { Category: { sources: { tier: true } } } } },
    };
    const row = { category: { tier: 'basic' }, formerCategory: { tier: 'gold' } };
    const hidden = row[hides as keyof typeof row].tier;
    const later: LensNarrowing = {
      parent: both,
      root: { relations: { [hides]: { enumOmits: { tier: [hidden] } } } },
    };
    const sourceValues = materializeSources(both, [row]);
    const { fields } = projectLens(later, { by: 'model', sourceValues }).maps.app.models.Category;
    expect(fields.tier.options).toEqual(offered);
  });

  test('keep the groups they are given on a source that declares no axis', () => {
    const options = [{ value: 'c1', label: 'Shoes', groups: ['summer'] }];
    expect(projectedOptions(byName, [{ ...wide[0], options }])).toEqual({
      byPath: options,
      byModel: options,
    });
  });

  test('never leak a hidden label or groupBy axis even on a field this lens does not source', () => {
    const unsourced = onCategory(base, { picks: ['id'] });
    const grouped = onCategory(base, {
      picks: ['id', 'name', 'tier'],
      sources: { id: { label: 'name', groupBy: 'tier' } },
    });
    const fetchedGrouped = materializeSources(grouped, rows);
    expect(fetchedGrouped[0].label).toBe('name');
    expect(fetchedGrouped[0].groupBy).toEqual(['tier']);
    // Label `name` is hidden on `unsourced`: options are dropped even though `id` has no source.
    expect(projectedOptions(unsourced, wide)).toEqual(SHUT);
    expect(projectedOptions(unsourced, fetchedGrouped)).toEqual(SHUT);

    // Label `name` is shown, `tier` is hidden: groups are stripped even with no source declared.
    const noTier = onCategory(base, { picks: ['id', 'name'] });
    expect(projectedOptions(noTier, fetchedGrouped)).toEqual({ byPath: named, byModel: named });

    // A projected-surface Lens (where omitted `tier` is absent from `model.fields`) strips groups too.
    const projectedSurface = onCategory(projectLens(noTier, { by: 'model' }), {});
    expect(projectedOptions(projectedSurface, fetchedGrouped)).toEqual({
      byPath: named,
      byModel: named,
    });
  });

  test('a nonexistent label on a hidden key reports only not_in_lens, not a spurious pair error', () => {
    expect(
      errorsOf(onCategory(base, { picks: ['code'], sources: { id: { label: 'nonExistent' } } })),
    ).toEqual([
      {
        code: 'not_in_lens',
        path: PATH,
        message: "label column 'nonExistent' not on model",
      },
    ]);
  });
});

describe('a later layer that hides a groupBy axis', () => {
  const grouped = onCategory(base, {
    picks: ['id', 'name', 'tier'],
    sources: { id: { label: 'name', groupBy: 'tier' } },
  });

  test('leaves the options ungrouped, each value once under its least label, whoever fetched them', () => {
    const later = onCategory(grouped, { omits: ['tier'] });
    const products = [
      { category: { id: 'c1', name: 'Shoes', tier: 'basic' } },
      { category: { id: 'c1', name: 'Boots', tier: 'gold' } },
      { category: { id: 'c2', name: 'Belts', tier: 'gold' } },
    ];
    const wide = materializeSources(grouped, products);
    expect(wide[0].options).toEqual([
      { value: 'c1', label: 'Shoes', groups: ['basic'] },
      { value: 'c2', label: 'Belts', groups: ['gold'] },
      { value: 'c1', label: 'Boots', groups: ['gold'] },
    ]);
    const flat = [
      { value: 'c2', label: 'Belts' },
      { value: 'c1', label: 'Boots' },
    ];
    expect(errorsOf(later)).toEqual([]);
    expect(materializeSources(later, products)[0].options).toEqual(flat);
    const [query] = toSourceQueries(later);
    expect(query.groupBy).toBeUndefined();
    const fetched = products.map(({ category }) => category);
    expect(materializeSourceQuery(query, fetched).options).toEqual(flat);
    expect(projectedOptions(later, wide)).toEqual({ byPath: flat, byModel: flat });
    // Options fetched under this lens have no groups to drop, and keep the order they came in.
    const ranked = [{ ...wide[0], options: flat.toReversed() }];
    expect(projectedOptions(later, ranked)).toEqual({
      byPath: flat.toReversed(),
      byModel: flat.toReversed(),
    });
  });
});
