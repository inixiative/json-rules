import { describe, expect, test } from 'bun:test';
import { check, Operator } from '../index';

const makeDecimal = (value: string) => ({
  [Symbol.toStringTag]: 'Decimal',
  value,
  equals(other: unknown) {
    return (
      typeof other === 'object' && other !== null && (other as { value?: string }).value === value
    );
  },
});

describe('check() value equality for Decimal and byte arrays', () => {
  test('compares equal and unequal Decimal instances across equals, notEquals, in, notIn, contains, notContains', () => {
    const a = makeDecimal('9.99');
    const b = makeDecimal('9.99');
    const c = makeDecimal('10.00');

    expect(check({ field: 'p', operator: Operator.equals, path: 'q' }, { p: a, q: b })).toBe(true);
    expect(check({ field: 'p', operator: Operator.notEquals, path: 'q' }, { p: a, q: b })).not.toBe(
      true,
    );
    expect(check({ field: 'p', operator: Operator.notEquals, path: 'q' }, { p: a, q: c })).toBe(
      true,
    );

    expect(check({ field: 'p', operator: Operator.in, value: [b, c] as never }, { p: a })).toBe(
      true,
    );
    expect(
      check({ field: 'p', operator: Operator.notIn, value: [b, c] as never }, { p: a }),
    ).not.toBe(true);

    expect(
      check({ field: 'list', operator: Operator.contains, path: 'p' }, { list: [b, c], p: a }),
    ).toBe(true);
    expect(
      check({ field: 'list', operator: Operator.notContains, path: 'p' }, { list: [b, c], p: a }),
    ).not.toBe(true);

    expect(
      check(
        { field: 'nested', operator: Operator.equals, value: { price: b } as never },
        { nested: { price: a } },
      ),
    ).toBe(true);
  });

  test('compares Buffer and Uint8Array by byte content', () => {
    const buf = Buffer.from([1, 2, 3]);
    const u8 = new Uint8Array([1, 2, 3]);
    const other = new Uint8Array([1, 2, 4]);

    expect(check({ field: 'a', operator: Operator.equals, path: 'b' }, { a: buf, b: u8 })).toBe(
      true,
    );
    expect(
      check({ field: 'a', operator: Operator.notEquals, path: 'b' }, { a: buf, b: u8 }),
    ).not.toBe(true);
    expect(
      check({ field: 'a', operator: Operator.equals, path: 'b' }, { a: buf, b: other }),
    ).not.toBe(true);
  });
});
