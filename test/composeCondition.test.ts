import { describe, expect, test } from 'bun:test';
import {
  andCondition,
  type Condition,
  ConditionShape,
  check,
  conditionShape,
  mapCondition,
  Operator,
  orCondition,
} from '../index';

const eq = (field: string, value: string | boolean): Condition => ({
  field,
  operator: Operator.equals,
  value,
});

describe('andCondition / orCondition', () => {
  test('folds identity and absorbing booleans, including empty groups', () => {
    const a = eq('visibility', 'public');
    const b = eq('archived', false);

    expect(andCondition([])).toBe(true);
    expect(andCondition([true, true])).toBe(true);
    expect(andCondition([a, true])).toEqual(a);
    expect(andCondition([a, false, b])).toBe(false);
    expect(andCondition([a, { all: [] }])).toEqual(a);
    expect(andCondition([a, { any: [] }])).toBe(false);

    expect(orCondition([])).toBe(false);
    expect(orCondition([false, false])).toBe(false);
    expect(orCondition([a, false])).toEqual(a);
    expect(orCondition([a, true, b])).toBe(true);
    expect(orCondition([a, { any: [] }])).toEqual(a);
    expect(orCondition([a, { all: [] }])).toBe(true);
  });

  test('refuses an absent condition instead of guessing what it means', () => {
    const a = eq('a', '1');
    for (const absent of [null, undefined] as unknown as Condition[]) {
      const message = `condition 1 is ${absent}; pass true or false`;
      expect(() => andCondition([a, absent])).toThrow(`andCondition: ${message}`);
      expect(() => orCondition([a, absent])).toThrow(`orCondition: ${message}`);
      expect(() => andCondition([absent])).toThrow('condition 0 is');
      expect(() => andCondition([false, absent])).toThrow(message);
      expect(() => orCondition([true, absent])).toThrow(message);
      expect(() => andCondition([a, { all: [a, absent] }])).toThrow(message);
      expect(() => orCondition([a, { any: [a, absent] }])).toThrow(message);
    }
  });

  test('flattens plain nested groups of the same kind and preserves custom error groups', () => {
    const a = eq('a', '1');
    const b = eq('b', '2');
    const c = eq('c', '3');

    expect(andCondition([a, { all: [b, { all: [c] }] }])).toEqual({ all: [a, b, c] });
    expect(orCondition([a, { any: [b, { any: [c] }] }])).toEqual({ any: [a, b, c] });
    expect(andCondition([{ all: [a, false] }])).toBe(false);
    expect(orCondition([{ any: [a, true] }])).toBe(true);

    const withError: Condition = { all: [b, c], error: 'must hold together' };
    expect(andCondition([a, withError])).toEqual({ all: [a, withError] });

    const anyWithError: Condition = { any: [b, c], error: 'pick one' };
    expect(orCondition([a, anyWithError])).toEqual({ any: [a, anyWithError] });

    const nonEnumError = Object.defineProperty({ all: [b, c] }, 'error', {
      value: 'hidden error',
      enumerable: false,
    }) as Condition;
    expect(andCondition([a, nonEnumError])).toEqual({ all: [a, nonEnumError] });
  });

  test('never collides sparse arrays, non-plain objects, symbols, or non-enumerable properties', () => {
    const emptyArr: Condition = { field: 'a', operator: Operator.equals, value: [] };
    const sparseArr: Condition = { field: 'a', operator: Operator.equals, value: new Array(1) };
    expect(andCondition([emptyArr, sparseArr])).toEqual({ all: [emptyArr, sparseArr] });

    const set1 = {
      field: 'a',
      operator: Operator.equals,
      value: new Set([1]),
    } as unknown as Condition;
    const set2 = {
      field: 'a',
      operator: Operator.equals,
      value: new Set([2]),
    } as unknown as Condition;
    expect(andCondition([set1, set2])).toEqual({ all: [set1, set2] });

    const s1 = Symbol('x');
    const s2 = Symbol('x');
    const sym1 = { field: 'a', operator: Operator.equals, value: s1 } as unknown as Condition;
    const sym2 = { field: 'a', operator: Operator.equals, value: s2 } as unknown as Condition;
    expect(andCondition([sym1, sym2])).toEqual({ all: [sym1, sym2] });

    const nonEnum = Object.defineProperty(
      { field: 'a', operator: Operator.equals, value: 'foo' },
      'caseInsensitive',
      { value: true, enumerable: false },
    ) as Condition;
    const plain: Condition = { field: 'a', operator: Operator.equals, value: 'foo' };
    expect(andCondition([nonEnum, plain])).toEqual({ all: [nonEnum, plain] });

    const nullProtoChild = Object.create(Object.create(null));
    const nullProtoArm: Condition = {
      field: 'a',
      operator: Operator.equals,
      value: nullProtoChild,
    };
    expect(andCondition([nullProtoArm])).toBe(nullProtoArm);
  });

  test('deduplicates structurally identical arms regardless of key order while preserving first-seen order', () => {
    const a1 = { field: 'visibility', operator: Operator.equals, value: 'public' } as Condition;
    const a2 = { value: 'public', operator: Operator.equals, field: 'visibility' } as Condition;
    const b = eq('status', 'open');

    expect(andCondition([a1, b, a2])).toEqual({ all: [a1, b] });
    expect(orCondition([a1, a2])).toEqual(a1);
    expect(andCondition([{ all: [a1, a2] }])).toEqual(a1);
  });

  test('distinguishes Date literals from ISO strings during deduplication', () => {
    const iso = '2026-12-14T00:00:00.000Z';
    const asDate: Condition = {
      field: 'createdAt',
      operator: Operator.equals,
      value: new Date(iso),
    };
    const asString: Condition = { field: 'createdAt', operator: Operator.equals, value: iso };

    expect(andCondition([asDate, asString])).toEqual({ all: [asDate, asString] });
    expect(
      andCondition([
        asDate,
        { field: 'createdAt', operator: Operator.equals, value: new Date(iso) },
      ]),
    ).toEqual(asDate);
  });

  test('preserves check() parity across folded combinations', () => {
    const a = eq('a', '1');
    const b = eq('b', '2');
    const c = eq('c', '3');
    const rows = [
      { a: '1', b: '2', c: '3' },
      { a: '1', b: '0', c: '3' },
      { a: '0', b: '2', c: '0' },
      { a: '0', b: '0', c: '0' },
    ];
    const pairs: [Condition, Condition][] = [
      [{ all: [a, true, { all: [b, a] }] }, andCondition([a, true, { all: [b, a] }])],
      [{ any: [a, false, { any: [b, a, c] }] }, orCondition([a, false, { any: [b, a, c] }])],
      [{ all: [a, { any: [] }] }, andCondition([a, { any: [] }])],
      [{ any: [a, { all: [] }] }, orCondition([a, { all: [] }])],
    ];
    for (const [raw, folded] of pairs) {
      for (const row of rows) {
        expect(check(folded, row) === true).toBe(check(raw, row) === true);
      }
    }
  });
});

