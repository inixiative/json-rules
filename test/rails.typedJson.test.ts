import { beforeAll, describe, expect, test } from 'bun:test';
import type { Condition } from '../index';
import {
  bindRule,
  check,
  createLens,
  describeRule,
  toPrisma,
  toSourceQueries,
  toSql,
  validateRule,
  validateRuleInLens,
} from '../index';
import { agree, map, openRails } from './rails/harness';

const SEED = `
UPDATE users SET topics = '["Payroll","HR"]', answers = '[true,null]', picks = '["a"]' WHERE id = 1;
UPDATE users SET topics = '["Pay"]', answers = '[false]', picks = '["b"]' WHERE id = 2;
UPDATE users SET topics = '[]' WHERE id = 3;
UPDATE users SET topics = 'null', picks = '[7,8]' WHERE id = 4;
UPDATE users SET visits = '["2026-01-01"]' WHERE id = 1;
UPDATE users SET kind = 'topics', answer = '["Payroll","HR"]' WHERE id = 1;
UPDATE users SET kind = 'topics', answer = '["Pay"]' WHERE id = 2;
UPDATE users SET kind = 'note', answer = '"Payroll"' WHERE id = 3;
UPDATE users SET kind = 'seats', answer = '7' WHERE id = 4;
UPDATE users SET kind = 'topics' WHERE id = 5;
`;

const jsonTypes = {
  User: {
    answer: { topics: 'String[]', note: 'String', seats: 'Int', due: 'DateTime' },
    picks: { topics: 'String', seats: 'Int' },
  },
} as const;
const typed = { ...map, jsonTypes };
const lens = { maps: { app: typed }, mapName: 'app', model: 'User' };
const schema = { map: typed, model: 'User' };

let rails: Awaited<ReturnType<typeof openRails>>;
beforeAll(async () => {
  rails = await openRails(SEED);
});

const on =
  (field: string) =>
  (operator: string, value?: unknown): Condition =>
    ({ field, operator, ...(value === undefined ? {} : { value }) }) as Condition;
const [topics, answers, picks, answer] = ['topics', 'answers', 'picks', 'answer'].map(on);
const under = (key: string, ...rules: Condition[]): Condition => ({
  all: [on('kind')('equals', key), ...rules],
});
const prisma = (rule: Condition, options: object = {}) =>
  JSON.stringify(toPrisma(rule, { ...schema, ...options }).steps);
const sql = (rule: Condition) => toSql(rule, schema).sql;
const codes = (rule: Condition) => validateRuleInLens(rule, lens).errors.map(({ code }) => code);

describe('every rail finds the same rows', () => {
  const cases: Array<[string, Condition, number[]]> = [
    ['a list has an item, not text in one', topics('contains', 'Pay'), [2]],
    ['has not', topics('notContains', 'Payroll'), [2, 3, 4, 5]],
    ['has any of', { any: [topics('contains', 'Pay'), topics('contains', 'HR')] }, [1, 2]],
    ['has all of', { all: [topics('contains', 'Payroll'), topics('contains', 'HR')] }, [1]],
    ['is empty', topics('isEmpty'), [3, 4, 5]],
    ['is not empty', topics('notEmpty'), [1, 2]],
    ['exists', topics('exists'), [1, 2, 3]],
    ['equals a whole list', topics('equals', ['Pay']), [2]],
    ['equals one of several', topics('in', [['Pay'], []]), [2, 3]],
    ['a list of booleans', answers('contains', true), [1]],
    ['a whole list holding null', answers('equals', [true, null]), [1]],
    ['a key says it is a list', under('topics', answer('contains', 'Pay')), [2]],
    [
      'names in brackets',
      { all: [on('["kind"]')('equals', 'topics'), on('["answer"]')('contains', 'Pay')] },
      [2],
    ],
    ['a key says it is a list, has not', under('topics', answer('notContains', 'Payroll')), [2, 5]],
    [
      'a key reaches a group beside it',
      under('topics', { any: [answer('contains', 'Pay'), answer('contains', 'HR')] }),
      [1, 2],
    ],
    ['a key says it is text', under('note', answer('contains', 'Pay')), [3]],
    ['a key says it is a number', under('seats', answer('equals', 7)), [4]],
    ['a number, or another', under('seats', answer('in', [7, 8])), [4]],
    ['a number above', under('seats', answer('greaterThan', 5)), [4]],
    ['a number not between', under('seats', answer('notBetween', [1, 5])), [4]],
    ['no key', answer('contains', 'Payroll'), [1, 3]],
    ['a key in another arm', { any: [under('topics'), answer('contains', 'Pay')] }, [1, 2, 3, 5]],
    ['a key gives the items of a list', under('topics', picks('contains', 'a')), [1]],
    ['number items', under('seats', picks('contains', 7)), [4]],
    ['a list with no key', picks('notContains', 'a'), [2, 3, 4, 5]],
  ];
  for (const [name, rule, ids] of cases)
    test(name, async () => {
      expect(codes(rule)).toEqual([]);
      expect(await rails.run(rule, { lens })).toEqual(agree(ids));
    });

  test('the complement of a comparison on a known number', async () => {
    const rule = {
      if: under('seats', answer('greaterThan', 5)),
      then: false,
      else: true,
    } as Condition;
    expect(describeRule(rule, lens).supportedTargets).toContain('toPrisma');
    expect(await rails.run(rule, { lens })).toEqual(agree([1, 2, 3, 5]));
  });
});

