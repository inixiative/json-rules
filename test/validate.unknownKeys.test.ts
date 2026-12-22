import { describe, expect, test } from 'bun:test';
import {
  type Condition,
  check,
  createLens,
  validateCategorization,
  validateNarrowing,
  validateRule,
  validateValue,
} from '../index';

const unknownAt = (result: { errors: { code: string; path: string }[] }) =>
  result.errors.filter(({ code }) => code === 'unknown_key').map(({ path }) => path);

const leaf = { field: 'name', operator: 'equals', value: 'a' };
const noted = { ...leaf, note: 'x' };
const latest = { orderBy: [{ field: 'at', dir: 'desc' }], take: 1 };
const pick = { field: 'notes', aggregate: { mode: 'pick', field: 'body' }, ...latest };

describe('validateRule refuses a key its grammar does not name', () => {
  test.each([
    ['field', noted, '$.note'],
    ['all', { all: [leaf], note: 1 }, '$.note'],
    ['any', { any: [noted] }, '$.any[0].note'],
    ['if', { if: leaf, then: leaf, otherwise: leaf }, '$.otherwise'],
    ['array', { field: 'xs', arrayOperator: 'any', condition: leaf, limit: 1 }, '$.limit'],
    ['date', { field: 'd', dateOperator: 'before', value: '2026-01-01', note: 1 }, '$.note'],
    [
      'aggregate',
      { field: 'xs', aggregate: { mode: 'sum' }, operator: 'equals', value: 1, note: 1 },
      '$.note',
    ],
    [
      'aggregate object',
      { field: 'xs', aggregate: { mode: 'sum', filed: 'n' }, operator: 'equals', value: 1 },
      '$.aggregate.filed',
    ],
    [
      'orderBy entry',
      {
        field: 'xs',
        arrayOperator: 'any',
        condition: leaf,
        orderBy: [{ field: 'n', dir: 'asc', nulls: 'last' }],
        take: 1,
      },
      '$.orderBy[0].nulls',
    ],
    [
      'offset',
      { field: 'n', operator: 'lessThan', path: 'm', offset: { value: 1, unit: 'x' } },
      '$.offset.unit',
    ],
    [
      'unit amount',
      {
        field: 'd',
        dateOperator: 'before',
        value: { ago: { days: { value: 1, note: 1 } } },
      },
      '$.value.days.note',
    ],
    [
      'fuzzy',
      { field: 'n', operator: 'contains', value: 'a', fuzzy: { maxDistence: 0 } },
      '$.fuzzy.maxDistence',
    ],
    ["an editor's metadata", { ...leaf, __id: 'q1' }, '$.__id'],
  ])('%s', (_, rule, path) => {
    const result = validateRule(rule);
    expect(result.ok).toBe(false);
    expect(unknownAt(result)).toEqual([path]);
  });

  test('a key set to undefined is absent', () => {
    expect(validateRule({ ...leaf, note: undefined }).ok).toBe(true);
  });

  test('evaluation does not validate', () => {
    expect(check(noted as Condition, { name: 'a' })).toBe(true);
  });
});

test.each([
  ['caseInsensitive', { operator: 'equals', value: 'PAID' }, { caseInsensitive: true }, 'paid'],
  ['fuzzy', { operator: 'contains', value: 'invoce' }, { fuzzy: true }, 'paid invoice'],
])('a pick aggregate takes %s, which changes its answer', (_, comparison, option, body) => {
  const data = { notes: [{ body, at: 1 }] };
  const rule = { ...pick, ...comparison, ...option } as Condition;
  expect(validateRule(rule).ok).toBe(true);
  expect(check(rule, data)).toBe(true);
  expect(check({ ...pick, ...comparison } as Condition, data)).not.toBe(true);
});

test('reaches a rule nested in a value and in a categorization', () => {
  expect(unknownAt(validateValue({ if: noted, then: 1 }))).toEqual(['$.if.note']);
  expect(unknownAt(validateCategorization({ cases: [{ if: noted, then: 1 }] }))).toEqual([
    '$.cases[0].if.note',
  ]);
});

describe('validateNarrowing refuses an unknown key in a where', () => {
  const parent = createLens({
    maps: {
      db: { models: { User: { fields: { name: { kind: 'scalar', type: 'String' } } } } },
    },
    mapName: 'db',
    model: 'User',
  } as never);

  const validateWhere = (where: object) =>
    validateNarrowing({ parent, root: { where } } as never).errors.map(({ path, code }) => [
      path,
      code,
    ]);

  test('beside what the lens gate reports', () => {
    expect(validateWhere(noted)).toEqual([['root.where', 'unknown_key']]);
    expect(validateWhere({ ...noted, field: 'hidden' })).toEqual([
      ['root.where', 'unknown_key'],
      ['root.where', 'not_in_lens'],
    ]);
  });

  test('and nothing else about its shape', () => {
    expect(validateWhere(leaf)).toEqual([]);
    expect(validateWhere({ field: 'name', operator: 'notExists', value: null })).toEqual([]);
  });
});
