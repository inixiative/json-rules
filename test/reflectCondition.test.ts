import { describe, expect, test } from 'bun:test';
import { type CheckOptions, type Condition, check, reflectCondition } from '../index';
import { mulberry32 } from './fuzz/mulberry32';

// `actor:User` and `context:Account` are known; `rounds`, `state`, `list` are not yet.
const known = {
  'actor:User': { id: 'u1', role: 'admin', age: 40, teams: ['red'] },
  'context:Account': { region: 'CA', limit: 5, opened: '2026-01-10T00:00:00.000Z' },
};
const unknown = ['rounds', 'state', 'list'];
const reflect = (rule: unknown, options: CheckOptions = {}, row = known) =>
  reflectCondition(rule as Condition, row, { unknown, ...options });

const isAdmin = { field: 'actor:User.role', operator: 'equals', value: 'admin' };
const isTexas = { field: 'context:Account.region', operator: 'equals', value: 'TX' };
const manyRounds = { field: 'rounds', operator: 'greaterThan', value: 3 };

describe('reflectCondition: a rule with part of its row known', () => {
  test('a test that reads only what is known becomes its answer', () => {
    expect(reflect(isAdmin)).toBe(true);
    expect(reflect(isTexas)).toBe(false);
    expect(reflect({ field: 'context:Account.plan', operator: 'exists' })).toBe(false);
  });

  test('groups and `if` fold round what is left', () => {
    expect(reflect({ all: [isAdmin, manyRounds] })).toEqual(manyRounds as never);
    expect(reflect({ all: [isTexas, manyRounds] })).toBe(false);
    expect(reflect({ any: [{ all: [isTexas, manyRounds] }, isTexas] })).toBe(false);
    expect(reflect({ if: isAdmin, then: manyRounds, else: false })).toEqual(manyRounds as never);
    expect(reflect({ if: isTexas, then: false })).toBe(true);
    expect(reflect({ if: manyRounds, then: isTexas, else: isTexas })).toBe(false);
  });

  test("a decided group's `error` goes with it, and stays on one that is not", () => {
    expect(reflect({ all: [isTexas, manyRounds], error: 'no' })).toBe(false);
    expect(reflect({ any: [isAdmin, manyRounds], error: 'no' })).toBe(true);
    const open = { all: [isAdmin, manyRounds], error: 'no' };
    expect(reflect(open)).toMatchObject({ error: 'no' });
  });

  test('the branch a known test rules out is not read', () => {
    const broken = { field: 'context:Account.region', operator: 'between', value: 'nonsense' };
    expect(() => reflect(broken)).toThrow();
    expect(reflect({ if: isTexas, then: { all: [broken, manyRounds] }, else: manyRounds })).toEqual(
      manyRounds as never,
    );
  });

  test('a known value is written into the test it is compared in', () => {
    expect(
      reflect({ field: 'rounds', operator: 'lessThan', path: 'context:Account.limit' }),
    ).toEqual({
      field: 'rounds',
      operator: 'lessThan',
      value: 5,
    });
    expect(
      reflect({ field: 'state', operator: 'in', bind: 'states' }, { bindings: { states: ['CA'] } }),
    ).toEqual({ field: 'state', operator: 'in', value: ['CA'] });
  });

  test('a known value on the left is turned round, or refused', () => {
    const turned = (operator: string) =>
      reflect({ field: 'context:Account.limit', operator, path: 'rounds' });
    expect(turned('equals')).toEqual({ field: 'rounds', operator: 'equals', value: 5 });
    expect(turned('lessThan')).toEqual({ field: 'rounds', operator: 'greaterThan', value: 5 });
    expect(turned('greaterThanEquals')).toEqual({
      field: 'rounds',
      operator: 'lessThanEquals',
      value: 5,
    });
    expect(() => turned('in')).toThrow("write the test with 'rounds' as its field");
    const teams = {
      field: 'actor:User.teams',
      arrayOperator: 'any',
      condition: { field: '$', operator: 'equals', path: 'state' },
    };
    expect(() => reflect(teams)).toThrow("the list 'actor:User.teams' is known");
  });

  test('an item of an unknown list may read what is known', () => {
    const mine = (condition: unknown) => ({ field: 'list', arrayOperator: 'any', condition });
    expect(reflect(mine({ field: 'owner', operator: 'equals', path: 'actor:User.id' }))).toEqual(
      mine({ field: 'owner', operator: 'equals', value: 'u1' }) as never,
    );
    expect(
      reflect(
        mine({
          all: [
            { ...isAdmin, field: '$$.actor:User.role' },
            { field: 'n', operator: 'equals', value: 1 },
          ],
        }),
      ),
    ).toEqual(mine({ field: 'n', operator: 'equals', value: 1 }) as never);
    const nobody = { ...isAdmin, field: '$$.actor:User.role', value: 'nobody' };
    expect(reflect(mine(nobody))).toBe(false);
    // An empty list has no item, so `any` of `true` still depends on the list.
    expect(reflect(mine({ ...isAdmin, field: '$$.actor:User.role' }))).toEqual(mine(true) as never);
  });

  test('an unknown path covers what is under it and what it is part of', () => {
    const at = (field: string) =>
      reflectCondition({ field, operator: 'exists' } as Condition, {}, { unknown: ['meta.size'] });
    expect(at('meta.size.width')).toEqual({
      field: 'meta.size.width',
      operator: 'exists',
    } as never);
    expect(at('meta')).toEqual({ field: 'meta', operator: 'exists' } as never);
    expect(at('meta.sizes')).toBe(false);
  });

  test('what `known` does not carry reads as check() reads it', () => {
    const notAdmin = { ...isAdmin, operator: 'notEquals' };
    expect(reflect(notAdmin, {}, {} as never)).toBe(true);
    const isOwner = { field: 'state', operator: 'equals', path: 'actor:User.id' };
    expect(reflect(isOwner, {}, {} as never)).toEqual({
      field: 'state',
      operator: 'equals',
      value: null,
    });
    expect(reflect(isOwner, { absent: 'unknown' }, {} as never)).toBe(false);
  });

  test('an empty known value is no value to look for in a list, not a null item', () => {
    const row = { tags: [], other: null };
    const contains = (field: string, operator: string) =>
      reflectCondition({ field, operator, path: 'other' } as Condition, row, { unknown });
    expect(contains('tags', 'notContains')).toBe(false);
    expect(contains('state', 'contains')).toBe(false);
    expect(contains('state', 'notContains')).toEqual({ field: 'state', operator: 'notExists' });
  });

  test('a required bind nobody supplied throws once its test is answered, and stays until then', () => {
    expect(() => reflect({ field: 'actor:User.id', operator: 'equals', bind: 'id' })).toThrow(
      'Missing binding',
    );
    const open = { field: 'state', operator: 'equals', bind: 'id' };
    expect(reflect(open)).toEqual(open as never);
  });

  test('neither the rule nor the row is changed', () => {
    const rule = {
      all: [isAdmin, { field: 'rounds', operator: 'lessThan', path: 'context:Account.limit' }],
    };
    const before = structuredClone({ rule, known });
    reflect(rule);
    expect({ rule, known }).toEqual(before as never);
  });
});

