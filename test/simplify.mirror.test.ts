import { describe, expect, test } from 'bun:test';
import { type Condition, check, simplifyCondition } from '../index';
import { mulberry32 } from './fuzz/mulberry32';

const simplify = (condition: unknown) => simplifyCondition(condition as Condition) as unknown;
const compare = (field: string, operator: string, path: string, rest: object = {}) => ({
  field,
  operator,
  path,
  coerceType: 'Int',
  ...rest,
});
const below = compare('used', 'lessThan', 'limit');
const above = compare('limit', 'greaterThan', 'used');
const other = { field: 'status', operator: 'equals', value: 'open' };

describe('simplifyCondition: a comparison and the same one turned round', () => {
  test('are one arm, and the first one is kept', () => {
    expect(simplify({ all: [below, above] })).toEqual(below);
    expect(simplify({ any: [above, below] })).toEqual(above);
    for (const [operator, mirrored] of [
      ['equals', 'equals'],
      ['notEquals', 'notEquals'],
      ['lessThanEquals', 'greaterThanEquals'],
    ] as const) {
      const first = compare('a', operator, 'b');
      expect(simplify({ all: [first, compare('b', mirrored, 'a')] })).toEqual(first);
    }
    const early = { field: 'start', dateOperator: 'before', path: 'end' };
    const late = { field: 'end', dateOperator: 'after', path: 'start' };
    expect(simplify({ all: [early, late] })).toEqual(early);
  });

  test('are one in the other passes too', () => {
    expect(simplify({ all: [below, { any: [above, other] }] })).toEqual(below);
    expect(simplify({ if: other, then: below, else: above })).toEqual(below);
    const isNew = { ...other, field: 'age' };
    const isOld = { ...other, field: 'kind' };
    expect(simplify({ any: [{ all: [below, isNew] }, { all: [above, isOld] }] })).toEqual({
      all: [below, { any: [isNew, isOld] }],
    });
    expect(simplify({ all: [{ any: [below, isNew] }, { any: [above, isNew] }, isOld] })).toEqual({
      all: [{ any: [below, isNew] }, isOld],
    });
  });

  test('stay two when they do not say the same', () => {
    for (const second of [
      compare('limit', 'lessThan', 'used'),
      compare('limit', 'greaterThanEquals', 'used'),
      { ...above, coerceType: 'Float' },
      { ...above, error: 'no' },
    ])
      expect(simplify({ all: [below, second] })).toEqual({ all: [below, second] });
  });

  test('stay two with an offset, which moves the path and not the field', () => {
    const arms = [below, above].map((arm) => ({ ...arm, offset: { value: 1 } }));
    expect(simplify({ all: arms })).toEqual({ all: arms });
  });

  test('stay two without a coerceType, as check() can answer them differently', () => {
    const text = { field: 'a', operator: 'equals', path: 'b' };
    const date = { field: 'b', operator: 'equals', path: 'a' };
    const row = { a: '2026-01-02', b: new Date('2026-01-02') };
    expect([check(text as Condition, row), check(date as Condition, row)]).toEqual([
      expect.any(String),
      true,
    ]);
    expect(simplify({ all: [text, date] })).toEqual({ all: [text, date] });
  });

  test('inside a list, a bare field is of the item and a bare path of the row', () => {
    const items = (...all: unknown[]) => ({
      field: 'items',
      arrayOperator: 'any',
      condition: { all },
    });
    expect(simplify(items(below, above))).toEqual(items(below, above));
    const turned = compare('$$.limit', 'greaterThan', '$.used');
    expect(simplify(items(below, turned))).toEqual({ ...items(), condition: below });
  });
});

test('simplifyCondition keeps every answer over random comparisons of two paths', () => {
  const next = mulberry32(20261230);
  const pick = <T>(items: readonly T[]): T => items[Math.floor(next() * items.length)] as T;
  const VALUES = [null, undefined, 1, 2, '1', 'b', '2026-01-02', new Date('2026-01-02')];
  const OPERATORS = ['equals', 'notEquals', 'lessThan', 'lessThanEquals', 'greaterThan'];
  const DATES = ['before', 'after', 'onOrBefore', 'onOrAfter', 'notBefore', 'notAfter'];
  const leaf = (nested: boolean): unknown => {
    const names = nested ? ['a', 'b', '$.a', '$$.b'] : ['a', 'b', '$.a'];
    const sides = { field: pick(names), path: pick(names) };
    if (next() < 0.3) return { ...sides, dateOperator: pick(DATES) };
    const coerceType = pick([undefined, 'Int', 'String']);
    return { ...sides, operator: pick(OPERATORS), ...(coerceType && { coerceType }) };
  };
  const rule = (depth: number, nested = false): unknown => {
    const kind = depth === 0 ? 'leaf' : pick(['leaf', 'all', 'any', 'if', 'list']);
    const arm = () => rule(depth - 1, nested);
    if (kind === 'all' || kind === 'any') return { [kind]: [arm(), arm(), arm()] };
    if (kind === 'if') return { if: arm(), then: arm(), else: arm() };
    if (kind === 'list' && !nested)
      return { field: 'items', arrayOperator: pick(['any', 'all']), condition: rule(1, true) };
    return leaf(nested);
  };
  const answer = (condition: Condition, row: object): unknown => {
    try {
      return check(condition, row as never) === true;
    } catch {
      return 'throws';
    }
  };
  const pair = () => ({ a: pick(VALUES), b: pick(VALUES) });
  let compared = 0;
  for (let i = 0; i < 20_000; i++) {
    const condition = rule(3) as Condition;
    const row = { ...pair(), items: [pair(), pair()].slice(Math.floor(next() * 3)) };
    const whole = answer(condition, row);
    if (whole === 'throws') continue;
    const simplified = simplifyCondition(condition);
    const alone = answer(simplified, row);
    if (alone !== whole && alone !== 'throws')
      throw new Error(JSON.stringify({ condition, simplified, row, whole, alone }, null, 1));
    compared++;
  }
  expect(compared).toBeGreaterThan(5_000);
});
