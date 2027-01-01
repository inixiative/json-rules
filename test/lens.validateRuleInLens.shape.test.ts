import { describe, expect, test } from 'bun:test';
import {
  type Condition,
  check,
  createLens,
  type LensFieldMap,
  validateRule,
  validateRuleInLens,
} from '../index';

// A rule that a lens lets through must be one that check() can run.

const text = { kind: 'scalar', type: 'String' } as const;
const number = { kind: 'scalar', type: 'Int' } as const;
const map: LensFieldMap = {
  models: {
    User: {
      fields: {
        id: text,
        name: text,
        age: number,
        joined: { kind: 'scalar', type: 'DateTime' },
        sizes: { ...number, isList: true },
        days: { kind: 'scalar', type: 'DateTime', isList: true },
        meta: { kind: 'scalar', type: 'Json' },
        posts: { kind: 'object', type: 'Post', isList: true, relationName: 'posts' },
      },
    },
    Post: {
      fields: {
        id: text,
        likes: number,
        userId: text,
        user: {
          kind: 'object',
          type: 'User',
          relationName: 'posts',
          fromFields: ['userId'],
          toFields: ['id'],
        },
      },
    },
  },
};
const lens = {
  parent: createLens({ maps: { db: map }, mapName: 'db', model: 'User' }),
  root: { relations: { posts: {} } },
};
const gate = (rule: unknown) => validateRuleInLens(rule as Condition, lens);

describe('validateRuleInLens refuses a malformed rule, with the issue validateRule gives', () => {
  const malformed: Record<string, unknown> = {
    'any without a condition': { field: 'posts', arrayOperator: 'any' },
    'atLeast without a condition': { field: 'posts', arrayOperator: 'atLeast', count: 1 },
    'atLeast without a count': { field: 'posts', arrayOperator: 'atLeast', condition: true },
    'an unknown array operator': { field: 'posts', arrayOperator: 'some', condition: true },
    'an unknown operator': { field: 'name', operator: 'is', value: 'a' },
    'no value': { field: 'name', operator: 'equals' },
    'a value and a path': { field: 'name', operator: 'equals', value: 'a', path: 'id' },
    'in with one value': { field: 'name', operator: 'in', value: 'a' },
    'between with one value': { field: 'age', operator: 'between', value: [1] },
    'a pattern that does not parse': { field: 'name', operator: 'matches', value: '(' },
    'text that is not a date': { field: 'joined', dateOperator: 'before', value: 'soon' },
    'an order with a misspelled key': {
      field: 'posts',
      arrayOperator: 'all',
      orderBy: [{ field: 'likes', direction: 'asc' }],
      take: 1,
      condition: true,
    },
    'if without then': { if: true },
    'all without a list': { all: true },
    'null in a list': { any: [null] },
    'no condition at all': null,
    'no field': { all: [{ operator: 'equals', value: 'a' }] },
    'an error that is not text': { field: 'name', operator: 'equals', value: 'a', error: true },
    'one inside another': {
      all: [
        { field: 'posts', arrayOperator: 'any', condition: { field: 'likes', operator: 'equals' } },
      ],
    },
  };
  for (const [name, rule] of Object.entries(malformed))
    test(name, () => {
      expect(gate(rule).ok).toBe(false);
      expect(gate(rule)).toEqual(validateRule(rule));
    });
});

test('what the lens refuses keeps its own issue', () => {
  const rule = { any: [{ field: 'nmae', operator: 'equals', value: 'a' }, null] };
  expect(gate(rule).errors.map(({ code }) => code)).toEqual(['not_in_lens']);
});

// validateRule alone has no field to say that a list may hold a number.
test('anything a list may hold can be looked for in it', () => {
  for (const rule of [
    { field: 'sizes', operator: 'contains', value: 7 },
    { field: 'sizes', operator: 'notContains', value: 7 },
    { field: 'meta.flags', operator: 'contains', value: true },
    { field: 'meta.flags', operator: 'contains', value: null },
    { field: 'meta.flags', operator: 'contains', value: { a: 1 } },
    { field: 'days', operator: 'contains', value: new Date('2026-01-01') },
  ] as Condition[]) {
    expect(gate(rule)).toEqual({ ok: true, errors: [] });
    expect(() => check(rule, { sizes: [7], meta: { flags: [true] }, days: [] })).not.toThrow();
  }
  expect(gate({ field: 'name', operator: 'contains', value: 7 }).ok).toBe(false);
});

describe('a key that nothing reads is let be', () => {
  const row = { name: 'a', posts: [{ id: 'p1', likes: 1 }] };
  const unread: Record<string, unknown> = {
    "an editor's own": {
      all: [{ field: 'name', operator: 'equals', value: 'a', __id: 'n1' }],
      __id: 'n0',
    },
    'a value left on exists': { field: 'name', operator: 'exists', value: true },
    'a count left on any': { field: 'posts', arrayOperator: 'any', count: 2, condition: true },
    'a condition left on notEmpty': { field: 'posts', arrayOperator: 'notEmpty', condition: false },
  };
  for (const [name, rule] of Object.entries(unread))
    test(name, () => {
      expect(validateRule(rule).ok).toBe(false);
      expect(gate(rule)).toEqual({ ok: true, errors: [] });
      expect(check(rule as Condition, row)).toBe(true);
    });
});

test('a sum over rows says which field it reads', () => {
  const sum = (aggregate: object) => ({
    field: 'posts',
    aggregate,
    operator: 'greaterThan',
    value: 1,
  });
  expect(gate(sum({ mode: 'sum', field: 'likes' })).ok).toBe(true);
  expect(gate(sum({ mode: 'sum' })).errors.map(({ code }) => code)).toEqual([
    'invalid_aggregate_field',
  ]);
});
