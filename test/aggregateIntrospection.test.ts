import { describe, expect, test } from 'bun:test';
import {
  ALL_KINDS,
  ArrayOperator,
  aggregateModesForKind,
  aggregateResultType,
  check,
  createLens,
  FieldKind,
  inferValueType,
  type LensFieldMap,
  Operator,
  picksOne,
  VALUE_AGGREGATE_MODES,
  type ValueAggregateMode,
  validateRule,
  validateRuleInLens,
} from '../index';

const map: LensFieldMap = {
  models: {
    User: {
      fields: {
        id: { kind: 'scalar', type: 'String', isRequired: true },
        orders: {
          kind: 'object',
          type: 'Order',
          isList: true,
          relationName: 'UserOrders',
        },
        scores: { kind: 'scalar', type: 'Int', isList: true },
        tags: { kind: 'scalar', type: 'String', isList: true },
      },
    },
    Order: {
      fields: {
        id: { kind: 'scalar', type: 'String', isRequired: true },
        userId: { kind: 'scalar', type: 'String', isRequired: true },
        user: {
          kind: 'object',
          type: 'User',
          isList: false,
          relationName: 'UserOrders',
          fromFields: ['userId'],
          toFields: ['id'],
        },
        whole: { kind: 'scalar', type: 'Int' },
        big: { kind: 'scalar', type: 'BigInt' },
        exact: { kind: 'scalar', type: 'Decimal' },
        real: { kind: 'scalar', type: 'Float' },
        label: { kind: 'scalar', type: 'String' },
        createdAt: { kind: 'scalar', type: 'DateTime' },
        active: { kind: 'scalar', type: 'Boolean' },
        status: { kind: 'enum', type: 'OrderStatus', values: ['open', 'paid'] },
        metadata: { kind: 'scalar', type: 'Json' },
        itemScores: { kind: 'scalar', type: 'Int', isList: true },
      },
    },
  },
};

const lens = {
  parent: createLens({ maps: { app: map }, mapName: 'app', model: 'User' }),
  root: { relations: { orders: {} } },
};

describe('picksOne', () => {
  test('true only when take is 1', () => {
    expect(picksOne({ take: 1 })).toBe(true);
    expect(picksOne({ take: 2 })).toBe(false);
    expect(picksOne({ take: 0 })).toBe(false);
    expect(picksOne({})).toBe(false);
  });
});

