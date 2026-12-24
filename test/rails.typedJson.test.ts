import { beforeAll, describe, expect, test } from 'bun:test';
import type { Condition, LensNarrowing } from '../index';
import {
  bindRule,
  check,
  coerceRule,
  toPrisma,
  toSourceQueries,
  toSql,
  validateNarrowing,
  validateRule,
  validateRuleInLens,
  validateValue,
} from '../index';
import { agree, map, openRails } from './rails/harness';

// Json columns whose type the map declares (`@jsonArray`, `@json(typeBy: ...)`): the compilers look
// for a list member or a text, never for both.

const SEED = `
UPDATE users SET topics = '["Payroll","HR"]', answers = '[true,null]', picks = '["a",null]' WHERE id = 1;
UPDATE users SET topics = '["Pay"]', answers = '[true,false]', picks = '["b"]' WHERE id = 2;
UPDATE users SET topics = '[]', answers = '[null]' WHERE id = 3;
UPDATE users SET topics = 'null', answers = '[]', picks = '[7,8]' WHERE id = 4;
UPDATE users SET visits = '["2026-01-01"]' WHERE id = 1;
UPDATE users SET visits = '[null]' WHERE id = 2;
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

describe('a null in a list', () => {
  const answers = (operator: string, value: unknown): Condition =>
    ({ field: 'answers', operator, value }) as Condition;
  const lens = { maps: { app: map }, mapName: 'app', model: 'User' };
  const cases: Array<[string, Condition, number[]]> = [
    ['is an item to look for', answers('contains', null), [1, 3]],
    ['and to be without', answers('notContains', null), [2, 4, 5]],
    ['beside other items', answers('contains', true), [1, 2]],
    ['never one of them', answers('notContains', true), [3, 4, 5]],
    ['in a whole list', answers('equals', [true, null]), [1]],
    ['in one of several', answers('in', [[null], [true, false]]), [2, 3]],
    ['in text lists', { field: 'topics', operator: 'contains', value: null } as Condition, []],
    [
      'where it is the condition of an if',
      { if: answers('contains', null), then: false, else: true } as Condition,
      [2, 4, 5],
    ],
  ];
  for (const [name, rule, ids] of cases)
    test(`${name}: every rail agrees`, async () => {
      expect(validateRuleInLens(rule, lens)).toEqual({ ok: true, errors: [] });
      expect(await rails.run(rule)).toEqual(agree(ids));
    });

  test('is found in Json that may not be a list, where only a list can lack one', async () => {
    const other = await openRails(`
