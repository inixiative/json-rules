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
  validateRuleInLens,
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

describe('the layer that writes a labelled source on a path', () => {
  const sources = { id: { label: 'name' } };
  const pointer = { id: { from: 'mapDefaults' } };
  const labelledByDefault: LensNarrowing['mapDefaults'] = {
    app: { models: { Category: { sources } } },
  };

  test.each<[string, object]>([
    ['both picked', { picks: ['id', 'name'], sources }],
    ['both hidden', { picks: ['code'], sources }],
  ])('is valid with %s', (_what, category) => {
    expect(errorsOf(onCategory(base, category))).toEqual([]);
  });

  test.each<[string, LensNarrowing]>([
    ['its own label', onCategory(base, { picks: ['name'], sources })],
    [
      "the model default's",
      onCategory(
        { ...onCategory(base, {}), mapDefaults: labelledByDefault },
        { picks: ['name'], sources: pointer },
      ),
    ],
    [
      'the label its own default gives it',
      {
        ...onCategory(base, { picks: ['name'], sources: { id: true } }),
        mapDefaults: labelledByDefault,
      },
    ],
  ])('is refused for showing %s and hiding the field', (_what, lens) => {
    expect(errorsOf(lens)).toEqual([
      {
        code: 'invalid_source',
        path: PATH,
        message:
          "'id' is hidden and its label 'name' is shown, so the source offers nothing: show 'id' or hide 'name'",
      },
    ]);
  });

  test('may point at a source its parent already points at, and hide the field', () => {
    const pointed: LensNarrowing = {
      ...onCategory(base, { sources: pointer }),
      mapDefaults: labelledByDefault,
    };
    expect(errorsOf(pointed)).toEqual([]);
    expect(errorsOf(onCategory(pointed, { omits: ['id'], sources: pointer }))).toEqual([]);
  });
});

