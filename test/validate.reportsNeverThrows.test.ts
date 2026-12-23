import { describe, expect, test } from 'bun:test';
import { check, type RuleTarget, validateRule } from '../index';
import { blogMap } from './fixtures/blogMap';

const codes = (rule: unknown, target: RuleTarget, model = 'User') =>
  validateRule(rule, { target, map: blogMap, model }).errors.map((issue) => issue.code);

describe('validateRule reports a malformed rule on a mapped model instead of throwing', () => {
  for (const target of ['toPrisma', 'toSql'] as const)
    for (const field of [undefined, null, 5])
      for (const operator of [{ operator: 'equals' }, { dateOperator: 'before' }])
        test(`${target}: ${Object.keys(operator)[0]} with field ${field} and a path`, () => {
          const reported = codes({ field, ...operator, path: 'name' }, target);
          expect(reported[0]).toBe('field_required');
        });

  for (const entry of [null, undefined, 'x'])
    test(`toPrisma: orderBy holding ${entry} on a take of one`, () => {
      const rule = { field: 'posts', arrayOperator: 'empty', take: 1, orderBy: [entry] };
      expect(codes(rule, 'toPrisma')).toContain('invalid_order_by');
    });
});

describe('a date range is two ends', () => {
  const now = new Date('2026-12-23T12:00:00Z');
  for (const dateOperator of ['between', 'notBetween'])
    for (const value of [{ this: 'week' }, { ago: { days: 3 } }, { start: { this: 'week' } }])
      test(`${dateOperator} refuses ${JSON.stringify(value)}, which no rail runs`, () => {
        const rule = { field: 'createdAt', dateOperator, value };
        expect(() => check(rule as never, { createdAt: now }, { now })).toThrow();
        for (const target of ['check', 'toPrisma', 'toSql'] as const)
          expect(codes(rule, target)).toEqual(['invalid_date_range']);
      });

  test('two expressions are two ends', () => {
    const value = [{ start: { this: 'week' } }, { ahead: { days: 3 } }];
    expect(codes({ field: 'createdAt', dateOperator: 'between', value }, 'check')).toEqual([]);
  });
});
