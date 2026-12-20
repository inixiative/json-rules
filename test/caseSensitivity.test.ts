import { afterEach, describe, expect, test } from 'bun:test';
import { engineGlobals } from '@inixiative/globals';
import { check, Operator, toPrisma, toSql } from '../index';
import { getWhere } from './fixtures/helpers';

describe('caseInsensitive flag — in-memory check()', () => {
  const row = { name: 'Cisco Systems' };

  test('default (case-sensitive) does not match differing case', () => {
    expect(check({ field: 'name', operator: Operator.contains, value: 'cisco' }, row)).not.toBe(
      true,
    );
    expect(
      check({ field: 'name', operator: Operator.equals, value: 'cisco systems' }, row),
    ).not.toBe(true);
  });

  test('caseInsensitive:true matches differing case', () => {
    expect(
      check(
        { field: 'name', operator: Operator.contains, value: 'cisco', caseInsensitive: true },
        row,
      ),
    ).toBe(true);
    expect(
      check(
        { field: 'name', operator: Operator.equals, value: 'cisco systems', caseInsensitive: true },
        row,
      ),
    ).toBe(true);
    expect(
      check(
        { field: 'name', operator: Operator.notContains, value: 'oracle', caseInsensitive: true },
        row,
      ),
    ).toBe(true);
    expect(
      check(
        {
          field: 'name',
          operator: Operator.notEquals,
          value: 'cisco systems',
          caseInsensitive: true,
        },
        row,
      ),
    ).not.toBe(true);
    expect(
      check(
        { field: 'name', operator: Operator.startsWith, value: 'cisco', caseInsensitive: true },
        row,
      ),
    ).toBe(true);
    expect(
      check(
        { field: 'name', operator: Operator.endsWith, value: 'SYSTEMS', caseInsensitive: true },
        row,
      ),
    ).toBe(true);
  });

  test('caseInsensitive:true is a no-op on non-string operands', () => {
    expect(
      check(
        { field: 'age', operator: Operator.equals, value: 30, caseInsensitive: true },
        { age: 30 },
      ),
    ).toBe(true);
  });
});

describe('caseInsensitive flag — toPrisma', () => {
  test('caseInsensitive:true emits mode:insensitive', () => {
    expect(
      getWhere(
        toPrisma({
          field: 'name',
          operator: Operator.contains,
          value: 'cisco',
          caseInsensitive: true,
        }),
      ),
    ).toEqual({
      name: { contains: 'cisco', mode: 'insensitive' },
    });
    expect(
      getWhere(
        toPrisma({
          field: 'name',
          operator: Operator.equals,
          value: 'cisco',
          caseInsensitive: true,
        }),
      ),
    ).toEqual({
      name: { equals: 'cisco', mode: 'insensitive' },
    });
    expect(
      getWhere(
        toPrisma({
          field: 'name',
          operator: Operator.notContains,
          value: 'cisco',
          caseInsensitive: true,
        }),
      ),
    ).toEqual({ NOT: { name: { contains: 'cisco', mode: 'insensitive' } } });
  });

  test('default provider is postgresql — mode emitted', () => {
    expect(
      getWhere(
        toPrisma({
          field: 'name',
          operator: Operator.contains,
          value: 'cisco',
          caseInsensitive: true,
        }),
      ),
    ).toEqual({ name: { contains: 'cisco', mode: 'insensitive' } });
  });

  test('no caseInsensitive — no mode', () => {
    expect(
      getWhere(toPrisma({ field: 'name', operator: Operator.contains, value: 'cisco' })),
    ).toEqual({ name: { contains: 'cisco' } });
  });
});

