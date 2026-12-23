import { beforeAll, describe, expect, test } from 'bun:test';
import type { Condition } from '../index';
import { check, coerceRule, toPrisma, toSql, validateRule, validateRuleInLens } from '../index';
import { agree, map, openRails } from './rails/harness';

// Json columns whose type the map declares (`/// @json(type: "String[]")`): the compilers look for
// a list member or a text, never for both.

const SEED = `
UPDATE users SET topics = '["Payroll","HR"]', level = '3' WHERE id = 1;
UPDATE users SET topics = '["Pay"]', level = '7' WHERE id = 2;
UPDATE users SET topics = '[]' WHERE id = 3;
UPDATE users SET topics = 'null', level = 'null' WHERE id = 4;
UPDATE users SET kind = 'topics', answer = '["Payroll","HR"]' WHERE id = 1;
UPDATE users SET kind = 'topics', answer = '["Pay"]' WHERE id = 2;
UPDATE users SET kind = 'note', answer = '"Payroll"' WHERE id = 3;
UPDATE users SET kind = 'seats', answer = '7' WHERE id = 4;
UPDATE users SET kind = 'topics' WHERE id = 5;
`;

let rails: Awaited<ReturnType<typeof openRails>>;
beforeAll(async () => {
  rails = await openRails(SEED);
});

const topics = (operator: string, value?: unknown): Condition =>
  ({ field: 'topics', operator, ...(value === undefined ? {} : { value }) }) as Condition;
const has = (option: string) => topics('contains', option);
const where = (rule: Condition) =>
  JSON.stringify(toPrisma(rule, { map, model: 'User' }).steps.at(-1));

describe('a Json column declared a list', () => {
  const cases: Array<[string, Condition, number[]]> = [
    ['contains finds the exact member, not text in one', has('Pay'), [2]],
    ['notContains keeps empty and absent lists', topics('notContains', 'Payroll'), [2, 3, 4, 5]],
    ['has any of', { any: [has('Pay'), has('HR')] }, [1, 2]],
    ['has all of', { all: [has('Payroll'), has('HR')] }, [1]],
    [
      'has none of',
      { all: [topics('notContains', 'Pay'), topics('notContains', 'HR')] },
      [3, 4, 5],
    ],
    ['isEmpty', topics('isEmpty'), [3, 4, 5]],
    ['notEmpty', topics('notEmpty'), [1, 2]],
    ['exists', topics('exists'), [1, 2, 3]],
    ['equals compares the whole list', topics('equals', ['Pay']), [2]],
    ['notEquals', topics('notEquals', ['Pay']), [1, 3, 4, 5]],
  ];
  for (const [name, rule, ids] of cases)
    test(name, async () => expect(await rails.run(rule)).toEqual(agree(ids)));

  test('compiles to membership alone, which an index serves', () => {
    expect(where(has('Pay'))).toContain('"where":{"topics":{"array_contains":["Pay"]}}');
    const { sql } = toSql(has('Pay'), { map, model: 'User', alias: 't0' } as never);
    expect(sql).toContain('@>');
    expect(sql).not.toContain('LIKE');
  });

  test('refuses what a list never answers, before it compiles', () => {
    const lens = { maps: { app: map }, mapName: 'app', model: 'User' };
    for (const field of ['topics', 'tags'])
      for (const [operator, value] of [
        ['startsWith', 'P'],
        ['matches', 'P.*'],
        ['greaterThan', 'P'],
        ['between', ['A', 'B']],
      ] as const) {
        const rule = { field, operator, value } as Condition;
        expect(validateRuleInLens(rule, lens).errors[0]?.code).toBe('operator_kind_mismatch');
        expect(() => toPrisma(rule, { map, model: 'User' })).toThrow('list');
        expect(() => toSql(rule, { map, model: 'User' })).toThrow('list');
      }
    expect(validateRuleInLens(has('Pay'), lens).ok).toBe(true);
  });

  test('refuses an operand no member or list could equal', () => {
    const lens = { maps: { app: map }, mapName: 'app', model: 'User' };
    for (const rule of [topics('contains', 5), topics('equals', 'Pay'), topics('in', ['Pay'])])
      expect(validateRuleInLens(rule, lens).errors[0]?.code).toBe('invalid_value');
    expect(validateRuleInLens(topics('in', [['Pay'], ['HR']]), lens).ok).toBe(true);
    expect(validateRuleInLens(topics('equals', null), lens).ok).toBe(true);
  });

  test('has no path into it', () => {
    const lens = { maps: { app: map }, mapName: 'app', model: 'User' };
    const rule = { field: 'topics.first', operator: 'exists' } as Condition;
    expect(validateRuleInLens(rule, lens).ok).toBe(false);
    expect(() => toPrisma(rule, { map, model: 'User' })).toThrow('topics');
  });
});