describe('aggregateResultType', () => {
  const columns: Record<string, FieldKind> = {
    whole: FieldKind.Int,
    big: FieldKind.BigInt,
    exact: FieldKind.Decimal,
    real: FieldKind.Float,
    label: FieldKind.String,
    createdAt: FieldKind.DateTime,
    active: FieldKind.Boolean,
    status: FieldKind.Enum,
    metadata: FieldKind.Json,
  };

  test('agrees with inferValueType across every mode, column kind, coerceType and window', () => {
    const coercions: (FieldKind | undefined)[] = [undefined, ...ALL_KINDS];
    for (const mode of VALUE_AGGREGATE_MODES) {
      for (const [column, kind] of Object.entries(columns)) {
        for (const coerceType of coercions) {
          for (const take of [undefined, 1, 3]) {
            if (mode === 'count' && (coerceType !== undefined || take !== undefined)) continue;
            const expr = {
              field: 'orders',
              aggregate: mode === 'count' ? { mode } : { mode, field: column },
              ...(coerceType !== undefined ? { coerceType } : {}),
              ...(take !== undefined ? { take } : {}),
            };
            const expected = aggregateResultType(mode, kind, { coerceType, take });
            let inferred: ReturnType<typeof inferValueType> | null = null;
            try {
              inferred = inferValueType(expr as never, lens);
            } catch {
              inferred = null;
            }
            expect([mode, column, coerceType, take, expected]).toEqual([
              mode,
              column,
              coerceType,
              take,
              inferred,
            ]);
          }
        }
      }
    }
  });

  test('sum and avg over Json return Float and evaluate in check()', () => {
    expect(aggregateResultType('sum', FieldKind.Json)).toEqual({
      kind: 'Float',
      isList: false,
      nullable: false,
    });
    expect(aggregateResultType('avg', FieldKind.Json)).toEqual({
      kind: 'Float',
      isList: false,
      nullable: true,
    });
    expect(aggregateResultType('sum', FieldKind.Json, { coerceType: FieldKind.Decimal })).toEqual({
      kind: 'Decimal',
      isList: false,
      nullable: false,
    });
    expect(
      inferValueType({ field: 'orders', aggregate: { mode: 'sum', field: 'metadata' } }, lens),
    ).toEqual({ kind: 'Float', isList: false, nullable: false });
    expect(
      inferValueType({ field: 'orders', aggregate: { mode: 'avg', field: 'metadata' } }, lens),
    ).toEqual({ kind: 'Float', isList: false, nullable: true });
    expect(
      check(
        {
          field: 'orders',
          aggregate: { mode: 'sum', field: 'metadata' },
          operator: Operator.equals,
          value: 5,
        },
        { orders: [{ metadata: 2 }, { metadata: 3 }] },
      ),
    ).toBe(true);
    expect(
      check(
        {
          field: 'orders',
          aggregate: { mode: 'avg', field: 'metadata' },
          operator: Operator.equals,
          value: 2.5,
        },
        { orders: [{ metadata: 2 }, { metadata: 3 }] },
      ),
    ).toBe(true);
  });

  test('rejects invalid runtime inputs, coerceType on count, and Json coerceType on sum/avg', () => {
    expect(aggregateResultType('sum', FieldKind.Json, { coerceType: FieldKind.Json })).toBeNull();
    expect(aggregateResultType('avg', FieldKind.Json, { coerceType: FieldKind.Json })).toBeNull();
    expect(
      aggregateResultType('count', FieldKind.Int, { coerceType: FieldKind.String }),
    ).toBeNull();
    expect(aggregateResultType('median' as never, FieldKind.Int)).toBeNull();
    expect(aggregateResultType('sum', 'Bogus' as never)).toBeNull();
    expect(aggregateResultType('sum', FieldKind.Int, { coerceType: 'Bogus' as never })).toBeNull();
  });

  test('returns null when itemKind is missing for non-count/non-pick modes', () => {
    for (const mode of ['sum', 'avg', 'min', 'max', 'distinct'] as ValueAggregateMode[]) {
      expect(aggregateResultType(mode, undefined)).toBeNull();
      expect(aggregateResultType(mode, null)).toBeNull();
    }
    expect(aggregateResultType('count', undefined)).toEqual({
      kind: 'Int',
      isList: false,
      nullable: false,
    });
    expect(aggregateResultType('pick', undefined, { take: 1 })).toEqual({
      kind: null,
      isList: false,
      nullable: true,
    });
    expect(aggregateResultType('pick', undefined, { take: 3 })).toEqual({
      kind: null,
      isList: true,
      nullable: false,
    });
  });
});