test('text a key names is negated in SQL, and has no Prisma form', () => {
  for (const operator of ['notContains', 'notStartsWith', 'notEndsWith']) {
    const rule = under('note', answer(operator, 'Pay'));
    expect(() => toPrisma(rule, { lens })).toThrow('other types');
    expect(sql(rule)).toContain('NOT (');
  }
  const without = { if: under('note', answer('contains', 'Pay')), then: false } as Condition;
  expect(() => toPrisma(without, { lens })).toThrow('other types');
});

test('validateRule takes an item a list may hold', () => {
  const ok = (field: string, value: unknown) =>
    validateRule({ field, operator: 'contains', value } as Condition, schema).ok;
  expect([ok('answers', true), ok('meta', 7)]).toEqual([true, true]);
  expect([ok('tags', 7), ok('meta', Number.NaN), ok('name', 7)]).toEqual([false, false, false]);
});

describe('a coerceType on a known type', () => {
  const as = (coerceType: string, rule: Condition) =>
    ({ ...(rule as object), coerceType }) as Condition;

  test('that contradicts it compiles nowhere, as on any column', () => {
    for (const rule of [
      as('String', answers('notContains', true)),
      as('String', picks('contains', 'a')),
      under('note', as('Int', answer('notBetween', [1, 5]))),
      under('seats', as('String', answer('equals', '7'))),
    ])
      for (const target of ['toPrisma', 'toSql'] as const) {
        expect(validateRule(rule, { ...schema, target }).ok).toBe(false);
        for (const options of [{ lens }, schema])
          expect(() => (target === 'toSql' ? toSql : toPrisma)(rule, options)).toThrow('overrides');
      }
  });

  test('that repeats it reads the value as it', async () => {
    const rule = under('seats', as('Int', answer('equals', '7')));
    expect(await rails.run(rule, { lens })).toEqual(agree([4]));
  });

  test('of Json, the column itself, leaves the type to decide', async () => {
    const rule = under('seats', as('Json', answer('equals', 7)));
    expect(await rails.run(rule, { lens })).toEqual(agree([4]));
    expect(codes(under('seats', as('Json', answer('equals', '7'))))).toEqual(['invalid_value']);
  });
});

