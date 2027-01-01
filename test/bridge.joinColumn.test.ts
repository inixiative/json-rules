import { describe, expect, test } from 'bun:test';
import {
  ArrayOperator,
  type Bridge,
  type Condition,
  check,
  conditionForRootRowsWithRelatedRows,
  createLens,
  describeRule,
  indexBridges,
  type LensFieldMap,
  type LensNarrowing,
  Operator,
  recordWithBridgeData,
  stitchFieldMaps,
  toPrisma,
  toSourceQueries,
  toSql,
  validateNarrowing,
  validateRuleInLens,
} from '../index';

const s = { kind: 'scalar', type: 'String' } as const;
const app: LensFieldMap = {
  models: {
    Order: {
      fields: {
        id: s,
        tagIds: { ...s, isList: true },
        badgeIds: { kind: 'scalar', type: 'Json', annotations: { jsonArray: { type: 'String' } } },
        meta: { kind: 'scalar', type: 'Json' },
        addressId: s,
        address: {
          kind: 'object',
          type: 'Address',
          fromFields: ['addressId'],
          toFields: ['id'],
        },
        lines: { kind: 'object', type: 'Line', isList: true },
      },
    },
    Address: { fields: { id: s, countryId: s, regionIds: { ...s, isList: true } } },
    Line: { fields: { id: s, orderId: s, productId: s } },
  },
};
const crm: LensFieldMap = {
  models: { Row: { fields: { id: s, name: s, code: { ...s, isList: true } } } },
};
const joinedOn = (on: string, cardinality: Bridge['cardinality'] = 'oneToMany'): Bridge => ({
  endpoints: [
    { fieldMap: 'crm', model: 'Row', on: 'id' },
    { fieldMap: 'app', model: 'Order', on },
  ],
  cardinality,
});
const lensOn = (on: string): LensNarrowing => ({
  parent: createLens({
    maps: { app, crm },
    bridges: [joinedOn(on)],
    mapName: 'app',
    model: 'Order',
  }),
  root: { relations: { 'crm:Row': {}, address: {} } },
});
const isNamed = (value: string): Condition => ({ field: 'name', operator: Operator.equals, value });
const anyNamed = (value: string): Condition => ({
  field: 'crm:Row',
  arrayOperator: ArrayOperator.any,
  condition: isNamed(value),
});
const oneNamed = (value: string): Condition => ({
  field: 'crm:Row.name',
  operator: Operator.equals,
  value,
});
const rows = [
  { id: '1', name: 'one' },
  { id: '2', name: 'two' },
];
const fill = (on: string, order: Record<string, unknown>) =>
  recordWithBridgeData({ maps: { app, crm }, bridges: [joinedOn(on)] }, 'app:Order', order, {
    'crm:Row': rows,
  });