describe('reflectCondition: the unknown part alone answers what the whole row would', () => {
  const next = mulberry32(20261230);
  const pick = <T>(items: readonly T[]): T => items[Math.floor(next() * items.length)] as T;
  const VALUES = [null, 1, 2, 3, 'a', 'b', '2026-01-02', true, ['a', 'b'], [1, null], []] as const;
  const KNOWN = ['k1', 'k2', 'k:M.x'];
  const UNKNOWN = ['u1', 'u2', 'm.x'];
  const FIELD_OPERATORS = [
    'equals',
    'notEquals',
    'lessThan',
    'lessThanEquals',
    'greaterThan',
    'greaterThanEquals',
    'contains',
    'notContains',
    'startsWith',
    'notStartsWith',
    'exists',
    'notExists',
    'isEmpty',
    'notEmpty',
  ];
  const NO_VALUE = ['exists', 'notExists', 'isEmpty', 'notEmpty'];

  const leaf = (nested: boolean): unknown => {
    const field = nested ? pick(['n', '$.n', '$$.k1', '$$.u1']) : pick([...KNOWN, ...UNKNOWN]);
    const operator = pick(FIELD_OPERATORS);
    if (NO_VALUE.includes(operator)) return { field, operator };
    const source = pick([
      { value: pick(VALUES.filter((value) => value !== null)) },
      { value: null },
      { path: pick([...KNOWN, ...UNKNOWN]) },
      { bind: 'b' },
      ...(nested ? [{ path: '$.n' }, { path: '$$.k2' }] : []),
    ]);
    return { field, operator, ...source, ...(next() < 0.15 && { caseInsensitive: true }) };
  };
  const rule = (depth: number, nested = false): unknown => {
    const kind = depth === 0 ? 'leaf' : pick(['leaf', 'all', 'any', 'if', 'array', 'aggregate']);
    const arms = () =>
      Array.from({ length: 1 + Math.floor(next() * 3) }, () => rule(depth - 1, nested));
    if (kind === 'all' || kind === 'any')
      return { [kind]: arms(), ...(next() < 0.2 && { error: 'e' }) };
    if (kind === 'if')
      return {
        if: rule(depth - 1, nested),
        then: rule(depth - 1, nested),
        ...(next() < 0.5 && { else: rule(depth - 1, nested) }),
      };
    if (kind === 'array' && !nested) {
      const arrayOperator = pick(['any', 'all', 'none', 'atLeast', 'empty']);
      return {
        field: pick(['kl', 'ul']),
        arrayOperator,
        ...(arrayOperator !== 'empty' && { condition: rule(depth - 1, true) }),
        ...(arrayOperator === 'atLeast' && { count: 1 }),
      };
    }
    if (kind === 'aggregate' && !nested)
      return {
        field: pick(['kl', 'ul']),
        aggregate: { mode: 'sum', field: 'q' },
        operator: 'greaterThan',
        ...pick([{ value: 2 }, { path: 'k1' }, { path: 'u1' }]),
        condition: rule(depth - 1, true),
      };
    return leaf(nested);
  };
  const list = () =>
    Array.from({ length: Math.floor(next() * 3) }, () => ({ n: pick(VALUES), q: pick([1, 2, 3]) }));
  const maybe = (key: string, value: unknown) => (next() < 0.2 ? {} : { [key]: value });

  const outcome = (run: () => unknown): unknown => {
    try {
      return run() === true;
    } catch {
      return 'throws';
    }
  };

  test.each(['null', 'unknown'] as const)('absent: %s', (absent) => {
    let compared = 0;
    let decided = 0;
    for (let i = 0; i < 15_000; i++) {
      const condition = rule(3) as Condition;
      const knownRow = {
        ...maybe('k1', pick(VALUES)),
        ...maybe('k2', pick(VALUES)),
        ...maybe('k:M', maybe('x', pick(VALUES))),
        kl: list(),
      };
      const unknownRow = {
        ...maybe('u1', pick(VALUES)),
        ...maybe('u2', pick(VALUES)),
        ...maybe('m', maybe('x', pick(VALUES))),
        ul: list(),
      };
      const options = { bindings: { b: pick(VALUES) as never }, absent };
      const whole = outcome(() =>
        check(condition, { ...knownRow, ...unknownRow } as never, options),
      );
      let left: Condition;
      try {
        left = reflectCondition(condition, knownRow, {
          ...options,
          unknown: ['u1', 'u2', 'm', 'ul'],
        });
      } catch {
        continue;
      }
      if (whole === 'throws') continue;
      compared++;
      if (typeof left === 'boolean') decided++;
      const alone = outcome(() => check(left, unknownRow as never, { absent }));
      if (alone !== whole)
        throw new Error(
          JSON.stringify({ condition, knownRow, unknownRow, options, left, whole, alone }, null, 1),
        );
    }
    expect(compared).toBeGreaterThan(9_000);
    expect(decided).toBeGreaterThan(1_000);
  });
});
