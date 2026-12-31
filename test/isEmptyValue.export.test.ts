import { describe, expect, test } from 'bun:test';
import { check, isEmptyValue, Operator } from '../index';

describe('isEmptyValue', () => {
  const empty = [null, undefined, '', []];
  const full = [' ', 'a', 0, 5, false, true, [''], [null], {}, new Date(0)];

  test('is true for nothing, and only that', () => {
    expect(empty.map(isEmptyValue)).toEqual(empty.map(() => true));
    expect(full.map(isEmptyValue)).toEqual(full.map(() => false));
  });

  test('gives what the isEmpty operator gives', () => {
    const rule = { field: 'value', operator: Operator.isEmpty };
    for (const value of [...empty, ...full])
      expect(check(rule, { value }) === true).toBe(isEmptyValue(value));
  });
});