describe('aggregate kind validation consistency', () => {
  test('validateRule and validateRuleInLens refuse sum/avg over non-numeric non-Json columns without coerceType', () => {
    for (const mode of ['sum', 'avg'] as const) {
      for (const nonNumericColumn of ['label', 'active', 'status', 'createdAt']) {
        const rule = {
          field: 'orders',
          aggregate: { mode, field: nonNumericColumn },
          operator: Operator.greaterThan,
          value: 1,
        } as const;
        expect(validateRule(rule, { map, model: 'User' }).errors.map((e) => e.code)).toEqual([
          'aggregate_kind_mismatch',
        ]);
        expect(validateRuleInLens(rule, lens).errors.map((e) => e.code)).toEqual([
          'aggregate_kind_mismatch',
        ]);
      }

      // Scalar String[] list without coerceType is refused; numeric Int[] passes.
      const stringListRule = {
        field: 'tags',
        aggregate: { mode },
        operator: Operator.greaterThan,
        value: 1,
      } as const;
      expect(
        validateRule(stringListRule, { map, model: 'User' }).errors.map((e) => e.code),
      ).toEqual(['aggregate_kind_mismatch']);
      expect(validateRuleInLens(stringListRule, lens).errors.map((e) => e.code)).toEqual([
        'aggregate_kind_mismatch',
      ]);

      const intListRule = {
        field: 'scores',
        aggregate: { mode },
        operator: Operator.greaterThan,
        value: 1,
      } as const;
      expect(validateRule(intListRule, { map, model: 'User' }).ok).toBe(true);
      expect(validateRuleInLens(intListRule, lens).ok).toBe(true);

      // Json is accepted by check() and validateRuleInLens. toPrisma refuses the column, toSql the relation.
      const jsonRule = {
        field: 'orders',
        aggregate: { mode, field: 'metadata' },
        operator: Operator.greaterThan,
        value: 1,
      } as const;
      expect(validateRule(jsonRule, { map, model: 'User' }).ok).toBe(true);
      expect(
        validateRule(jsonRule, { map, model: 'User', target: 'toSql' }).errors.map((e) => e.code),
      ).toEqual(['unsupported_sql_aggregate_field']);
      expect(validateRuleInLens(jsonRule, lens).ok).toBe(true);
      expect(
        validateRule(jsonRule, { map, model: 'User', target: 'toPrisma' }).errors.map(
          (e) => e.code,
        ),
      ).toEqual(['unsupported_prisma_aggregate_field']);

      // String with numeric coerceType passes check() and validateRuleInLens.
      const coercedRule = {
        field: 'orders',
        aggregate: { mode, field: 'label' },
        coerceType: FieldKind.Float,
        operator: Operator.greaterThan,
        value: 1,
      } as const;
      expect(validateRule(coercedRule, { map, model: 'User' }).ok).toBe(true);
      expect(validateRuleInLens(coercedRule, lens).ok).toBe(true);
    }

    expect(aggregateModesForKind(FieldKind.Json, { comparable: true })).toEqual([
      'sum',
      'avg',
      'pick',
    ]);
    expect(aggregateModesForKind(FieldKind.Json, { comparable: true, compiled: true })).toEqual([]);
  });

  test('validateRule and validateRuleInLens enforce coerceType, list columns, scalar-list fields, and scoped refs', () => {
    // Bad coerceType in validateRule and validateRuleInLens: Boolean -> Float (coerce_kind_mismatch),
    // String -> String and Json -> Json (aggregate_kind_mismatch).
    for (const [rule, expectedCode] of [
      [
        {
          field: 'orders',
          aggregate: { mode: 'sum', field: 'active' },
          coerceType: FieldKind.Float,
          operator: Operator.greaterThan,
          value: 1,
        },
        'coerce_kind_mismatch',
      ],
      [
        {
          field: 'orders',
          aggregate: { mode: 'sum', field: 'label' },
          coerceType: FieldKind.String,
          operator: Operator.greaterThan,
          value: 1,
        },
        'aggregate_kind_mismatch',
      ],
      [
        {
          field: 'orders',
          aggregate: { mode: 'avg', field: 'metadata' },
          coerceType: FieldKind.Json,
          operator: Operator.greaterThan,
          value: 1,
        },
        'aggregate_kind_mismatch',
      ],
    ] as const) {
      expect(validateRule(rule, { map, model: 'User' }).errors.map((e) => e.code)).toEqual([
        expectedCode,
      ]);
      expect(validateRuleInLens(rule, lens).errors.map((e) => e.code)).toEqual([expectedCode]);
    }

    // Related-model list column is refused in both validateRule and validateRuleInLens.
    const nestedListRule = {
      field: 'orders',
      aggregate: { mode: 'sum', field: 'itemScores' },
      operator: Operator.greaterThan,
      value: 1,
    } as const;
    expect(validateRule(nestedListRule, { map, model: 'User' }).errors.map((e) => e.code)).toEqual([
      'invalid_aggregate_field',
    ]);
    expect(validateRuleInLens(nestedListRule, lens).errors.map((e) => e.code)).toEqual([
      'invalid_aggregate_field',
    ]);

    // Scalar list with an aggregate.field must not fall back to a parent-model column.
    const scalarListWithField = {
      field: 'tags',
      aggregate: { mode: 'sum', field: 'scores' },
      operator: Operator.greaterThan,
      value: 1,
    } as const;
    expect(validateRuleInLens(scalarListWithField, lens).ok).toBe(false);

    // Scoped refs ($.tags, $.orders, $$.tags inside a nested array predicate) are validated.
    expect(
      validateRule(
        {
          field: '$.tags',
          aggregate: { mode: 'sum' },
          operator: Operator.greaterThan,
          value: 1,
        },
        { map, model: 'User' },
      ).errors.map((e) => e.code),
    ).toEqual(['aggregate_kind_mismatch']);

    expect(
      validateRule(
        {
          field: '$.orders',
          aggregate: { mode: 'sum', field: 'label' },
          operator: Operator.greaterThan,
          value: 1,
        },
        { map, model: 'User' },
      ).errors.map((e) => e.code),
    ).toEqual(['aggregate_kind_mismatch']);

    expect(
      validateRule(
        {
          field: 'orders',
          arrayOperator: ArrayOperator.any,
          condition: {
            field: '$$.tags',
            aggregate: { mode: 'sum' },
            operator: Operator.greaterThan,
            value: 1,
          },
        },
        { map, model: 'User' },
      ).errors.map((e) => e.code),
    ).toEqual(['aggregate_kind_mismatch']);
  });
});
