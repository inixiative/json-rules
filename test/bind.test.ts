import { describe, expect, test } from 'bun:test';
import { check, Operator } from '../index';

describe('bind values (context-bind tokens)', () => {
  test('resolves a bind from options.bindings (equality)', () => {
    const rule = { field: 'storeUuid', operator: Operator.equals, bind: 'storeUuid' };
    expect(check(rule, { storeUuid: 'abc' }, { bindings: { storeUuid: 'abc' } })).toBe(true);
    expect(check(rule, { storeUuid: 'xyz' }, { bindings: { storeUuid: 'abc' } })).toBe(
      'storeUuid must equal "abc"',
    );
  });

  test('bind works for an ordered comparison', () => {
    const rule = { field: 'age', operator: Operator.greaterThanEquals, bind: 'minAge' };
    expect(check(rule, { age: 25 }, { bindings: { minAge: 18 } })).toBe(true);
    expect(check(rule, { age: 16 }, { bindings: { minAge: 18 } })).not.toBe(true);
  });

  test('throws when a referenced bind is missing from the map', () => {
    const rule = { field: 'storeUuid', operator: Operator.equals, bind: 'storeUuid' };
    expect(() => check(rule, { storeUuid: 'abc' }, { bindings: {} })).toThrow('storeUuid');
    expect(() => check(rule, { storeUuid: 'abc' })).toThrow('storeUuid');
  });
});
