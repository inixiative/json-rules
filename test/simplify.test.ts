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

    // Booleans under `any` merge into `in` (toPrisma lowers Boolean `in` to `OR` of `equals`).
    expect(
      simplifyCondition({
        any: [
          { field: 'published', operator: Operator.equals, value: true },
          { field: 'published', operator: Operator.equals, value: false },
        ],
      }),
    ).toEqual({ field: 'published', operator: Operator.in, value: [true, false] });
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

  it('simplifies constant if/then/else while keeping constant array rules check()-safe on primitives', () => {
    const a: Condition = { field: 'a', operator: Operator.equals, value: 1 };
    const b: Condition = { field: 'b', operator: Operator.equals, value: 2 };
    expect(simplifyCondition({ if: true, then: a, else: b })).toEqual(a);
    expect(simplifyCondition({ if: false, then: a, else: b })).toEqual(b);
    expect(simplifyCondition({ if: false, then: a })).toBe(true);
    expect(simplifyCondition({ if: a, then: b, else: b })).toEqual(b);
    expect(simplifyCondition({ if: a, then: true, else: b })).toEqual({ any: [a, b] });
    // Constant array rules stay un-folded so `check()` parity holds on primitive arrays.
    const anyTrue = { field: 'items', arrayOperator: ArrayOperator.any, condition: true };
    const noneFalse = { field: 'items', arrayOperator: ArrayOperator.none, condition: false };
    const allTrue = { field: 'items', arrayOperator: ArrayOperator.all, condition: true };
    expect(simplifyCondition(anyTrue)).toEqual(anyTrue);
    expect(simplifyCondition(noneFalse)).toEqual(noneFalse);
    expect(simplifyCondition(allTrue)).toEqual(allTrue);
    for (const rule of [anyTrue, noneFalse, allTrue]) {
      expect(check(simplifyCondition(rule), { items: [1, 2] }) === true).toBe(
        check(rule, { items: [1, 2] }) === true,
      );
    }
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

  it('tightens Date, numeric/version, and aggregate balance intervals and catches contradictions', () => {
    const d1 = new Date('2026-01-01T00:00:00Z');
    const d3 = new Date('2026-06-01T00:00:00Z');

    // Date closed bounds merge to between; reversed bounds collapse to false.
    expect(
      simplifyCondition({
        all: [
          { field: 'createdAt', dateOperator: DateOperator.onOrAfter, value: d1 },
          { field: 'createdAt', dateOperator: DateOperator.onOrBefore, value: d3 },
        ],
      }),
    ).toEqual({
      field: 'createdAt',
      dateOperator: DateOperator.between,
      value: [d1, d3],
    });

    expect(
      simplifyCondition({
        all: [
          { field: 'createdAt', dateOperator: DateOperator.after, value: d3 },
          { field: 'createdAt', dateOperator: DateOperator.before, value: d1 },
        ],
      }),
    ).toBe(false);

    // Numeric interval tightening (schemaless simplify keeps `discrete: false` so float runtime
    // values like 2.5 preserve check() parity even when `coerceType: 'Int'`).
    expect(
      simplifyCondition({
        all: [
          { field: 'version', operator: Operator.greaterThanEquals, value: 3, coerceType: 'Int' },
          { field: 'version', operator: Operator.lessThanEquals, value: 3, coerceType: 'Int' },
        ],
      }),
    ).toEqual({ field: 'version', operator: Operator.equals, value: 3, coerceType: 'Int' });

    const floatSafe = {
      all: [
        { field: 'version', operator: Operator.greaterThan, value: 2, coerceType: 'Int' as const },
        { field: 'version', operator: Operator.lessThan, value: 3, coerceType: 'Int' as const },
      ],
    };
    expect(simplifyCondition(floatSafe)).toEqual(floatSafe);
    expect(check(floatSafe, { version: 2.5 })).toBe(true);

    // `coerceType: 'String'` compares lexicographically ('2' > '10' && '2' < '5'), never numerically.
    const stringCoerced = {
      all: [
        { field: 'code', operator: Operator.greaterThan, value: 10, coerceType: 'String' as const },
        { field: 'code', operator: Operator.lessThan, value: 5, coerceType: 'String' as const },
      ],
    };
    expect(simplifyCondition(stringCoerced)).toEqual(stringCoerced);
    expect(check(stringCoerced, { code: '2' })).toBe(true);

    const pickStringCoerced = {
      all: [
        {
          field: 'items',
          aggregate: { mode: 'pick' as const, field: 'code' },
          orderBy: [{ field: 'code', dir: 'asc' as const }],
          take: 1,
          operator: Operator.greaterThan,
          value: 10,
          coerceType: 'String' as const,
        },
        {
          field: 'items',
          aggregate: { mode: 'pick' as const, field: 'code' },
          orderBy: [{ field: 'code', dir: 'asc' as const }],
          take: 1,
          operator: Operator.lessThan,
          value: 5,
          coerceType: 'String' as const,
        },
      ],
    };
    expect(simplifyCondition(pickStringCoerced)).toEqual(pickStringCoerced);
    expect(check(pickStringCoerced, { items: [{ code: '2' }] })).toBe(true);

    // Numeric `in` intersected with lower bound drops out-of-range literals.
    expect(
      simplifyCondition({
        all: [
          { field: 'version', operator: Operator.in, value: [1, 2, 5, 8], coerceType: 'Int' },
          { field: 'version', operator: Operator.greaterThanEquals, value: 3, coerceType: 'Int' },
        ],
      }),
    ).toEqual({ field: 'version', operator: Operator.in, value: [5, 8], coerceType: 'Int' });

    // Balance aggregate tightening: sum >= 100 AND sum <= 500 → between [100, 500]; empty → false.
    const aggBase = {
      field: 'entries',
      aggregate: { mode: 'sum' as const, field: 'amount' },
    };
    expect(
      simplifyCondition({
        all: [
          { ...aggBase, operator: Operator.greaterThanEquals, value: 100 },
          { ...aggBase, operator: Operator.lessThanEquals, value: 500 },
        ],
      }),
    ).toEqual({ ...aggBase, operator: Operator.between, value: [100, 500] });

    expect(
      simplifyCondition({
        all: [
          { ...aggBase, operator: Operator.greaterThanEquals, value: 500 },
          { ...aggBase, operator: Operator.lessThan, value: 100 },
        ],
      }),
    ).toBe(false);
  });

  it('prunes dead null arms and respects path/bind/PeriodExpr/holdsForEmpty boundaries', () => {
    // Dead `equals: null` / `notExists` inside sibling `any` pruned when path is guaranteed present.
    const cutoff = new Date('2026-12-31T00:00:00Z');
    expect(
      simplifyCondition({
        all: [
          { field: 'expiresAt', operator: Operator.exists },
          {
            any: [
              { field: 'expiresAt', operator: Operator.equals, value: null },
              { field: 'expiresAt', dateOperator: DateOperator.after, value: cutoff },
            ],
          },
        ],
      }),
    ).toEqual({ field: 'expiresAt', dateOperator: DateOperator.after, value: cutoff });

    // Positive-count array rule guarantees path presence (`holdsForEmpty === false`), dropping `exists`.
    const twoPosts = {
      field: 'posts',
      arrayOperator: ArrayOperator.atLeast,
      count: 2,
      condition: true,
    };
    expect(
      simplifyCondition({
        all: [twoPosts, { field: 'posts', operator: Operator.exists }],
      }),
    ).toEqual(twoPosts);

    // `equals` with `path` or `bind` may match `null === null`, so it must NOT guarantee presence.
    const nullPathEq: Condition = {
      all: [
        { field: 'expiresAt', operator: Operator.equals, path: 'otherDate' },
        { field: 'expiresAt', operator: Operator.notExists },
      ],
    };
    expect(simplifyCondition(nullPathEq)).toEqual(nullPathEq);
    expect(check(simplifyCondition(nullPathEq), { expiresAt: null, otherDate: null })).toBe(true);

    const bindEq: Condition = {
      all: [
        { field: 'name', operator: Operator.equals, bind: 'target' },
        { field: 'name', operator: Operator.exists },
      ],
    };
    expect(simplifyCondition(bindEq)).toEqual(bindEq);

    // `equals` with a row-read `offset` is kept conservative (does not claim presence).
    const offsetEq: Condition = {
      all: [
        { field: 'amount', operator: Operator.equals, value: 10, offset: { path: 'delta' } },
        { field: 'amount', operator: Operator.exists },
      ],
    };
    expect(simplifyCondition(offsetEq)).toEqual(offsetEq);
    expect(check(simplifyCondition(offsetEq), { amount: null, delta: null }) === true).toBe(
      check(offsetEq, { amount: null, delta: null }) === true,
    );

    // Duplicate `exists` expanded from `any`-pruning keeps one copy instead of dropping both.
    const dupExists = simplifyCondition({
      all: [
        { field: 'a', operator: Operator.exists },
        {
          any: [
            { field: 'a', operator: Operator.notExists },
            {
              all: [
                { field: 'b', operator: Operator.exists },
                { field: 'c', operator: Operator.equals, value: 1 },
              ],
            },
          ],
        },
        { field: 'b', operator: Operator.exists },
      ],
    });
    expect(check(dupExists, { a: 1, b: null, c: 1 })).not.toBe(true);
    expect(check(dupExists, { a: 1, b: 'ok', c: 1 })).toBe(true);

    // `notBefore` / `notAfter` on a bare `PeriodExpr` must NOT flip to `onOrAfter` / `onOrBefore`.
    const periodNotBefore: Condition = {
      all: [
        { field: 'expiresAt', operator: Operator.exists },
        { field: 'expiresAt', dateOperator: DateOperator.notBefore, value: { this: 'month' } },
      ],
    };
    const simplifiedPeriod = simplifyCondition(periodNotBefore);
    expect(simplifiedPeriod).toEqual(periodNotBefore);
    const now = new Date();
    expect(check(simplifiedPeriod, { expiresAt: now }, { now }) === true).toBe(
      check(periodNotBefore, { expiresAt: now }, { now }) === true,
    );

    // Boolean OR `equals` merges cleanly into `in` (lowered by `toPrisma` to `OR` of `equals`).
    expect(
      simplifyCondition({
        any: [
          { field: 'published', operator: Operator.equals, value: true },
          { field: 'published', operator: Operator.equals, value: false },
        ],
      }),
    ).toEqual({ field: 'published', operator: Operator.in, value: [true, false] });

    // `caseInsensitive` on a numeric comparison is preserved rather than silently stripped.
    const ciNumeric: Condition = {
      all: [
        { field: 'score', operator: Operator.greaterThan, value: 1, caseInsensitive: true },
        { field: 'score', operator: Operator.greaterThan, value: 5, caseInsensitive: true },
      ],
    };
    expect(simplifyCondition(ciNumeric)).toEqual(ciNumeric);

    // Malformed non-array `all` / `any` groups (top-level or nested) never crash or iterate strings.
    const nullAll = { all: null } as unknown as Condition;
    const strAny = { any: 'bad' } as unknown as Condition;
    expect(simplifyCondition(nullAll)).toBe(nullAll);
    expect(simplifyCondition(strAny)).toBe(strAny);
    expect(
      simplifyCondition({
        all: [nullAll, { field: 'a', operator: Operator.exists }],
      }),
    ).toEqual({ all: [nullAll, { field: 'a', operator: Operator.exists }] });
    expect(
      simplifyCondition({
        all: [{ any: null } as unknown as Condition, { field: 'a', operator: Operator.exists }],
      }),
    ).toEqual({
      all: [{ any: null } as unknown as Condition, { field: 'a', operator: Operator.exists }],
    });

    // Case-insensitive string literals never fold across case when coercion/Date parsing is case-sensitive.
    const boolAny: Condition = {
      any: [
        {
          field: 'flag',
          operator: Operator.equals,
          value: 'TRUE',
          caseInsensitive: true,
          coerceType: 'Boolean',
        },
        {
          field: 'flag',
          operator: Operator.equals,
          value: 'true',
          caseInsensitive: true,
          coerceType: 'Boolean',
        },
      ],
    };
    const boolAll: Condition = { all: [...boolAny.any].reverse() };
    expect(check(simplifyCondition(boolAny), { flag: true })).toBe(check(boolAny, { flag: true }));
    expect(check(simplifyCondition(boolAll), { flag: true })).toBe(check(boolAll, { flag: true }));

    const dateAny: Condition = {
      any: [
        {
          field: 'd',
          operator: Operator.equals,
          value: '2025-01-01 00:00:00 utc',
          caseInsensitive: true,
        },
        {
          field: 'd',
          operator: Operator.equals,
          value: '2025-01-01 00:00:00 UTC',
          caseInsensitive: true,
        },
      ],
    };
    const dateAll: Condition = { all: [...dateAny.any].reverse() };
    const instantRow = { d: new Date('2025-01-01T00:00:00.000Z') };
    expect(check(simplifyCondition(dateAny), instantRow)).toBe(check(dateAny, instantRow));
    expect(check(simplifyCondition(dateAll), instantRow)).toBe(check(dateAll, instantRow));

    // Non-plain object branches (like Date) are not treated as valid condition branches in `if`.
    const malformedIf = {
      if: true,
      then: new Date('2025-01-01T00:00:00.000Z'),
    } as unknown as Condition;
    expect(simplifyCondition(malformedIf)).toBe(malformedIf);
  });
});
