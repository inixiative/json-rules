import { beforeAll, describe, expect, test } from 'bun:test';
import type { Condition } from '../index';
import {
  check,
  coerceRule,
  describeRuleSources,
  listFields,
  simplifyCondition,
  toSql,
  validateRule,
  validateRuleInLens,
} from '../index';
import { negate } from '../src/negate';
import { map, openRails } from './rails/harness';

const SEED = `
UPDATE users SET tags = '{Payroll,HR}', scores = '{1,7}', days = '{2026-01-01,2026-06-01}', roles = '{admin}',
  topics = '["Payroll","HR"]', answers = '[true,null]', kind = 'seats', picks = '[1,7]',
  meta = '{"list":[1,"a",null,{"x":1}],"nest":[[1,2],[8,9]]}' WHERE id = 1;
UPDATE users SET tags = '{Pay}', scores = '{8,9}', days = '{2026-06-01}', roles = '{member,Guest}',
  topics = '["Pay"]', answers = '[false]', kind = 'topics', picks = '["7"]',
  meta = '{"list":[8],"nest":[[1,9]]}' WHERE id = 2;
UPDATE users SET tags = '{}', topics = '[]', meta = NULL WHERE id = 3;
UPDATE users SET tags = '{HR}', topics = 'null', meta = NULL WHERE id = 4;
`;
const typed = {
  ...map,
  jsonTypes: { User: { picks: { topics: 'String', seats: 'Int' } } },
} as const;
const lens = { maps: { app: typed }, mapName: 'app', model: 'User' };
const schema = { map: typed, model: 'User' };

let rails: Awaited<ReturnType<typeof openRails>>;
beforeAll(async () => {
  rails = await openRails(SEED);
});

const item = (operator: string, value?: unknown): Condition =>
  ({ field: '$', operator, ...(value === undefined ? {} : { value }) }) as Condition;
const over = (field: string, arrayOperator: string, condition: Condition, count?: number) =>
  ({
    field,
    arrayOperator,
    condition,
    ...(count === undefined ? {} : { count }),
  }) as Condition;
const pay = item('startsWith', 'Pay');

describe('check() and toSql find the same rows', () => {
  const cases: Array<[string, Condition, number[]]> = [
    ['any, a String list', over('tags', 'any', pay), [1, 2]],
    ['any, a Json list', over('topics', 'any', pay), [1, 2]],
    ['none, on an empty and a NULL list too', over('topics', 'none', pay), [3, 4, 5]],
    ['all, on an empty and a NULL list too', over('topics', 'all', pay), [2, 3, 4, 5]],
    ['all, a String list', over('tags', 'all', pay), [2, 3, 5]],
    ['atLeast', over('tags', 'atLeast', item('exists'), 2), [1]],
    ['atMost', over('scores', 'atMost', item('greaterThan', 7), 0), [1, 3, 4, 5]],
    ['exactly', over('scores', 'exactly', item('greaterThan', 7), 2), [2]],
    ['an Int list', over('scores', 'any', item('between', [5, 7])), [1]],
    [
      'a DateTime list',
      over('days', 'all', { field: '$', dateOperator: 'after', value: '2026-03-01' }),
      [2, 3, 4, 5],
    ],
    ['an enum list', over('roles', 'any', item('notEquals', 'admin')), [2]],
    ['a null item', over('answers', 'any', item('equals', null)), [1]],
    ['a null item fails a comparison', over('answers', 'all', item('equals', true)), [3, 4, 5]],
    ['a list of any type', over('meta.list', 'any', item('greaterThan', 5)), [2]],
    ['an object item, whole', over('meta.list', 'any', item('equals', { x: 1 })), [1]],
    ['a list in a list', over('meta.nest', 'any', over('$', 'all', item('greaterThan', 5))), [1]],
    [
      'all / any / if on one item',
      over('scores', 'any', {
        all: [item('greaterThan', 1), { if: item('lessThan', 8), then: item('equals', 7) }],
      }),
      [1, 2],
    ],
    ['a constant counts the items', over('scores', 'atLeast', true, 2), [1, 2]],
    [
      'typeBy: the items of the kind beside it',
      {
        all: [
          { field: 'kind', operator: 'equals', value: 'seats' },
          over('picks', 'any', item('greaterThan', 5)),
        ],
      },
      [1],
    ],
  ];
  test.each(cases)('%s', async (_name, rule, ids) => {
    for (const options of [{}, { lens }]) {
      const found = await rails.run(rule, options);
      expect(found).toMatchObject({ check: ids, sql: ids });
      expect(found.prisma).toStartWith('throws');
    }
    expect(validateRule(rule, { ...schema, target: 'toSql' }).ok).toBe(true);
    expect(validateRuleInLens(rule, lens).ok).toBe(true);
    const matching = (condition: Condition) =>
      rails.rows.filter((row) => check(condition, row) === true).map(({ id }) => id);
    expect(matching(simplifyCondition(rule))).toEqual(ids);
    expect(matching(negate(rule))).toEqual(
      rails.rows.map(({ id }) => id).filter((id) => !ids.includes(id)),
    );
  });
});

test('the SQL unnests the list, typed as the column is', () => {
  expect(toSql(over('tags', 'any', pay), schema)).toEqual({
    sql: 'EXISTS (SELECT 1 FROM unnest("t0"."tags") AS item1(value) WHERE item1.value LIKE $1)',
    params: ['Pay%'],
    joins: [],
  });
  expect(toSql(over('list', 'atLeast', item('equals', 'a'), 2)).sql).toBe(
    `(SELECT COUNT(*) FROM jsonb_array_elements((CASE WHEN jsonb_typeof("list") = 'array' THEN "list" END)) AS item1(value) WHERE item1.value = $1::jsonb) >= $2`,
  );
});