describe('a bridge joined on a list of keys', () => {
  for (const on of ['tagIds', 'badgeIds', 'address.regionIds'])
    test(`${on}: the row reads a list, and the far row one`, () => {
      const { maps } = stitchFieldMaps({ maps: { app, crm }, bridges: [joinedOn(on)] });
      expect(maps.app.models.Order.fields['crm:Row'].isList).toBe(true);
      expect(maps.crm.models.Row.fields['app:Order'].isList).toBe(true);
      expect(validateNarrowing(lensOn(on)).errors).toEqual([]);
      expect(validateRuleInLens(anyNamed('one'), lensOn(on)).errors).toEqual([]);
      expect(validateRuleInLens(oneNamed('one'), lensOn(on)).ok).toBe(false);
    });

  test('joins the row of each key once, and none for a key with no row', () => {
    const order = fill('tagIds', { id: 'o', tagIds: ['2', '1', '2', 'gone', null] });
    expect(order['crm:Row']).toEqual([rows[1], rows[0]]);
    expect(check(anyNamed('one'), order)).toBe(true);
    expect(check(anyNamed('three'), order)).not.toBe(true);
    expect(fill('tagIds', { id: 'o', tagIds: [] })['crm:Row']).toEqual([]);
    expect(fill('tagIds', { id: 'o', tagIds: [['1']] })['crm:Row']).toEqual([]);
    expect(fill('tagIds', { id: 'o', tagIds: null })).not.toHaveProperty('crm:Row');
  });

  test('the far row reads each row that holds its key', () => {
    const set = { maps: { app, crm }, bridges: [joinedOn('tagIds')] };
    const orders = [
      { id: 'a', tagIds: ['1', '2', '1'] },
      { id: 'b', tagIds: ['2'] },
      { id: 'c', tagIds: null },
    ];
    const idsFor = (row: Record<string, unknown>) =>
      (
        recordWithBridgeData(set, 'crm:Row', row, { 'app:Order': orders })['app:Order'] as
          | { id: string }[]
          | undefined
      )?.map(({ id }) => id);
    expect(idsFor(rows[0])).toEqual(['a']);
    expect(idsFor(rows[1])).toEqual(['a', 'b']);
  });

  test('only the many side of a oneToMany can hold one', () => {
    const stitch = (bridge: Bridge) => () =>
      stitchFieldMaps({ maps: { app, crm }, bridges: [bridge] });
    const message = 'joins on a list of keys';
    expect(stitch(joinedOn('tagIds', 'oneToOne'))).toThrow(message);
    const [one, many] = joinedOn('tagIds').endpoints;
    expect(stitch({ endpoints: [many, one], cardinality: 'oneToMany' } as Bridge)).toThrow(message);
    expect(
      stitch({
        endpoints: [{ ...one, on: 'code' }, many],
        cardinality: 'oneToOne',
      } as Bridge),
    ).toThrow(message);
  });
});

describe('a bridge joined on a column below the model', () => {
  test('the row reads one', () => {
    expect(validateRuleInLens(oneNamed('one'), lensOn('address.countryId')).errors).toEqual([]);
    expect(validateRuleInLens(anyNamed('one'), lensOn('address.countryId')).ok).toBe(false);
    const order = fill('address.countryId', { id: 'o', address: { id: 'x', countryId: '2' } });
    expect(order['crm:Row']).toEqual(rows[1]);
    expect(fill('address.countryId', { id: 'o', address: null })).not.toHaveProperty('crm:Row');
  });

  test('the far row reads each row whose path holds its key', () => {
    const dictionary = indexBridges(
      { maps: { app, crm }, bridges: [joinedOn('address.countryId')] },
      { 'app:Order': [{ id: 'a', address: { countryId: '1' } }, { id: 'b' }] },
    );
    expect(dictionary.app.Order['address.countryId']).toEqual({
      '1': [{ id: 'a', address: { countryId: '1' } }],
    });
  });

  test('a column with a dot in its name is quoted, as in a rule', () => {
    const set = {
      maps: { app: { models: { Order: { fields: { 'row.id': s } } } }, crm },
      bridges: [joinedOn('["row.id"]')],
    };
    expect(stitchFieldMaps(set).maps.app.models.Order.fields['crm:Row'].isList).toBe(false);
    const order = recordWithBridgeData(set, 'app:Order', { 'row.id': '2' }, { 'crm:Row': rows });
    expect(order['crm:Row']).toEqual(rows[1]);
  });

  test('refuses a path that ends on no column, or that crosses a list', () => {
    for (const on of ['address', 'address.nope', 'nope.id', 'lines.productId', 'id.x'])
      expect(() => lensOn(on)).toThrow(`endpoint 'app:Order' has no field '${on}' for join`);
  });
});

