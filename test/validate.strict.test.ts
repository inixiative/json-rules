import { describe, expect, test } from 'bun:test';
import { ArrayOperator, DateOperator, Operator, validateRule } from '../index';

const issues = (rule: unknown) =>
  validateRule(rule, { strict: true }).errors.map(({ path, code }) => `${code} ${path}`);

const role = { field: 'role', operator: Operator.equals, value: 'owner' };
const shipped = { field: 'shippedAt', dateOperator: DateOperator.before, value: '2026-01-01' };
const latestStatus = {
  field: 'orders',
  aggregate: { mode: 'pick', field: 'status' },
  orderBy: [{ field: 'createdAt', dir: 'desc' }],
  take: 1,
  operator: Operator.equals,
  value: 'paid',
};
const withNote = (node: object) => ({ ...node, note: 'free text' });

describe('validateRule strict: every node carries only the keys its shape declares', () => {
  test('a rule of declared keys passes, optional keys included', () => {
    for (const rule of [
      true,
      role,
      shipped,
      latestStatus,
      { all: [role, { any: [shipped] }], error: 'no' },
      { if: role, then: shipped, else: false, error: 'no' },
      { field: 'tags', arrayOperator: ArrayOperator.any, condition: role, filter: shipped },
      { field: 'tags', arrayOperator: ArrayOperator.atLeast, count: 2, condition: role },
      { field: 'n', operator: Operator.greaterThan, path: 'm', offset: { value: 1 } },
      { field: 'name', operator: Operator.equals, bind: 'who', bindOptional: true },
    ]) {
      expect(issues(rule)).toEqual([]);
    }
  });

  test('a key no shape declares is refused on every node kind, at its own path', () => {
    expect(issues(withNote(role))).toEqual(['unexpected_key $.note']);
    expect(issues(withNote(shipped))).toEqual(['unexpected_key $.note']);
    expect(issues(withNote(latestStatus))).toEqual(['unexpected_key $.note']);
    expect(issues(withNote({ all: [role] }))).toEqual(['unexpected_key $.note']);
    expect(issues(withNote({ any: [role] }))).toEqual(['unexpected_key $.note']);
    expect(issues(withNote({ if: role, then: shipped }))).toEqual(['unexpected_key $.note']);
    expect(
      issues(withNote({ field: 'tags', arrayOperator: ArrayOperator.any, condition: role })),
    ).toEqual(['unexpected_key $.note']);
  });

  test('a key no shape declares is refused at any depth', () => {
    expect(issues({ all: [role, { any: [withNote(role)] }] })).toEqual([
      'unexpected_key $.all[1].any[0].note',
    ]);
    expect(issues({ if: role, then: withNote(role), else: withNote(shipped) })).toEqual([
      'unexpected_key $.then.note',
      'unexpected_key $.else.note',
    ]);
    expect(
      issues({ field: 'tags', arrayOperator: ArrayOperator.any, condition: withNote(role) }),
    ).toEqual(['unexpected_key $.condition.note']);
    expect(
      issues({
        field: 'tags',
        arrayOperator: ArrayOperator.any,
        condition: role,
        filter: withNote(shipped),
      }),
    ).toEqual(['unexpected_key $.filter.note']);
    expect(issues({ ...latestStatus, condition: withNote(role) })).toEqual([
      'unexpected_key $.condition.note',
    ]);
  });

  test('a key another shape declares is still refused on this one', () => {
    expect(issues({ ...role, count: 2 })).toEqual(['unexpected_key $.count']);
    expect(issues({ ...shipped, coerceType: 'String' })).toEqual(['unexpected_key $.coerceType']);
  });

  test('without the option an undeclared key stays valid', () => {
    expect(validateRule(withNote(role)).ok).toBe(true);
    expect(validateRule({ all: [withNote(role)] }, { strict: false }).ok).toBe(true);
  });
});