describe('a label its own layer hides: shown in the picker, compared by no rule', () => {
  // Customers sorted into segments: picked by name, stored by id.
  const crmMap: LensFieldMap = {
    models: {
      Customer: {
        fields: {
          id: text,
          tag: { kind: 'object', type: 'Tag' },
          segmentMembers: { kind: 'object', type: 'SegmentMember', isList: true },
        },
      },
      SegmentMember: {
        fields: { id: text, segment: { kind: 'object', type: 'Segment' } },
      },
      Segment: { fields: { id: text, name: text } },
      Tag: { fields: { id: text, name: text } },
    },
  };
  const crm: Lens = { maps: { app: crmMap }, mapName: 'app', model: 'Customer' };
  const pointer = { id: { from: 'mapDefaults' as const } };
  const byItsName = { sources: { id: { label: 'name' } } };
  const customers: LensNarrowing = {
    parent: crm,
    mapDefaults: { app: { models: { Segment: byItsName, Tag: byItsName } } },
    root: {
      relations: {
        tag: { picks: ['id', 'name'], sources: pointer },
        segmentMembers: {
          picks: [],
          relations: { segment: { picks: ['id'], sources: pointer } },
        },
      },
    },
  };
  const onSegment = (segment: object): LensNarrowing => ({
    parent: customers,
    root: { relations: { segmentMembers: { relations: { segment } } } },
  });
  const path = 'Customer.segmentMembers.segment';
  const pickerOf = (lens: LensNarrowing) => {
    const query = toSourceQueries(lens).find((candidate) => candidate.path === path);
    if (!query) throw new Error('no segment source');
    return { label: query.label, isShut: isMatchNothing(query.prisma?.where ?? {}) };
  };
  const bySegment = (field: string): Condition => ({
    field: 'segmentMembers',
    arrayOperator: 'any',
    condition: { field: `segment.${field}`, operator: Operator.equals, value: 's1' },
  });

  test('the picker names each segment, and a rule may store its id alone', () => {
    expect(errorsOf(customers)).toEqual([]);
    expect(pickerOf(customers)).toEqual({ label: 'name', isShut: false });
    expect(validateRuleInLens(bySegment('id'), customers).ok).toBe(true);
    expect(describeRuleSources(bySegment('id'), customers)).toMatchObject([
      { path, field: 'id', values: ['s1'] },
    ]);
    expect(validateRuleInLens(bySegment('name'), customers).ok).toBe(false);
  });

  test('a tag, whose name the same lens shows, may be compared by either', () => {
    for (const field of ['tag.id', 'tag.name'])
      expect(
        validateRuleInLens({ field, operator: Operator.equals, value: 'x' }, customers).ok,
      ).toBe(true);
  });

  const idAlone = { picks: ['id'] };
  const labelled = { ...idAlone, ...byItsName };
  const segmentOn = { relations: { segmentMembers: { relations: { segment: {} } } } };
  const defaults = (parent: Lens | LensNarrowing, models: Record<string, object>) => ({
    parent,
    mapDefaults: { app: { models } },
  });
  const onMember = (segment: object) => ({ SegmentMember: { relations: { segment } } });
  const byDefault: LensNarrowing = { ...defaults(crm, { Segment: labelled }), root: segmentOn };
  const byMember: LensNarrowing = { ...defaults(crm, onMember(labelled)), root: segmentOn };
  const byCustomer: LensNarrowing = defaults(crm, {
    Customer: { relations: { segmentMembers: { relations: { segment: labelled } } } },
  });

  // A later layer hides the name only where its parent still let it name it.
  test.each<[string, 'named' | 'shut', LensNarrowing]>([
    ['a path that says nothing', 'named', onSegment({})],
    ['a path without the name', 'named', onSegment(idAlone)],
    ['a default that omits it', 'shut', defaults(customers, { Segment: { omits: ['name'] } })],
    ['a default without it', 'shut', defaults(customers, { Segment: idAlone })],
    ['a default with it', 'named', defaults(customers, { Segment: { picks: ['id', 'name'] } })],
    ['a default under a default', 'named', defaults(byDefault, { Segment: idAlone })],
    ['a path under a default', 'named', { parent: byDefault, root: onSegment(idAlone).root }],
    ['the same relation object', 'named', defaults(byMember, onMember(idAlone))],
    ['a default under a relation object', 'shut', defaults(byMember, { Segment: idAlone })],
    ['a nearer relation object', 'shut', defaults(byCustomer, onMember(idAlone))],
  ])('below the layer that labels it, %s leaves the picker %s', (_what, picker, later) => {
    expect(errorsOf(later)).toEqual([]);
    const isShut = picker === 'shut';
    expect(pickerOf(later)).toEqual({ label: isShut ? undefined : 'name', isShut });
    expect(describeRuleSources(bySegment('id'), later)).toMatchObject([{ values: ['s1'] }]);
  });

  test('a later layer that hides nothing more keeps the options fetched above it', () => {
    const options = [{ value: 's1', label: 'Regulars' }];
    const sourceValues: SourceValues[] = [
      { path, mapName: 'app', model: 'Segment', field: 'id', label: 'name', options },
    ];
    const { fields } = projectLens(onSegment(idAlone), { sourceValues })[path];
    expect(fields.id.options).toEqual(options);
  });

  test('a layer that hides the name another hid above it may not label by it', () => {
    const above = { ...customers, mapDefaults: undefined, root: segmentOn };
    const hidden: LensNarrowing = { parent: above, root: onSegment(idAlone).root };
    expect(errorsOf({ parent: hidden, root: onSegment(labelled).root })).toMatchObject([
      { code: 'invalid_source' },
    ]);
  });

  test('a later `omits` of the name, refused by the check, still shuts it read unchecked', () => {
    const unchecked = onSegment({ omits: ['name'] });
    expect(errorsOf(unchecked)).toMatchObject([{ code: 'not_visible' }]);
    expect(pickerOf(unchecked)).toEqual({ label: undefined, isShut: true });
  });
});

test("a model default's source is valid, and offers nothing, where a path shows only its label", () => {
  // An invitation email prints who sent it, under defaults that source every organization by id.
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
  const email: LensNarrowing = {
    parent: invitation,
    root: { picks: ['id'], relations: { sourceOrganization: { picks: ['name'] } } },
    mapDefaults: { app: { models: { Organization: { sources: { id: { label: 'name' } } } } } },
  };
  expect(errorsOf(email)).toEqual([]);
  expect(Object.keys(projectLens(email)['Inquiry.sourceOrganization'].fields)).toEqual(['name']);
  expect(toLensSelect(email).select).toMatchObject({
    sourceOrganization: { select: { name: true } },
  });
  expect(toSourceQueries(email)).toEqual([]);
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