describe('a bridge joined on a value in a Json column', () => {
  test('the row reads one, and the far row each that holds its key', () => {
    for (const on of ['meta.row.id', 'meta.rows[0].id', 'badgeIds[0]']) {
      const { maps } = stitchFieldMaps({ maps: { app, crm }, bridges: [joinedOn(on)] });
      expect(maps.app.models.Order.fields['crm:Row'].isList).toBe(false);
      expect(validateRuleInLens(oneNamed('two'), lensOn(on)).errors).toEqual([]);
      const order = { id: 'o', meta: { row: { id: '2' }, rows: [{ id: '2' }] }, badgeIds: ['2'] };
      expect(fill(on, order)['crm:Row']).toEqual(rows[1]);
      const set = { maps: { app, crm }, bridges: [joinedOn(on)] };
      const far = recordWithBridgeData(set, 'crm:Row', rows[1], { 'app:Order': [order] });
      expect(far['app:Order']).toEqual([order]);
    }
    expect(fill('meta.row.id', { id: 'o', meta: null })).not.toHaveProperty('crm:Row');
  });
});

describe('what else reads the join column', () => {
  const root = (on: string) => conditionForRootRowsWithRelatedRows(lensOn(on), 'crm:Row', rows);

  test('the rows that join a changed row are found by any key of a list', () => {
    const condition = root('tagIds');
    expect(condition).toEqual({
      any: ['1', '2'].map((value) => ({
        field: 'tagIds',
        operator: Operator.contains,
        value,
        caseInsensitive: false,
      })),
    });
    const holds = (tagIds: string[]) => check(condition as Condition, { tagIds }) === true;
    expect([['0', '2'], ['0', '12'], []].map(holds)).toEqual([true, false, false]);
  });

  test('and by a key below the model', () => {
    expect(root('address.countryId')).toEqual({
      field: 'address.countryId',
      operator: Operator.in,
      value: ['1', '2'],
      caseInsensitive: false,
    });
  });

  test('and by a key in a Json column', () => {
    const condition = root('meta.row.id') as Condition;
    expect(condition).toMatchObject({ field: 'meta.row.id', operator: Operator.in });
    expect(check(condition, { meta: { row: { id: '2' } } })).toBe(true);
    expect(check(condition, { meta: { row: { id: '3' } } })).not.toBe(true);
  });

  test('both compile', () => {
    for (const on of [
      'meta.row.id',
      'tagIds',
      'badgeIds',
      'address.countryId',
      'address.regionIds',
    ]) {
      const condition = root(on) as Condition;
      const options = { map: app, mapName: 'app', model: 'Order' };
      expect(() => toPrisma(condition, options)).not.toThrow();
      expect(() => toSql(condition, options)).not.toThrow();
    }
  });

  test('a rule across the bridge visits the models that the join column is below', () => {
    const visits = (on: string) =>
      describeRule(on.endsWith('Ids') ? anyNamed('one') : oneNamed('one'), lensOn(on)).modelVisits;
    expect(visits('tagIds')).toEqual([
      { mapName: 'app', model: 'Order', path: '' },
      { mapName: 'crm', model: 'Row', path: 'crm:Row' },
    ]);
    expect(visits('address.countryId')).toEqual([
      { mapName: 'app', model: 'Order', path: '' },
      { mapName: 'app', model: 'Address', path: 'address' },
      { mapName: 'crm', model: 'Row', path: 'crm:Row' },
    ]);
  });

  test('a source read across the bridge fetches the join column', () => {
    const [query] = toSourceQueries(
      {
        ...lensOn('address.countryId'),
        root: { relations: { 'crm:Row': {}, address: {} }, sources: { id: oneNamed('one') } },
      },
      { target: 'toPrisma' } as never,
    );
    expect(JSON.stringify(query)).toContain('countryId');
  });

  test('and the Json column whole when it is inside one', () => {
    const [query] = toSourceQueries(
      {
        ...lensOn('meta.row.id'),
        root: { relations: { 'crm:Row': {} }, sources: { id: oneNamed('one') } },
      },
      { target: 'toPrisma' } as never,
    );
    expect(query.prisma.select).toEqual({ id: true, meta: true });
  });
});