describe('conditionShape and mapCondition', () => {
  test('conditionShape classifies each node kind and rejects non-objects or ambiguous nodes', () => {
    expect(conditionShape({ all: [] })).toBe(ConditionShape.all);
    expect(conditionShape({ any: [] })).toBe(ConditionShape.any);
    expect(conditionShape(eq('a', '1'))).toBe(ConditionShape.field);
    expect(conditionShape({ if: true, then: true })).toBe(ConditionShape.if);
    expect(conditionShape({ field: 'tags', arrayOperator: 'any', condition: true })).toBe(
      ConditionShape.array,
    );
    expect(conditionShape(true)).toBeNull();
    expect(conditionShape(null)).toBeNull();
    expect(conditionShape({ all: [], any: [] })).toBeNull();
  });

  test('mapCondition rewrites leaves and folds logical nodes post-order without mutating input', () => {
    const original: Condition = {
      any: [
        { all: [eq('status', 'open'), true] },
        { all: [eq('status', 'open'), eq('status', 'open')] },
      ],
    };
    const snapshot = structuredClone(original);

    const rewritten = mapCondition(original, {
      rewrite: (node) =>
        conditionShape(node) === ConditionShape.field
          ? { ...node, caseInsensitive: false, fuzzy: false }
          : node,
      after: (node) => {
        const shape = conditionShape(node);
        if (shape === ConditionShape.all) return andCondition(node.all as Condition[]);
        if (shape === ConditionShape.any) return orCondition(node.any as Condition[]);
        return node as Condition;
      },
    });

    expect(original).toEqual(snapshot);
    expect(rewritten).toEqual({
      field: 'status',
      operator: Operator.equals,
      value: 'open',
      caseInsensitive: false,
      fuzzy: false,
    });
  });

  test('mapCondition passes the original uncloned node to rewrite so non-enumerable keys stay visible', () => {
    const leaf = Object.defineProperty(
      { field: 'status', operator: Operator.equals, value: 'open' },
      'coerceType',
      {
        value: 'String',
        enumerable: false,
      },
    );
    const seen: string[] = [];
    mapCondition(leaf, {
      rewrite: (node, _scope, original) => {
        seen.push(...Object.getOwnPropertyNames(original));
        return node;
      },
    });
    expect(seen).toContain('coerceType');
  });

  test('mapCondition never discards a rewrite when original has a non-enumerable property', () => {
    const withHiddenError = Object.defineProperty(
      { field: 'isPublic', operator: Operator.equals, value: true },
      'error',
      { value: 'leaked', enumerable: false },
    ) as Condition;
    const cleaned = mapCondition(withHiddenError, {
      rewrite: () => ({ field: 'isPublic', operator: Operator.equals, value: true }),
    });
    expect(cleaned).not.toBe(withHiddenError);
    expect('error' in (cleaned as object)).toBe(false);
  });
});