UPDATE users SET meta = '["x",null]' WHERE id = 1;
UPDATE users SET meta = '["x"]' WHERE id = 2;
UPDATE users SET meta = '"abc"' WHERE id = 3;
UPDATE users SET meta = '7' WHERE id = 4;`);
    const meta = (operator: string): Condition =>
      ({ field: 'meta', operator, value: null }) as Condition;
    expect(await other.run(meta('contains'))).toEqual(agree([1]));
    const lacks = await other.run(meta('notContains'));
    expect([lacks.check, lacks.sql]).toEqual([
      [2, 5],
      [2, 5],
    ]);
    expect(lacks.prisma).toContain('notContains');
    // Prisma has no form for the complement of either.
    for (const [operator, ids] of [
      ['contains', [2, 3, 4, 5]],
      ['notContains', [1, 3, 4]],
    ] as const) {
      const without = await other.run({ if: meta(operator), then: false } as Condition);
      expect([without.check, without.sql]).toEqual([[...ids], [...ids]]);
      expect(without.prisma).toContain('values of other types');
    }
  });

  test('is read from a bind too', async () => {
    const rule = { field: 'answers', operator: 'contains', bind: 'item' } as Condition;
    expect(await rails.run(bindRule(rule, { item: null }))).toEqual(agree([1, 3]));
  });

  test('in a list column too, where Prisma has no form for it', async () => {
    for (const [operator, ids] of [
      ['contains', []],
      ['notContains', [1, 2, 3, 4, 5]],
    ] as const) {
      const tags = { field: 'tags', operator, value: null } as Condition;
      const { check: checked, sql, prisma } = await rails.run(tags);
      expect([checked, sql]).toEqual([[...ids], [...ids]]);
      expect(prisma).toContain('A list holding null');
      expect(validateRule(tags, { target: 'toPrisma', map, model: 'User' }).ok).toBe(false);
    }
  });

  test('is what validateRule takes, as it does an item that fits the declared list', () => {
    const ok = (field: string, value: unknown) =>
      validateRule({ field, operator: 'contains', value } as Condition, { map, model: 'User' }).ok;
    for (const field of ['answers', 'tags', 'meta', 'meta.x'])
      expect([field, ok(field, null)]).toEqual([field, true]);
    expect([ok('answers', true), ok('meta', 7), ok('meta.x', 7)]).toEqual([true, true, true]);
    for (const [field, value] of [
      ['answers', 7],
      ['tags', 7],
      ['tags', ['a']],
      ['meta', Number.NaN],
      ['name', null],
      ['name', 7],
      ['posts', 3],
    ] as const)
      expect([field, value, ok(field, value)]).toEqual([field, value, false]);
    const outer = { field: '$$.topics', operator: 'contains', value: null };
    const nested = { field: 'posts', arrayOperator: 'any', condition: outer } as Condition;
    expect(validateRule(nested, { map, model: 'User' }).errors).toEqual([]);
    const rule = answers('contains', null);
    expect(validateRule(rule).ok).toBe(true);
    // Without a map neither compiler looks for a null item.
    for (const target of ['toSql', 'toPrisma'] as const)
      expect(validateRule(rule, { target }).ok).toBe(false);
    expect(validateNarrowing({ parent: lens, root: { where: rule } }).errors).toEqual([]);
    expect(validateValue({ if: rule, then: 1, else: 2 }).errors).toEqual([]);
  });

  test('a text column still has nothing to look for', async () => {
    const name = (operator: string) => ({ field: 'name', operator, value: null }) as Condition;
    expect(await rails.run(name('contains'))).toEqual(agree([]));
    expect(await rails.run(name('notContains'))).toEqual(agree([3]));
  });
});

describe('dates in a Json column', () => {
  const lens = {
    maps: { app: { ...map, jsonTypes: { User: { answer: { due: 'DateTime' } } } } },
    mapName: 'app',
    model: 'User',
  } as const;
  const visits = (operator: string, value?: unknown): Condition =>
    ({ field: 'visits', operator, ...(value === undefined ? {} : { value }) }) as Condition;
  const due = (rule: object): Condition =>
    ({
      all: [
        { field: 'kind', operator: 'equals', value: 'due' },
        { field: 'answer', ...rule },
      ],
    }) as Condition;

  test('are compared by check() alone', async () => {
    const rules = [
      visits('contains', '2026-01-01'),
      visits('equals', ['2026-01-01']),
      due({ operator: 'equals', value: '2026-01-01' }),
      due({ operator: 'greaterThan', value: '2026-01-01' }),
      due({ dateOperator: 'after', value: '2026-01-01' }),
    ];
    for (const rule of rules) {
      expect(validateRuleInLens(rule, lens)).toEqual({ ok: true, errors: [] });
      expect(() => toPrisma(rule, { lens })).toThrow('holds dates in JSON');
      expect(() => toSql(rule, { lens })).toThrow('holds dates in JSON');
    }
    expect((await rails.run(rules[0])).check).toEqual([1]);
    const row = { kind: 'due', answer: '2026-02-01' };
    expect(check(rules[4], row)).toBe(true);
  });

  test('a rule that reads no date compiles', async () => {
    expect(await rails.run(visits('contains', null))).toEqual(agree([2]));
    expect(await rails.run(visits('isEmpty'))).toEqual(agree([3, 4, 5]));
    expect(await rails.run(visits('notEmpty'))).toEqual(agree([1, 2]));
  });

  test('a list of them is never before or after a date', () => {
    const rule = { field: 'visits', dateOperator: 'before', value: '2026-01-01' } as Condition;
    expect(validateRuleInLens(rule, lens).errors[0]?.code).toBe('operator_kind_mismatch');
    const text = { field: 'topics', dateOperator: 'before', value: '2026-01-01' } as Condition;
    expect(validateRuleInLens(text, lens).errors[0]?.code).toBe('operator_kind_mismatch');
  });
});

describe('a list another column decides the items of', () => {
  const types = { User: { picks: { topics: 'String', seats: 'Int' } } } as const;
  const lens = { maps: { app: { ...map, jsonTypes: types } }, mapName: 'app', model: 'User' };
  const picks = (operator: string, value: unknown): Condition =>
    ({ field: 'picks', operator, value }) as Condition;
  const under = (kind: string, rule: Condition): Condition => ({
    all: [{ field: 'kind', operator: 'equals', value: kind }, rule],
  });

  test('is read as those items', async () => {
    expect(await rails.run(under('topics', picks('contains', 'a')), { lens })).toEqual(agree([1]));
    expect(await rails.run(under('seats', picks('contains', 7)), { lens })).toEqual(agree([4]));
    const misfit = validateRuleInLens(under('seats', picks('contains', 'a')), lens);
    expect(misfit.errors[0]?.code).toBe('invalid_value');
  });

  test('is still a list where the key is not held', async () => {
    const { where } = toPrisma(picks('contains', 'a'), { lens }).steps.at(-1) as { where: object };
    expect(where).toEqual({ picks: { array_contains: ['a'] } });
    expect(await rails.run(picks('notContains', 'a'), { lens })).toEqual(agree([2, 3, 4, 5]));
    expect(validateRuleInLens(picks('startsWith', 'a'), lens).ok).toBe(false);
  });

  test("names the items' type, never a list's", () => {
    const wrong = { User: { picks: { topics: 'String[]' } } } as const;
    const bad = { ...lens, maps: { app: { ...map, jsonTypes: wrong } } };
    expect(() => toPrisma(under('topics', picks('contains', 'a')), { lens: bad })).toThrow(
      'not a type a list in JSON holds',
    );
  });
});

describe('text in a whole Json column', () => {
  const rows = `