describe('a type with a ?: a null item can be looked for', () => {
  const TYPES = { String: 'a', Boolean: true, Int: 7, Float: 1.5, DateTime: '2026-01-01' };
  const nullable = {
    maps: {
      app: {
        ...map,
        jsonTypes: {
          User: {
            answer: {
              ...Object.fromEntries(Object.keys(TYPES).map((type) => [type, `${type}?[]`])),
              one: 'Int?',
            },
            picks: { one: 'Int?' },
          },
        },
      },
    },
    mapName: 'app',
    model: 'User',
  } as unknown as typeof lens;

  test('on every type', async () => {
    for (const [type, value] of Object.entries(TYPES)) {
      const own = await openRails(`
UPDATE users SET kind = '${type}';
UPDATE users SET answer = '${JSON.stringify([value, null])}' WHERE id = 1;
UPDATE users SET answer = '${JSON.stringify([value])}' WHERE id = 2;
UPDATE users SET answer = '[]' WHERE id = 3;
UPDATE users SET answer = 'null' WHERE id = 4;
`);
      const has = under(type, answer('contains', null));
      const hasNot = under(type, answer('notContains', null));
      expect(await own.run(has, { lens: nullable }), type).toEqual(agree([1]));
      expect(await own.run(hasNot, { lens: nullable }), type).toEqual(agree([2, 3, 4, 5]));
      const flipped = { if: has, then: false } as Condition;
      expect(await own.run(flipped, { lens: nullable }), type).toEqual(agree([2, 3, 4, 5]));
    }
  });

  test('in a tag, and on a list column typed by its key', async () => {
    expect(await rails.run(answers('contains', null), { lens })).toEqual(agree([1]));
    const items = under('one', picks('contains', null));
    expect(validateRuleInLens(items, nullable).ok).toBe(true);
    expect(JSON.stringify(toPrisma(items, { lens: nullable }).steps)).toContain('array_contains');
  });

  test('one value may be null with or without it', () => {
    const none = under('one', answer('equals', null));
    expect(validateRuleInLens(none, nullable).ok).toBe(true);
    expect(codes(under('seats', answer('equals', null)))).toEqual([]);
  });

  test('without it, or with no type to say, only check() looks for one', () => {
    expect(codes(topics('contains', null))).toEqual(['invalid_value']);
    expect(() => toSql(topics('contains', null), { lens })).toThrow("'String?'");
    for (const field of ['meta', 'tags', 'answer', 'meta.list']) {
      const rule = on(field)('contains', null);
      expect(() => toSql(rule, schema)).toThrow('null item');
      expect(() => toPrisma(rule, schema)).toThrow('null item');
    }
    expect(check(topics('contains', null), { topics: ['a', null] })).toBe(true);
    expect(check(topics('contains', null), { topics: ['a'] })).not.toBe(true);
  });

  test('in the SQL of a source query', async () => {
    for (const [operator, ids] of [
      ['contains', [1]],
      ['notContains', [2, 3, 4, 5]],
    ] as const) {
      const [query] = toSourceQueries({
        parent: lens,
        root: { sources: { id: answers(operator, null) } },
      } as never);
      const { rows } = await rails.db.query(query.sql.sql as string, query.sql.params);
      expect((rows as { id: number }[]).map(({ id }) => id).sort()).toEqual([...ids]);
    }
  });

  test('across a bridge both compilers leave it to check()', () => {
    const crm = {
      models: {
        Profile: {
          fields: {
            userId: { kind: 'scalar', type: 'Int' },
            tier: { kind: 'scalar', type: 'String' },
            marks: {
              kind: 'scalar',
              type: 'Json',
              annotations: { jsonArray: { type: 'String?' } },
            },
          },
        },
      },
    };
    for (const cardinality of ['oneToOne', 'oneToMany'] as const) {
      const bridged = createLens({
        maps: { app: typed, crm },
        bridges: [
          {
            endpoints: [
              { fieldMap: 'app', model: 'User', on: 'id' },
              { fieldMap: 'crm', model: 'Profile', on: 'userId' },
            ],
            cardinality,
          },
        ],
        mapName: 'app',
        model: 'User',
      } as never);
      const options = {
        lens: { parent: bridged, root: { relations: { 'crm:Profile': {} } } },
      } as never;
      for (const field of ['tier', 'marks'])
        for (const operator of ['contains', 'notContains']) {
          const far = (
            cardinality === 'oneToOne'
              ? on(`crm:Profile.${field}`)(operator, null)
              : { field: 'crm:Profile', arrayOperator: 'any', condition: on(field)(operator, null) }
          ) as Condition;
          expect(toPrisma(far, options).steps).toEqual([{ operation: 'where', where: {} }]);
          expect(toSql(far, options).sql).toBe('TRUE');
        }
    }
  });

  test('an optional bind nobody supplied is no value, not a null to look for', async () => {
    const rule = (field: string, operator: string) =>
      ({ field, operator, bind: 'item', bindOptional: true }) as Condition;
    for (const field of ['answers', 'topics', 'tags']) {
      const has = rule(field, 'contains');
      expect(await rails.run(has, { lens }), field).toEqual(agree([]));
      const flipped = { if: has, then: false } as Condition;
      expect(await rails.run(flipped, { lens }), field).toEqual(agree([1, 2, 3, 4, 5]));
    }
  });

  test('a bound null is the same null', () => {
    const rule = { field: 'answers', operator: 'contains', bind: 'item' } as Condition;
    const row = { answers: [true, null] };
    expect(check(rule, row, { bindings: { item: null } })).toBe(true);
    expect(check(bindRule(rule, { item: null }), row)).toBe(true);
    expect(sql(bindRule(rule, { item: null }))).toBe(sql(answers('contains', null)));
  });
});