describe('a Json column declared one value', () => {
  const level = (operator: string, value: unknown) =>
    ({ field: 'level', operator, value }) as Condition;
  test('compares as its type', async () => {
    expect(await rails.run(level('greaterThan', 5))).toEqual(agree([2]));
    expect(await rails.run(level('notBetween', [1, 5]))).toEqual(agree([2, 3, 4, 5]));
  });
  test('its operators and values are gated as a column of that type', () => {
    const lens = { maps: { app: map }, mapName: 'app', model: 'User' };
    expect(validateRuleInLens(level('contains', '3'), lens).ok).toBe(false);
    expect(validateRuleInLens(level('equals', 'three'), lens).ok).toBe(false);
    expect(validateRuleInLens(level('equals', 3), lens).ok).toBe(true);
  });
});

describe('a Json column another column decides the type of', () => {
  const types = { User: { answer: { topics: 'String[]', note: 'String', seats: 'Int' } } } as const;
  const lens = { maps: { app: { ...map, jsonTypes: types } }, mapName: 'app', model: 'User' };
  const answer = (operator: string, value: unknown): Condition =>
    ({ field: 'answer', operator, value }) as Condition;
  const kind = (value: string): Condition => ({ field: 'kind', operator: 'equals', value });
  // Compiled under the lens (as an app does), and evaluated as written.
  const underLens = async (rule: Condition) => {
    const compiled = toPrisma(rule, { lens }).steps.at(-1) as { where: object };
    const { sql, params } = toSql(rule, { lens, alias: 't0' } as never);
    return { where: JSON.stringify(compiled.where), sql, params };
  };

  test('beside its key, a list is looked in for its member alone', async () => {
    const rule = { all: [kind('topics'), answer('contains', 'Pay')] };
    const { where, sql } = await underLens(rule);
    expect(where).toContain('{"answer":{"array_contains":["Pay"]}}');
    expect(where).not.toContain('string_contains');
    expect(sql).not.toContain('LIKE');
  });

  test('the key reaches nested groups, and a text key looks for text', async () => {
    const nested = {
      all: [kind('topics'), { any: [answer('contains', 'a'), answer('contains', 'b')] }],
    };
    expect((await underLens(nested)).where).not.toContain('string_contains');
    const text = { all: [kind('note'), answer('contains', 'Pay')] };
    const { where } = await underLens(text);
    expect(where).toContain('string_contains');
    expect(where).not.toContain('array_contains');
  });

  const cases: Array<[string, Condition, number[]]> = [
    ['has', { all: [kind('topics'), answer('contains', 'Pay')] }, [2]],
    ['has not', { all: [kind('topics'), answer('notContains', 'Payroll')] }, [2, 5]],
    ['a text key', { all: [kind('note'), answer('contains', 'Pay')] }, [3]],
    ['a number key', { all: [kind('seats'), answer('greaterThan', 5)] }, [4]],
    [
      'two keys',
      {
        any: [
          { all: [kind('topics'), answer('contains', 'HR')] },
          { all: [kind('seats'), answer('equals', 7)] },
        ],
      },
      [1, 4],
    ],
    ['no key: a list or a text', answer('contains', 'Payroll'), [1, 3]],
  ];
  for (const [name, rule, ids] of cases)
    test(`${name}: every rail agrees`, async () => {
      expect(validateRuleInLens(rule, lens)).toEqual({ ok: true, errors: [] });
      expect(await rails.run(rule, { lens })).toEqual(agree(ids));
    });

  test('a key only a clamp holds types the rule too', async () => {
    const narrowed = { parent: lens, root: { where: kind('topics') } };
    const rule = answer('notContains', 'Payroll');
    const { steps } = toPrisma(rule, { lens: narrowed });
    expect(JSON.stringify(steps)).not.toContain('string_contains');
    expect(() => toPrisma(rule, { lens })).toThrow('other types');
  });

  test('a value or operator the type has no use for is refused', () => {
    const codes = (rule: Condition) => validateRuleInLens(rule, lens).errors.map((e) => e.code);
    expect(codes({ all: [kind('topics'), answer('contains', 5)] })).toEqual(['invalid_value']);
    expect(codes({ all: [kind('topics'), answer('startsWith', 'P')] })).toEqual([
      'operator_kind_mismatch',
    ]);
    expect(codes({ all: [kind('seats'), answer('equals', '7')] })).toEqual(['invalid_value']);
    expect(codes({ all: [kind('unlisted'), answer('contains', 5)] })).toEqual([]);
    expect(codes({ any: [kind('topics'), answer('contains', 5)] })).toEqual([]);
  });

  test('a key matched in any case pins nothing', async () => {
    const loose = {
      all: [
        { ...(kind('topics') as object), caseInsensitive: true } as Condition,
        answer('contains', 'Pay'),
      ],
    };
    expect((await underLens(loose)).where).toContain('string_contains');
  });

  test('a rule may name the type itself, where its key says the same', async () => {
    const has = answer('contains', 'Pay');
    const typed = { ...(has as object), coerceType: 'String[]' } as Condition;
    expect(validateRule(typed).ok).toBe(true);
    const rule = { all: [kind('topics'), typed] };
    expect(await rails.run(rule)).toEqual(agree([2]));
    expect(await rails.run(rule, { lens })).toEqual(agree([2]));
    for (const refused of [typed, { all: [kind('note'), typed] }, { any: [kind('topics'), typed] }])
      expect(validateRuleInLens(refused, lens).errors[0]?.code).toBe('invalid_coerce_type');
    expect(check({ ...(typed as object), field: 'x' } as Condition, { x: 'Payroll' })).not.toBe(
      true,
    );
  });

  test('a key held in one arm says nothing of another', async () => {
    const has = answer('contains', 'Pay');
    const rule = { any: [{ all: [kind('topics'), has] }, has] };
    expect((await underLens(rule)).where).toContain('string_contains');
    expect(await rails.run(rule, { lens })).toEqual(agree([2, 3]));
  });

  test('a list type on any other column is refused', () => {
    for (const field of ['name', 'tags', 'meta', 'level']) {
      const rule = { field, operator: 'contains', value: 'a', coerceType: 'String[]' } as Condition;
      expect(validateRuleInLens(rule, lens).errors[0]?.code).toBe('invalid_coerce_type');
      expect(() => toPrisma(rule, { lens })).toThrow();
      expect(() => toPrisma(rule, { map, model: 'User' })).toThrow('@json');
      expect(() => toSql(rule, { map, model: 'User' })).toThrow('@json');
    }
  });

  test('coerceRule leaves a Json column as it was', () => {
    const rule = { all: [kind('topics'), answer('contains', 'Pay')] };
    expect(coerceRule(rule, lens)).toEqual({
      all: [{ ...(kind('topics') as object), coerceType: 'String' }, rule.all[1]],
    } as Condition);
  });
});