describe('caseInsensitive flag — dialect gating', () => {
  afterEach(() => engineGlobals.reset());

  test('per-call mysql datasource omits mode (collation-driven)', () => {
    expect(
      getWhere(
        toPrisma(
          { field: 'name', operator: Operator.contains, value: 'cisco', caseInsensitive: true },
          { datasource: { provider: 'mysql' } },
        ),
      ),
    ).toEqual({ name: { contains: 'cisco' } });
  });

  test('engineGlobals mysql default omits mode; reset restores postgres', () => {
    engineGlobals.set('jsonRules.prismaOptions.datasource.provider', 'mysql');
    expect(
      getWhere(
        toPrisma({
          field: 'name',
          operator: Operator.contains,
          value: 'cisco',
          caseInsensitive: true,
        }),
      ),
    ).toEqual({ name: { contains: 'cisco' } });

    engineGlobals.reset();
    expect(
      getWhere(
        toPrisma({
          field: 'name',
          operator: Operator.contains,
          value: 'cisco',
          caseInsensitive: true,
        }),
      ),
    ).toEqual({ name: { contains: 'cisco', mode: 'insensitive' } });
  });

  test('a value that is no Prisma provider is refused, set or passed per call', () => {
    expect(() =>
      engineGlobals.set('jsonRules.prismaOptions.datasource.provider', 'postgres' as never),
    ).toThrow(/not a Prisma provider/);
    expect(() =>
      toPrisma(
        { field: 'name', operator: Operator.contains, value: 'cisco', caseInsensitive: true },
        { datasource: { provider: 'postgres' as never } },
      ),
    ).toThrow(/not a Prisma provider/);
  });

  test('per-call datasource overrides engineGlobals', () => {
    engineGlobals.set('jsonRules.prismaOptions.datasource.provider', 'mysql');
    expect(
      getWhere(
        toPrisma(
          { field: 'name', operator: Operator.contains, value: 'cisco', caseInsensitive: true },
          { datasource: { provider: 'postgresql' } },
        ),
      ),
    ).toEqual({ name: { contains: 'cisco', mode: 'insensitive' } });
  });
});

describe('engine-global jsonRules.string.caseInsensitive default', () => {
  const row = { name: 'Cisco Systems' };
  afterEach(() => engineGlobals.reset());

  test('a value of the wrong type is refused when it is set', () => {
    for (const wrong of ['false', 0, null] as never[]) {
      expect(() => engineGlobals.set('jsonRules.string.caseInsensitive', wrong)).toThrow();
      expect(() => engineGlobals.set('jsonRules.string.fuzzy', wrong)).toThrow();
    }
    for (const wrong of [{ maxDistance: '1' }, { maxRatio: Number.NaN }, ['false']] as never[])
      expect(() => engineGlobals.set('jsonRules.string.fuzzy', wrong)).toThrow();
    engineGlobals.set('jsonRules.string.fuzzy', { maxRatio: 0.2 });
  });

  test('off by default — matching is case-sensitive', () => {
    expect(check({ field: 'name', operator: Operator.contains, value: 'cisco' }, row)).not.toBe(
      true,
    );
  });

  test('set true — string ops go insensitive with no per-rule flag', () => {
    engineGlobals.set('jsonRules.string.caseInsensitive', true);
    expect(check({ field: 'name', operator: Operator.contains, value: 'cisco' }, row)).toBe(true);
    expect(
      getWhere(toPrisma({ field: 'name', operator: Operator.contains, value: 'cisco' })),
    ).toEqual({ name: { contains: 'cisco', mode: 'insensitive' } });
    expect(toSql({ field: 'name', operator: Operator.contains, value: 'cisco' }).sql).toContain(
      'LOWER(',
    );
  });

  test('per-rule caseInsensitive:false overrides the global true', () => {
    engineGlobals.set('jsonRules.string.caseInsensitive', true);
    expect(
      check(
        { field: 'name', operator: Operator.contains, value: 'cisco', caseInsensitive: false },
        row,
      ),
    ).not.toBe(true);
  });
});

describe('caseInsensitive flag — toSql', () => {
  test('caseInsensitive:true wraps both sides in LOWER()', () => {
    expect(
      toSql({ field: 'name', operator: Operator.contains, value: 'cisco', caseInsensitive: true })
        .sql,
    ).toContain('LOWER(');
    expect(
      toSql({ field: 'name', operator: Operator.equals, value: 'cisco', caseInsensitive: true })
        .sql,
    ).toContain('LOWER(');
  });

  test('default does not wrap in LOWER()', () => {
    expect(toSql({ field: 'name', operator: Operator.contains, value: 'cisco' }).sql).not.toContain(
      'LOWER(',
    );
  });
});
