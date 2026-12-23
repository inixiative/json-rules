import { describe, expect, test } from 'bun:test';
import { type Condition, check, coerceRule, type Lens, Operator, validateRule } from '../index';

const codes = (rule: unknown) =>
  validateRule(rule, { positive: 'guardedExclusions' }).errors.map((issue) => issue.code);
const exists = { field: 'branch', operator: Operator.exists };
const notMain = { field: 'branch', operator: Operator.notEquals, value: 'main' };
const notIn = { field: 'branch', operator: Operator.notIn, value: ['main', 'release'] };

describe("validateRule positive: 'guardedExclusions': a literal exclusion beside its own exists", () => {
  test('is refused under strict, accepted here, and never holds on a missing value', () => {
    for (const exclusion of [notMain, notIn]) {
      const guarded = { all: [exists, exclusion] };
      expect(validateRule(guarded, { positive: 'strict' }).ok).toBe(false);
      expect(codes(guarded)).toEqual([]);
      expect(codes({ all: [exclusion, exists] })).toEqual([]);
      expect(check(guarded, { branch: 'feature' })).toBe(true);
      for (const row of [{}, { branch: undefined }, { branch: null }, { branch: 'main' }])
        expect(check(guarded, row)).not.toBe(true);
    }
  });

  test('takes strings, booleans and finite numbers, and nothing else', () => {
    for (const value of ['main', '', true, false, 0, 1.5])
      expect(codes({ all: [exists, { ...notMain, value }] })).toEqual([]);
    for (const value of [
      null,
      Number.NaN,
      Number.POSITIVE_INFINITY,
      1n,
      new Date(0),
      { value: 'main' },
      ['main'],
    ])
      expect(codes({ all: [exists, { ...notMain, value }] })).not.toEqual([]);
    for (const value of [[], ['main', null], [undefined], new Array(1), 'main'])
      expect(codes({ all: [exists, { ...notIn, value }] })).not.toEqual([]);
  });

  test('is accepted as coerceRule saves it, and a coerceType never lets a missing value through', () => {
    const lens: Lens = {
      maps: {
        app: {
          models: { Commit: { fields: { branch: { kind: 'scalar', type: 'String' } } } },
        },
      },
      mapName: 'app',
      model: 'Commit',
    };
    for (const exclusion of [notMain, notIn]) {
      const saved = coerceRule({ all: [exists, exclusion] } as Condition, lens);
      expect(saved).toEqual({
        all: [
          { ...exists, coerceType: 'String' },
          { ...exclusion, coerceType: 'String' },
        ],
      } as Condition);
      expect(codes(saved)).toEqual([]);
      expect(check(saved, { branch: 'feature' })).toBe(true);
      for (const row of [{}, { branch: undefined }, { branch: null }, { branch: 'main' }])
        expect(check(saved, row)).not.toBe(true);
    }
    expect(codes({ all: [{ ...notMain, coerceType: 'String' }] })).toEqual(['notPositive']);
    expect(codes({ all: [exists, { ...notMain, coerceType: 'Nope' }] })).not.toEqual([]);
  });

  test('is refused without its own plain exists in the outer all', () => {
    for (const rule of [
      notMain,
      { all: [notMain] },
      { any: [exists, notMain] },
      { all: [{ field: 'author', operator: Operator.exists }, notMain] },
      { all: [{ any: [exists, { ...exists, field: 'author' }] }, notMain] },
      { all: [exists, { any: [notMain, { ...exists, field: 'author' }] }] },
      { all: [exists, { all: [notMain] }] },
      { all: [{ all: [exists] }, notMain] },
      { any: [{ all: [exists, notMain] }] },
    ])
      expect(codes(rule)).toEqual(['notPositive']);
  });

  test('is refused on a path, a bridge or an outer scope, and with anything but a literal', () => {
    for (const field of ['repo.branch', 'actor:User.id', '$.branch', '$$.branch', '["branch"]'])
      expect(
        codes({
          all: [
            { ...exists, field },
            { ...notMain, field },
          ],
        }),
      ).toContain('notPositive');
    const { value: _value, ...bare } = notMain;
    for (const exclusion of [
      { ...bare, path: 'other' },
      { ...bare, bind: 'other' },
      { ...notMain, caseInsensitive: true },
      Object.defineProperty({ ...bare }, 'value', { value: 'main' }),
    ])
      expect(codes({ all: [exists, exclusion] })).toContain('notPositive');
  });

  test('every other negation stays refused beside an exists', () => {
    for (const other of [
      { field: 'branch', operator: Operator.notContains, value: 'main' },
      { field: 'branch', operator: Operator.notStartsWith, value: 'main' },
      { field: 'branch', operator: Operator.isEmpty },
      { field: 'branch', operator: Operator.notExists },
      { field: 'size', operator: Operator.notBetween, value: [1, 2] },
    ])
      expect(codes({ all: [exists, { field: 'size', operator: Operator.exists }, other] })).toEqual(
        ['notPositive'],
      );
  });

  test('the rest of the rule is judged as before, at its own index', () => {
    const matched = { field: 'owner', operator: Operator.equals, path: 'caller' };
    const { errors } = validateRule(
      { all: [exists, notMain, matched] },
      { positive: 'guardedExclusions' },
    );
    expect(errors.map(({ code, path }) => [code, path])).toEqual([
      ['matchWithoutExists', '$.all[2]'],
    ]);
    expect(codes({ all: [exists, notMain, { ...exists, field: 'owner' }, matched] })).toEqual([]);
    expect(codes({ all: [exists, { ...notMain, valeu: 'x' }] })).toContain('unknown_key');
  });
});