describe('a search an index serves', () => {
  test('a list is looked in for its item alone', () => {
    for (const rule of [topics('contains', 'Pay'), under('topics', answer('contains', 'Pay'))]) {
      expect(prisma(rule)).toContain('{"array_contains":["Pay"]}');
      expect(prisma(rule)).not.toContain('string_contains');
      expect(sql(rule)).toContain('@>');
      expect(sql(rule)).not.toContain('LIKE');
    }
  });

  test('so is one whose key only a clamp holds', () => {
    const narrowed = { parent: lens, root: { where: on('kind')('equals', 'topics') } };
    const { steps } = toPrisma(answer('contains', 'Pay'), { lens: narrowed });
    expect(JSON.stringify(steps)).not.toContain('string_contains');
  });

  test('a key matched in any case, or in another arm, says nothing', () => {
    const has = answer('contains', 'Pay');
    const loose = { field: 'kind', operator: 'equals', value: 'topics', caseInsensitive: true };
    for (const rule of [{ all: [loose as Condition, has] }, { any: [under('topics'), has] }])
      expect(prisma(rule)).toContain('string_contains');
  });

  test('a number search names the type', () => {
    expect(prisma(answer('equals', 7))).toContain('{"equals":7}');
    const equals = under('seats', answer('equals', 7));
    expect(prisma(equals)).toContain('{"answer":{"gte":7,"lte":7}}');
    expect(sql(equals)).toContain(`= 'number' AND`);
    expect(sql(under('seats', answer('greaterThan', 5)))).toContain(`= 'number' AND`);
    // SQLite and MySQL have no range over a whole Json column in Prisma.
    expect(prisma(equals, { datasource: { provider: 'sqlite' } })).toContain('{"equals":7}');
  });
});

describe('what the type rules out is refused', () => {
  const refused: Array<[string, Condition, string]> = [
    ['text operators on a list', topics('startsWith', 'P'), 'operator_kind_mismatch'],
    ['an order on a list', topics('greaterThan', 'P'), 'operator_kind_mismatch'],
    ['a number in a list of text', topics('contains', 5), 'invalid_value'],
    ['one item compared with a whole list', topics('equals', 'Pay'), 'invalid_value'],
    ['items where lists are listed', topics('in', ['Pay']), 'invalid_value'],
    [
      'text operators on a list its key names',
      under('topics', answer('startsWith', 'P')),
      'operator_kind_mismatch',
    ],
    ['text for a number', under('seats', answer('equals', '7')), 'invalid_value'],
    ['text for number items', under('seats', picks('contains', 'a')), 'invalid_value'],
  ];
  for (const [name, rule, code] of refused)
    test(name, () => {
      expect(codes(rule)).toContain(code);
      expect(describeRule(rule, lens).supportedTargets).not.toContain('toSql');
      for (const target of ['toSql', 'toPrisma'] as const)
        expect(validateRule(rule, { ...schema, target }).ok).toBe(false);
      expect(() => toPrisma(rule, schema)).toThrow();
      expect(() => toSql(rule, schema)).toThrow();
    });

  test("a clamp that doesn't fit", () => {
    const narrowed = { parent: lens, root: { where: topics('startsWith', 'P') } };
    expect(validateRuleInLens(true, narrowed).ok).toBe(false);
    expect(() => toPrisma(true, { lens: narrowed })).toThrow();
  });

  test('a type JSON has not', () => {
    const wrong = { ...map, jsonTypes: { User: { picks: { topics: 'String[]' } } } } as const;
    expect(() =>
      toPrisma(under('topics', picks('contains', 'a')), { map: wrong, model: 'User' }),
    ).toThrow('not a type a list in JSON holds');
  });
});

test('dates in JSON are compared by check() alone', () => {
  const after = { field: 'answer', dateOperator: 'after', value: '2026-01-01' } as Condition;
  for (const rule of [on('visits')('contains', '2026-01-01'), under('due', after)]) {
    expect(codes(rule)).toEqual([]);
    expect(validateRule(rule, { ...schema, target: 'toSql' }).ok).toBe(false);
    expect(() => toPrisma(rule, schema)).toThrow('holds dates in JSON');
    expect(() => toSql(rule, schema)).toThrow('holds dates in JSON');
  }
  expect(check(under('due', after), { kind: 'due', answer: '2026-02-01' })).toBe(true);
  expect(() => toSql(on('visits')('isEmpty'), schema)).not.toThrow();
});