test("negating 'all' keeps an item of another type", () => {
  const rule = over('list', 'all', item('greaterThan', 5));
  for (const list of [['a'], [null], [8, { x: 1 }], [8], []])
    expect(check(negate(rule), { list })).not.toBe(check(rule, { list }) as true);
});

test("coerceRule stamps a list column's item", () => {
  const stamped = coerceRule(over('scores', 'any', item('equals', '7')), lens);
  expect(stamped).toMatchObject({ condition: { coerceType: 'Int' } });
  expect(check(stamped, { scores: [7] })).toBe(true);
  expect(toSql(stamped, schema).params).toEqual([7]);
});

test('a contradiction on an item simplifies to a rule check() still runs', () => {
  const rule = over('scores', 'none', { all: [item('greaterThan', 7), item('equals', 5)] });
  expect(simplifyCondition(rule)).toEqual(over('scores', 'none', false));
  expect(check(simplifyCondition(rule), { scores: [1, 8] })).toBe(true);
});

describe('what an item is not', () => {
  const codes = (rule: Condition) =>
    validateRule(rule, { ...schema, target: 'toSql' }).errors.map(({ code }) => code);
  const named = { field: 'name', operator: 'exists' } as Condition;

  test('a plain item has no fields: check() fails the rule, the rest refuse it', () => {
    const rule = over('tags', 'none', named);
    expect(check(rule, { tags: ['a'] })).toContain("'$' names the item itself");
    expect(() => toSql(rule, schema)).toThrow("'name', a field of a list item, has no SQL form");
    expect(codes(rule)).toEqual(['unsupported_sql_field']);
    for (const field of ['name', '$.', '$.name'])
      expect(
        validateRuleInLens(over('tags', 'none', { field, operator: 'exists' } as Condition), lens)
          .errors,
      ).toMatchObject([{ code: 'not_in_lens' }]);
  });

  test('validateRule refuses what the SQL refuses of an item', () => {
    const date = { field: '$', dateOperator: 'after', value: '2026-03-01' } as Condition;
    const cases: Array<[Condition, string]> = [
      [over('meta.list', 'any', date), 'unsupported_sql_date_operator'],
      [over('scores', 'any', date), 'unsupported_sql_date_operator'],
      [over('tags', 'any', over('$', 'any', pay)), 'unsupported_sql_array_operator'],
      [
        over('tags', 'any', { field: '$', arrayOperator: 'empty' } as Condition),
        'unsupported_sql_array_operator',
      ],
      [
        over(
          'meta.nest',
          'any',
          over('$', 'any', { field: '$$', operator: 'exists' } as Condition),
        ),
        'unsupported_sql_field',
      ],
      [
        over('scores', 'any', {
          field: '$',
          aggregate: { mode: 'sum' },
          operator: 'equals',
          value: 1,
        } as Condition),
        'unsupported_sql_aggregate_field',
      ],
    ];
    for (const [rule, code] of cases) {
      expect(() => toSql(rule, schema)).toThrow();
      expect(codes(rule)).toContain(code);
    }
  });

  test('a value ref to a field of a plain item is refused', () => {
    const found = (path: string) =>
      validateRuleInLens(
        over('scores', 'any', { field: '$', operator: 'equals', path } as Condition),
        lens,
      ).errors.map(({ code }) => code);
    for (const path of ['$', '$$.age', 'age']) expect(found(path)).toEqual([]);
    for (const path of ['$.', '$.age']) expect(found(path)).toEqual(['not_in_lens']);
  });

  test('a value that does not fit the items is refused', () => {
    for (const field of ['topics', 'tags'])
      expect(validateRuleInLens(over(field, 'any', item('equals', 5)), lens).errors).toMatchObject([
        { path: '$', code: 'invalid_value' },
      ]);
  });

  test("a relation's rows and a single value", () => {
    for (const field of ['posts', 'name']) {
      expect(() => toSql(over(field, 'any', item('exists')), schema)).toThrow();
      expect(codes(over(field, 'any', item('exists')))).toContain('unsupported_sql_array_operator');
    }
  });

  test('a value read per row is for check()', () => {
    const rule = over('tags', 'any', { field: '$', operator: 'equals', path: 'name' } as Condition);
    expect(check(rule, { tags: ['a', 'b'], name: 'b' })).toBe(true);
    expect(() => toSql(rule, schema)).toThrow('has no SQL form');
    expect(codes(rule)).toEqual(['unsupported_sql_path']);
  });
});

test('`$$` is the item one list out, and `path` reads an item too', () => {
  const rule = over(
    'groups',
    'any',
    over('names', 'any', {
      field: '$$.lead',
      operator: 'equals',
      path: '$',
    } as Condition),
  );
  expect(check(rule, { groups: [{ lead: 'b', names: ['a', 'b'] }] })).toBe(true);
  expect(check(rule, { groups: [{ lead: 'c', names: ['a', 'b'] }] })).not.toBe(true);
  const nested = over(
    'rows',
    'any',
    over('$', 'any', { field: '$$', operator: 'contains', path: '$' } as Condition),
  );
  expect(check(nested, { rows: [[1], [2]] })).toBe(true);
});

test('what a rule reads names the list, never the item', () => {
  const rule = over('tags', 'any', pay);
  expect(listFields(rule)).toEqual(['tags']);
  expect(describeRuleSources(rule, lens)).toEqual([]);
});