UPDATE users SET meta = '"Payroll"' WHERE id = 1;
UPDATE users SET meta = '["Payroll"]' WHERE id = 2;
UPDATE users SET meta = '"say \\"Pay\\""' WHERE id = 3;
UPDATE users SET meta = '7' WHERE id = 4;
UPDATE users SET meta = 'null' WHERE id = 5;
`;
  const meta = (operator: string, value: string, caseInsensitive?: boolean) =>
    ({ field: 'meta', operator, value, ...(caseInsensitive && { caseInsensitive }) }) as Condition;
  const cases: Array<[Condition, number[]]> = [
    [meta('startsWith', 'Pay'), [1]],
    [meta('startsWith', '"Pay'), []],
    [meta('endsWith', 'roll'), [1]],
    [meta('contains', '"Pay'), [3]],
    [meta('startsWith', 'pay', true), [1]],
    [meta('endsWith', 'ROLL', true), [1]],
  ];
  test('is read without its quotes, on every rail', async () => {
    const other = await openRails(rows);
    for (const [rule, ids] of cases) expect(await other.run(rule)).toEqual(agree(ids));
  });

  test("is found at MySQL's root path", () => {
    const { steps } = toPrisma(meta('startsWith', 'Pay'), {
      map,
      model: 'User',
      datasource: { provider: 'mysql' },
    });
    expect(steps.at(-1)).toMatchObject({
      where: { meta: { path: '$', string_starts_with: 'Pay' } },
    });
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

  test('a number is searched for as a range, which an index over the numbers serves', async () => {
    const equals = await underLens({ all: [kind('seats'), answer('equals', 7)] });
    expect(equals.where).toContain('{"answer":{"gte":7,"lte":7}}');
    expect(equals.sql).toContain(`= 'number' AND "t0"."answer" =`);
    const { sql } = await underLens({ all: [kind('seats'), answer('greaterThan', 5)] });
    expect(sql).toContain(`= 'number' AND "t0"."answer" >`);
  });

  test('a number is searched for as it is on a provider with no range over Json', () => {
    const rule = { all: [kind('seats'), answer('equals', 7)] };
    const compiled = toPrisma(rule, { lens, datasource: { provider: 'sqlite' } });
    expect(JSON.stringify(compiled.steps)).toContain('{"answer":{"equals":7}}');
  });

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
    ['a text key, negated', { all: [kind('note'), answer('notStartsWith', 'Pay')] }, []],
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
    ['a number equal', { all: [kind('seats'), answer('equals', 7)] }, [4]],
    ['a number, or another', { all: [kind('seats'), answer('in', [7, 8])] }, [4]],
    ['a number, negated', { all: [kind('seats'), answer('notEquals', 7)] }, []],
    ['a number not in a range', { all: [kind('seats'), answer('notBetween', [1, 5])] }, [4]],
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

  test('a key matched in any case holds nothing', async () => {
    const loose = {
      all: [
        { ...(kind('topics') as object), caseInsensitive: true } as Condition,
        answer('contains', 'Pay'),
      ],
    };
    expect((await underLens(loose)).where).toContain('string_contains');
  });

  test('a clamp is typed and checked as a rule is', async () => {
    const under = (where: Condition) => ({ parent: lens, root: { where } });
    const mistyped = {
      ...(answer('notContains', 'Pay') as object),
      coerceType: 'Int',
    } as Condition;
    for (const where of [
      mistyped,
      { all: [kind('topics'), mistyped] },
      { all: [kind('topics'), answer('startsWith', 'P')] },
    ]) {
      expect(validateNarrowing(under(where)).ok).toBe(false);
      expect(validateRuleInLens(true, under(where)).ok).toBe(false);
      expect(() => toPrisma(true, { lens: under(where) })).toThrow();
      expect(() => toSql(true, { lens: under(where) })).toThrow();
    }
    const held = under({ all: [kind('topics'), answer('notContains', 'Pay')] });
    expect(validateNarrowing(held).ok).toBe(true);
    expect(await rails.run(true, { lens: held })).toEqual(agree([1, 5]));
  });

  test('a key a clamp holds answers as one the rule holds', async () => {
    const nested = {
      parent: lens,
      root: {
        where: { all: [kind('topics'), { field: 'id', operator: 'greaterThan', value: 0 }] },
      },
    } as LensNarrowing;
    expect(await rails.run(answer('contains', 'Pay'), { lens: nested })).toEqual(agree([2]));
    expect(await rails.run(answer('notContains', 'Payroll'), { lens: nested })).toEqual(
      agree([2, 5]),
    );
    for (const misfit of [answer('contains', 5), answer('startsWith', 'P')])
      expect(validateRuleInLens(misfit, nested).ok).toBe(false);
  });

  test('a key held in the filter of an array rule types its condition', async () => {
    const related = { parent: lens, root: { relations: { org: { relations: { users: {} } } } } };
    const users = (condition: Condition) =>
      ({
        field: 'org.users',
        arrayOperator: 'any',
        filter: kind('topics'),
        condition,
      }) as Condition;
    const rule = users(answer('notContains', 'Payroll'));
    const { check: checked, prisma } = await rails.run(rule, { lens: related });
    expect(prisma).toEqual(checked);
    expect(validateRuleInLens(users(answer('contains', 5)), related).errors[0]?.code).toBe(
      'invalid_value',
    );
  });

  test('an array or a sum reads the items its key gives', () => {
    const codes = (held: string, rule: object) =>
      validateRuleInLens(
        { all: [kind(held), { field: 'answer', ...rule } as Condition] },
        lens,
      ).errors.map(({ code }) => code);
    const sum = { aggregate: { mode: 'sum' }, operator: 'greaterThan', value: 5 };
    expect(codes('topics', { arrayOperator: 'notEmpty' })).toEqual([]);
    expect(codes('seats', { arrayOperator: 'empty' })).toEqual(['invalid_array_operator']);
    expect(codes('seats', { field: 'answer.x', arrayOperator: 'empty' })).toEqual(['not_in_lens']);
    expect(codes('seats', sum)).toEqual(['invalid_array_operator']);
    expect(codes('topics', sum)).toEqual(['aggregate_kind_mismatch']);
    expect(codes('topics', { ...sum, coerceType: 'Int' })).toEqual([]);
    const empty = {
      all: [kind('seats'), { field: 'answer', arrayOperator: 'empty' }],
    } as Condition;
    expect(() => toPrisma(empty, { lens })).toThrow('not a list');
    expect(() => toSql(empty, { lens })).toThrow('not a list');
  });

  test('a column of an outer row is checked too', () => {
    const related = { parent: lens, root: { relations: { posts: {} } } };
    const code = (rule: object) =>
      validateRuleInLens(
        { field: 'posts', arrayOperator: 'any', condition: rule } as Condition,
        related,
      ).errors[0]?.code;
    expect(code({ field: '$$.topics', operator: 'startsWith', value: 'P' })).toBe(
      'operator_kind_mismatch',
    );
    expect(code({ field: '$$.topics', operator: 'contains', value: 3 })).toBe('invalid_value');
    expect(code({ field: '$$.topics', operator: 'contains', value: 'P' })).toBeUndefined();
  });

  test('a key held in one arm says nothing of another', async () => {
    const has = answer('contains', 'Pay');
    const rule = { any: [{ all: [kind('topics'), has] }, has] };
    expect((await underLens(rule)).where).toContain('string_contains');
    expect(await rails.run(rule, { lens })).toEqual(agree([2, 3]));
  });

  test('a rule never names a list type itself', () => {
    const typed = { ...(answer('contains', 'a') as object), coerceType: 'String[]' };
    expect(validateRule(typed).errors[0]?.code).toBe('invalid_coerce_type');
  });

  test('a type its key does not give, and a path into a known type, are refused', () => {
    const code = (rule: object, held = 'topics') =>
      validateRuleInLens({ all: [kind(held), rule as Condition] }, lens).errors[0]?.code;
    for (const coerceType of ['Decimal', 'BigInt', 'DateTime'])
      expect(code({ ...(answer('contains', 'a') as object), coerceType })).toBe(
        'invalid_coerce_type',
      );
    expect(code({ field: 'answer.length', operator: 'equals', value: 2 })).toBe('not_in_lens');
    const inside = { field: 'answer.sub', operator: 'contains', value: 'a' };
    expect(code(inside, 'unlisted')).toBeUndefined();
    expect(code({ field: 'answer', dateOperator: 'isToday' })).toBe('operator_kind_mismatch');
  });

  test("a later layer's where reads a key held above it", () => {
    const above = { parent: lens, root: { where: kind('topics') } };
    const layer = (where: Condition) => validateNarrowing({ parent: above, root: { where } });
    expect(layer(answer('notContains', 'HR')).errors).toEqual([]);
    expect(layer(answer('greaterThan', 5)).errors[0]?.code).toBe('operator_kind_mismatch');
  });

  test("a source's queries both read the held type", () => {
    const where = { all: [kind('topics'), answer('contains', 'Pay')] };
    const [query] = toSourceQueries({ parent: lens, root: { sources: { name: where } } });
    expect(JSON.stringify(query.prisma.where)).not.toContain('string_contains');
    expect(query.sql.sql).toContain('@>');
    expect(query.sql.sql).not.toContain('LIKE');
  });

  test("a source's where reads a key its own layer holds", () => {
    const layer = (where: Condition) => ({
      parent: lens,
      root: { where: kind('topics'), sources: { name: where } },
    });
    expect(validateNarrowing(layer(answer('notContains', 'HR'))).errors).toEqual([]);
    expect(toSourceQueries(layer(answer('notContains', 'HR')))).toHaveLength(1);
    const misfit = validateNarrowing(layer(answer('greaterThan', 5))).errors;
    expect(misfit.map(({ path }) => path)).toEqual(['root.sources.name']);
  });

  test('coerceRule leaves a Json column as it was', () => {
    const rule = { all: [kind('topics'), answer('contains', 'Pay')] };
    expect(coerceRule(rule, lens)).toEqual({
      all: [{ ...(kind('topics') as object), coerceType: 'String' }, rule.all[1]],
    } as Condition);
  });
});
