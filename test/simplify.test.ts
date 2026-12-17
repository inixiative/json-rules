import { describe, expect, it } from 'bun:test';
import {
  ArrayOperator,
  type Condition,
  check,
  DateOperator,
  Operator,
  simplifyCondition,
} from '../index';

describe('simplifyCondition — algebraic simplification for evaluation/compilation', () => {
  it('folds constants, empty groups, and flattens nested all/any', () => {
    const a: Condition = { field: 'status', operator: Operator.equals, value: 'active' };
    expect(simplifyCondition({ all: [true, { all: [a, { all: [] }] }] })).toEqual(a);
    expect(simplifyCondition({ all: [a, false] })).toBe(false);
    expect(simplifyCondition({ all: [a, { any: [] }] })).toBe(false);
    expect(simplifyCondition({ any: [false, { any: [a, { any: [] }] }] })).toEqual(a);
    expect(simplifyCondition({ any: [a, true] })).toBe(true);
    expect(simplifyCondition({ any: [a, { all: [] }] })).toBe(true);
    expect(simplifyCondition({ field: 'status', operator: Operator.in, value: [] })).toBe(false);
  });

  it('applies boolean absorption in both all and any', () => {
    const a: Condition = { field: 'a', operator: Operator.equals, value: 1 };
    const b: Condition = { field: 'b', operator: Operator.equals, value: 2 };
    expect(simplifyCondition({ all: [a, { any: [a, b] }] })).toEqual(a);
    expect(simplifyCondition({ any: [a, { all: [a, b] }] })).toEqual(a);
  });

  it('drops redundant exists checks subsumed by positive siblings on the same path or child', () => {
    const now = new Date('2026-12-17T00:00:00Z');
    expect(
      simplifyCondition({
        all: [
          { field: 'organization', operator: Operator.exists },
          {
            any: [
              {
                field: 'organization.id',
                operator: Operator.equals,
                value: 'o1',
                caseInsensitive: false,
              },
              {
                field: 'organization.id',
                operator: Operator.equals,
                value: 'o2',
                caseInsensitive: false,
              },
            ],
          },
        ],
      }),
    ).toEqual({
      field: 'organization.id',
      operator: Operator.in,
      value: ['o1', 'o2'],
      caseInsensitive: false,
    });

    expect(
      simplifyCondition({
        all: [
          { field: 'expiresAt', operator: Operator.exists },
          { field: 'expiresAt', dateOperator: DateOperator.after, value: now },
        ],
      }),
    ).toEqual({ field: 'expiresAt', dateOperator: DateOperator.after, value: now });

    // Negations hold on absent, so `org exists` is NOT redundant beside `org.deletedAt notExists`.
    const kept = simplifyCondition({
      all: [
        { field: 'org', operator: Operator.exists },
        { field: 'org.deletedAt', operator: Operator.notExists },
      ],
    });
    expect(kept).toEqual({
      all: [
        { field: 'org', operator: Operator.exists },
        { field: 'org.deletedAt', operator: Operator.notExists },
      ],
    });
  });

  it('merges same-field equals/in under any and intersects / catches contradictions under all', () => {
    expect(
      simplifyCondition({
        any: [
          { field: 'role', operator: Operator.equals, value: 'owner', caseInsensitive: false },
          {
            field: 'role',
            operator: Operator.in,
            value: ['owner', 'admin'],
            caseInsensitive: false,
          },
          { field: 'role', operator: Operator.equals, value: 'member', caseInsensitive: false },
        ],
      }),
    ).toEqual({
      field: 'role',
      operator: Operator.in,
      value: ['owner', 'admin', 'member'],
      caseInsensitive: false,
    });

    // Disjoint values collapse to false on exact kinds (numbers, booleans, coerceType: 'String').
    expect(
      simplifyCondition({
        all: [
          {
            field: 'ownerModel',
            operator: Operator.equals,
            value: 'User',
            caseInsensitive: false,
            coerceType: 'String',
          },
          {
            field: 'ownerModel',
            operator: Operator.equals,
            value: 'Organization',
            caseInsensitive: false,
            coerceType: 'String',
          },
        ],
      }),
    ).toBe(false);

    expect(
      simplifyCondition({
        all: [
          { field: 'tier', operator: Operator.equals, value: 1 },
          { field: 'tier', operator: Operator.equals, value: 2 },
        ],
      }),
    ).toBe(false);

    expect(
      simplifyCondition({
        all: [
          {
            field: 'role',
            operator: Operator.in,
            value: ['owner', 'admin', 'member'],
            caseInsensitive: false,
            coerceType: 'String',
          },
          {
            field: 'role',
            operator: Operator.in,
            value: ['admin', 'viewer'],
            caseInsensitive: false,
            coerceType: 'String',
          },
        ],
      }),
    ).toEqual({
      field: 'role',
      operator: Operator.equals,
      value: 'admin',
      caseInsensitive: false,
      coerceType: 'String',
    });

    // Without coerceType: 'String', exact subset subsumption still drops redundant supersets,
    // while non-identical DateTime/Int-coerced strings are NOT falsely collapsed to false.
    expect(
      simplifyCondition({
        all: [
          { field: 'role', operator: Operator.equals, value: 'admin', caseInsensitive: false },
          {
            field: 'role',
            operator: Operator.in,
            value: ['owner', 'admin'],
            caseInsensitive: false,
          },
        ],
      }),
    ).toEqual({
      field: 'role',
      operator: Operator.equals,
      value: 'admin',
      caseInsensitive: false,
    });

    const dateVariantA = {
      field: 'createdAt',
      operator: Operator.equals,
      value: '2026-01-01T00:00:00Z',
      caseInsensitive: false,
    };
    const dateVariantB = {
      field: 'createdAt',
      operator: Operator.equals,
      value: '2026-01-01T00:00:00.000Z',
      caseInsensitive: false,
    };
    expect(simplifyCondition({ all: [dateVariantA, dateVariantB] })).toEqual({
      all: [dateVariantA, dateVariantB],
    });

    const intCoercedA = {
      field: 'count',
      operator: Operator.equals,
      value: '01',
      coerceType: 'Int' as const,
      caseInsensitive: false,
    };
    const intCoercedB = {
      field: 'count',
      operator: Operator.equals,
      value: '1',
      coerceType: 'Int' as const,
      caseInsensitive: false,
    };
    expect(simplifyCondition({ all: [intCoercedA, intCoercedB] })).toEqual({
      all: [intCoercedA, intCoercedB],
    });

    // Booleans under `any` must NOT merge into `in: [true, false]` (Prisma BoolFilter has no `in`).
    const boolAny = {
      any: [
        { field: 'published', operator: Operator.equals, value: true },
        { field: 'published', operator: Operator.equals, value: false },
      ],
    };
    expect(simplifyCondition(boolAny)).toEqual(boolAny);
  });

  it('merges plain unwindowed same-field arrayOperator arms', () => {
    const c1: Condition = {
      field: 'role',
      operator: Operator.equals,
      value: 'owner',
      caseInsensitive: false,
    };
    const c2: Condition = {
      field: 'role',
      operator: Operator.equals,
      value: 'admin',
      caseInsensitive: false,
    };
    expect(
      simplifyCondition({
        any: [
          { field: 'grants', arrayOperator: ArrayOperator.any, condition: c1 },
          { field: 'grants', arrayOperator: ArrayOperator.any, condition: c2 },
        ],
      }),
    ).toEqual({
      field: 'grants',
      arrayOperator: ArrayOperator.any,
      condition: {
        field: 'role',
        operator: Operator.in,
        value: ['owner', 'admin'],
        caseInsensitive: false,
      },
    });

    expect(
      simplifyCondition({
        all: [
          { field: 'grants', arrayOperator: ArrayOperator.none, condition: c1 },
          { field: 'grants', arrayOperator: ArrayOperator.none, condition: c2 },
        ],
      }),
    ).toEqual({
      field: 'grants',
      arrayOperator: ArrayOperator.none,
      condition: {
        field: 'role',
        operator: Operator.in,
        value: ['owner', 'admin'],
        caseInsensitive: false,
      },
    });
  });

  it('factors common conjuncts out of any and unlocks downstream merging', () => {
    const notExpired: Condition = {
      any: [
        { field: 'expiresAt', operator: Operator.equals, value: null },
        {
          field: 'expiresAt',
          dateOperator: DateOperator.after,
          value: new Date('2026-12-17T00:00:00Z'),
        },
      ],
    };
    const grantee: Condition = {
      field: 'userId',
      operator: Operator.equals,
      value: 'u1',
      caseInsensitive: false,
    };

    const raw: Condition = {
      any: [
        {
          all: [
            { field: 'role', operator: Operator.in, value: ['owner'], caseInsensitive: false },
            notExpired,
            grantee,
          ],
        },
        {
          all: [
            {
              field: 'role',
              operator: Operator.in,
              value: ['owner', 'admin'],
              caseInsensitive: false,
            },
            notExpired,
            grantee,
          ],
        },
        {
          all: [
            {
              field: 'role',
              operator: Operator.in,
              value: ['owner', 'admin', 'viewer'],
              caseInsensitive: false,
            },
            notExpired,
            grantee,
          ],
        },
      ],
    };

    expect(simplifyCondition(raw)).toEqual({
      all: [
        notExpired,
        grantee,
        {
          field: 'role',
          operator: Operator.in,
          value: ['owner', 'admin', 'viewer'],
          caseInsensitive: false,
        },
      ],
    });
  });

  it('simplifies constant if/then/else and unwindowed constant array rules', () => {
    const a: Condition = { field: 'a', operator: Operator.equals, value: 1 };
    const b: Condition = { field: 'b', operator: Operator.equals, value: 2 };
    expect(simplifyCondition({ if: true, then: a, else: b })).toEqual(a);
    expect(simplifyCondition({ if: false, then: a, else: b })).toEqual(b);
    expect(simplifyCondition({ if: false, then: a })).toBe(true);
    expect(simplifyCondition({ if: a, then: b, else: b })).toEqual(b);
    expect(simplifyCondition({ if: a, then: true, else: b })).toEqual({ any: [a, b] });
    expect(
      simplifyCondition({ field: 'items', arrayOperator: ArrayOperator.any, condition: false }),
    ).toBe(false);
    // `none(false)` and `all(true)` stay un-folded so `check()` parity holds on primitive arrays.
    const noneFalse = { field: 'items', arrayOperator: ArrayOperator.none, condition: false };
    const allTrue = { field: 'items', arrayOperator: ArrayOperator.all, condition: true };
    expect(simplifyCondition(noneFalse)).toEqual(noneFalse);
    expect(simplifyCondition(allTrue)).toEqual(allTrue);
    expect(check(simplifyCondition(noneFalse), { items: [1, 2] }) === true).toBe(
      check(noneFalse, { items: [1, 2] }) === true,
    );
    expect(check(simplifyCondition(allTrue), { items: [1, 2] }) === true).toBe(
      check(allTrue, { items: [1, 2] }) === true,
    );
  });

  it('preserves exact check() parity across rows with NULLs and missing relations', () => {
    const now = new Date('2026-12-17T00:00:00Z');
    const conditions: Condition[] = [
      {
        any: [
          {
            all: [
              { field: 'org', operator: Operator.exists },
              { field: 'org.id', operator: Operator.equals, value: 'o1', caseInsensitive: false },
              {
                field: 'access',
                operator: Operator.equals,
                value: 'tenant',
                caseInsensitive: false,
              },
            ],
          },
          {
            all: [
              { field: 'org', operator: Operator.exists },
              { field: 'org.id', operator: Operator.equals, value: 'o2', caseInsensitive: false },
              {
                field: 'access',
                operator: Operator.equals,
                value: 'tenant',
                caseInsensitive: false,
              },
            ],
          },
          {
            all: [
              { field: 'org', operator: Operator.exists },
              { field: 'org.deletedAt', operator: Operator.notExists },
              {
                field: 'access',
                operator: Operator.equals,
                value: 'public',
                caseInsensitive: false,
              },
            ],
          },
        ],
      },
      {
        any: [
          {
            field: 'grants',
            arrayOperator: ArrayOperator.any,
            condition: {
              all: [
                {
                  field: 'role',
                  operator: Operator.equals,
                  value: 'owner',
                  caseInsensitive: false,
                },
                { field: 'expiresAt', operator: Operator.exists },
                { field: 'expiresAt', dateOperator: DateOperator.after, value: now },
              ],
            },
          },
          {
            field: 'grants',
            arrayOperator: ArrayOperator.any,
            condition: {
              all: [
                {
                  field: 'role',
                  operator: Operator.in,
                  value: ['owner', 'viewer'],
                  caseInsensitive: false,
                },
                { field: 'expiresAt', operator: Operator.exists },
                { field: 'expiresAt', dateOperator: DateOperator.after, value: now },
              ],
            },
          },
        ],
      },
    ];

    const rows = [
      {},
      { org: null, access: 'tenant', grants: [] },
      { org: { id: 'o1', deletedAt: null }, access: 'tenant', grants: [] },
      { org: { id: 'o2', deletedAt: '2026-01-01' }, access: 'tenant', grants: [] },
      { org: { id: 'o3', deletedAt: null }, access: 'public', grants: [] },
      { org: null, access: 'public', grants: [] },
      { grants: [{ role: 'viewer', expiresAt: '2027-01-01T00:00:00Z' }] },
      { grants: [{ role: 'viewer', expiresAt: '2025-01-01T00:00:00Z' }] },
      { grants: [{ role: 'viewer', expiresAt: null }] },
    ];

    for (const cond of conditions) {
      const simplified = simplifyCondition(cond);
      for (const row of rows) {
        expect(check(simplified, row) === true).toBe(check(cond, row) === true);
      }
    }
  });
});
