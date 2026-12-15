import { describe, expect, test } from 'bun:test';
import {
  ArrayOperator,
  type CheckOptions,
  categorize,
  check,
  coerceRule,
  createLens,
  DateOperator,
  evaluateValue,
  type FieldMapSet,
  narrowRule,
  Operator,
  projectRows,
  readLensValue,
  UsageError,
  validateRule,
  validateRuleInLens,
} from '../index';

const fieldMaps: FieldMapSet = {
  maps: {
    db: {
      models: {
        Org: {
          fields: {
            id: { kind: 'scalar', type: 'String', isList: false, isId: true },
            minVersion: { kind: 'scalar', type: 'Int', isList: false },
            secret: { kind: 'scalar', type: 'String', isList: false },
          },
        },
        Artifact: {
          fields: {
            id: { kind: 'scalar', type: 'String', isList: false, isId: true },
            status: { kind: 'scalar', type: 'String', isList: false },
            minVersion: { kind: 'scalar', type: 'Int', isList: false },
            orgId: { kind: 'scalar', type: 'String', isList: false },
            org: {
              kind: 'object',
              type: 'Org',
              isList: false,
              fromFields: ['orgId'],
              toFields: ['id'],
            },
            grants: { kind: 'object', type: 'Grant', isList: true },
          },
        },
        FileVersion: {
          fields: {
            id: { kind: 'scalar', type: 'String', isList: false, isId: true },
            version: { kind: 'scalar', type: 'Int', isList: false },
            createdAt: { kind: 'scalar', type: 'DateTime', isList: false },
            hiddenNote: { kind: 'scalar', type: 'String', isList: false },
            artifactId: { kind: 'scalar', type: 'String', isList: false },
            artifact: {
              kind: 'object',
              type: 'Artifact',
              isList: false,
              fromFields: ['artifactId'],
              toFields: ['id'],
            },
          },
        },
        Grant: {
          fields: {
            id: { kind: 'scalar', type: 'String', isList: false, isId: true },
            fromVersion: { kind: 'scalar', type: 'Int', isList: false },
            maxVersion: { kind: 'scalar', type: 'Int', isList: false },
            expiresAt: { kind: 'scalar', type: 'DateTime', isList: false },
            tags: { kind: 'scalar', type: 'String', isList: true },
            parts: { kind: 'object', type: 'Part', isList: true },
          },
        },
        Part: {
          fields: {
            id: { kind: 'scalar', type: 'String', isList: false, isId: true },
            n: { kind: 'scalar', type: 'Int', isList: false },
          },
        },
      },
    },
  },
};

describe('check() with outerScopes', () => {
  test('single outer scope: $$. and bare path read outer, $. and bare field read current', () => {
    const outer = { id: 'fv-3', version: 3, cutoff: new Date('2026-12-15T00:00:00Z') };
    const grant = {
      id: 'g-1',
      fromVersion: 3,
      maxVersion: 5,
      expiresAt: new Date('2026-12-20T00:00:00Z'),
    };

    expect(
      check(
        { field: 'fromVersion', operator: Operator.lessThanEquals, path: '$$.version' },
        grant,
        { outerScopes: [outer] },
      ),
    ).toBe(true);
    expect(
      check(
        { field: 'fromVersion', operator: Operator.lessThanEquals, path: '$$.version' },
        { ...grant, fromVersion: 4 },
        { outerScopes: [outer] },
      ),
    ).not.toBe(true);

    // $$. on LHS, $. on RHS
    expect(
      check(
        { field: '$$.version', operator: Operator.greaterThanEquals, path: '$.fromVersion' },
        grant,
        { outerScopes: [outer] },
      ),
    ).toBe(true);

    // bare path reads scopes[0] (outer), matching json-rules' arrayOperator semantics
    expect(
      check({ field: 'fromVersion', operator: Operator.lessThanEquals, path: 'version' }, grant, {
        outerScopes: [outer],
      }),
    ).toBe(true);

    // $. reads current row
    expect(
      check(
        { field: 'fromVersion', operator: Operator.lessThanEquals, path: '$.maxVersion' },
        grant,
        { outerScopes: [outer] },
      ),
    ).toBe(true);

    // Date comparison against outer scope
    expect(
      check({ field: 'expiresAt', dateOperator: DateOperator.after, path: '$$.cutoff' }, grant, {
        outerScopes: [outer],
      }),
    ).toBe(true);
  });

  test('multiple outer scopes and nested arrayOperator inside outerScopes', () => {
    const grandparent = { id: 'o-1', floor: 2 };
    const parent = { id: 'fv-4', version: 4 };
    const item = {
      id: 'g-1',
      fromVersion: 3,
      limits: [{ cap: 5 }, { cap: 1 }],
    };

    expect(
      check(
        {
          all: [
            { field: 'fromVersion', operator: Operator.greaterThanEquals, path: '$$$.floor' },
            { field: 'fromVersion', operator: Operator.lessThanEquals, path: '$$.version' },
            { field: 'fromVersion', operator: Operator.greaterThanEquals, path: 'floor' },
            {
              field: 'limits',
              arrayOperator: ArrayOperator.any,
              condition: { field: 'cap', operator: Operator.greaterThan, path: '$$$.version' },
            },
          ],
        },
        item,
        { outerScopes: [grandparent, parent] },
      ),
    ).toBe(true);
  });

  test('missing outer value fails closed and out-of-bounds depth throws', () => {
    expect(
      check(
        { field: 'fromVersion', operator: Operator.lessThanEquals, path: '$$.version' },
        { id: 'g-1', fromVersion: 1 },
        { outerScopes: [{ id: 'fv-1' }] },
      ),
    ).not.toBe(true);
    expect(() =>
      check(
        { field: 'fromVersion', operator: Operator.lessThanEquals, path: '$$$.version' },
        { id: 'g-1', fromVersion: 1 },
        { outerScopes: [{ id: 'fv-1', version: 1 }] },
      ),
    ).toThrow(/needs depth 3.*only 2 scopes/);
  });
  test('evaluateValue() and categorize() honor outerScopes consistently with check()', () => {
    const outer = { id: 'fv-3', version: 3, minVersion: 1 };
    const grant = { id: 'g-1', fromVersion: 2, minVersion: 9 };

    expect(evaluateValue({ path: '$$.version' }, grant, { outerScopes: [outer] })).toBe(3);
    // Bare path reads scopes[0] (outer), matching check()
    expect(evaluateValue({ path: 'minVersion' }, grant, { outerScopes: [outer] })).toBe(1);
    expect(evaluateValue({ path: '$.minVersion' }, grant, { outerScopes: [outer] })).toBe(9);

    const cat = {
      cases: [
        {
          if: { field: 'fromVersion', operator: Operator.lessThanEquals, path: '$$.version' },
          then: { path: '$$.version' },
        },
      ],
      default: 0,
    };
    expect(categorize(cat, grant, { outerScopes: [outer] })).toBe(3);
    expect(categorize(cat, { ...grant, fromVersion: 5 }, { outerScopes: [outer] })).toBe(0);
  });
});

describe('validateRule() with outerScopeCount and scope-separated positivity', () => {
  test('outerScopeCount widens depth bounds without leaking past 1 + outerScopeCount', () => {
    const ruleDepth2 = {
      field: 'fromVersion',
      operator: Operator.lessThanEquals,
      path: '$$.version',
    };
    const ruleDepth3 = {
      field: 'fromVersion',
      operator: Operator.lessThanEquals,
      path: '$$$.version',
    };

    expect(validateRule(ruleDepth2).ok).toBe(false);
    expect(validateRule(ruleDepth2, { outerScopeCount: 1 })).toEqual({ ok: true, errors: [] });
    expect(validateRule(ruleDepth3, { outerScopeCount: 1 }).errors).toEqual([
      expect.objectContaining({ code: 'scope_out_of_bounds', path: '$.path' }),
    ]);
    expect(validateRule(ruleDepth3, { outerScopeCount: 2 })).toEqual({ ok: true, errors: [] });

    // Compiled targets still refuse $$. even with outerScopeCount
    expect(validateRule(ruleDepth2, { outerScopeCount: 1, target: 'toPrisma' }).ok).toBe(false);
    expect(validateRule(ruleDepth2, { outerScopeCount: 1, target: 'toSql' }).ok).toBe(false);

    // Invalid or unbounded outerScopeCount throws UsageError immediately
    expect(() => validateRule(ruleDepth2, { outerScopeCount: -1 })).toThrow(UsageError);
    expect(() => validateRule(ruleDepth2, { outerScopeCount: 1.5 })).toThrow(UsageError);
    expect(() => validateRule(ruleDepth2, { outerScopeCount: Number.NaN })).toThrow(UsageError);
    expect(() => validateRule(ruleDepth2, { outerScopeCount: 65 })).toThrow(UsageError);
    expect(() => validateRule(ruleDepth2, { outerScopeCount: Number.MAX_SAFE_INTEGER })).toThrow(
      UsageError,
    );
  });

  test('positive mode separates exists and rowKey by scope depth', () => {
    const opts = { outerScopeCount: 1, positive: true, rowKey: 'id' };

    // Item `version exists` must NOT satisfy outer `$$.version` match
    expect(
      validateRule(
        {
          all: [
            { field: 'version', operator: Operator.exists },
            { field: '$$.version', operator: Operator.equals, path: '$.maxVersion' },
          ],
        },
        opts,
      ).errors,
    ).toEqual([expect.objectContaining({ code: 'matchWithoutExists' })]);

    // Outer `$$.version exists` must NOT satisfy item `version` match
    expect(
      validateRule(
        {
          all: [
            { field: '$$.version', operator: Operator.exists },
            { field: 'version', operator: Operator.equals, path: '$.maxVersion' },
          ],
        },
        opts,
      ).errors,
    ).toEqual([expect.objectContaining({ code: 'matchWithoutExists' })]);

    // Same-scope `$$.version exists` DOES satisfy `$$.version` match; `$.version` matches bare `version`
    expect(
      validateRule(
        {
          all: [
            { field: '$$.version', operator: Operator.exists },
            { field: '$$.version', operator: Operator.equals, path: '$.maxVersion' },
            { field: '$.fromVersion', operator: Operator.exists },
            { field: 'fromVersion', operator: Operator.lessThanEquals, path: '$$.version' },
          ],
        },
        opts,
      ),
    ).toEqual({ ok: true, errors: [] });

    // Item `id exists` must NOT satisfy outer `$$.version equals null`
    expect(
      validateRule(
        {
          all: [
            { field: 'id', operator: Operator.exists },
            { field: '$$.version', operator: Operator.equals, value: null },
          ],
        },
        opts,
      ).errors,
    ).toEqual([expect.objectContaining({ code: 'nullCheckWithoutRowKey' })]);

    // Item `team.id exists` must NOT satisfy outer `$$.team.deletedAt equals null`, and error names `$$.team.id`
    expect(
      validateRule(
        {
          all: [
            { field: 'team.id', operator: Operator.exists },
            { field: '$$.team.deletedAt', operator: Operator.equals, value: null },
          ],
        },
        opts,
      ).errors,
    ).toEqual([
      expect.objectContaining({
        code: 'nullCheckWithoutRowKey',
        message: expect.stringContaining("'$$.team.id'"),
      }),
    ]);

    // Outer `$$.id exists` must NOT satisfy item `fromVersion equals null`
    expect(
      validateRule(
        {
          all: [
            { field: '$$.id', operator: Operator.exists },
            { field: 'fromVersion', operator: Operator.equals, value: null },
          ],
        },
        opts,
      ).errors,
    ).toEqual([expect.objectContaining({ code: 'nullCheckWithoutRowKey' })]);

    // Same-scope `$$.id` and `$$.team.id` DO satisfy outer null checks
    expect(
      validateRule(
        {
          all: [
            { field: '$$.id', operator: Operator.exists },
            { field: '$$.version', operator: Operator.equals, value: null },
            { field: '$$.team.id', operator: Operator.exists },
            { field: '$$.team.deletedAt', operator: Operator.equals, value: null },
          ],
        },
        opts,
      ),
    ).toEqual({ ok: true, errors: [] });
  });
});

describe('validateRuleInLens() and narrowRule() with outerLenses', () => {
  const orgBase = createLens({ ...fieldMaps, mapName: 'db', model: 'Org' });
  const orgLens = { parent: orgBase, root: { omits: ['secret'] } };

  const fvBase = createLens({ ...fieldMaps, mapName: 'db', model: 'FileVersion' });
  const fvLens = {
    parent: fvBase,
    root: {
      omits: ['hiddenNote'],
      relations: {
        artifact: {
          where: { field: 'status', operator: Operator.equals, value: 'active' },
        },
      },
    },
  };

  const grantBase = createLens({ ...fieldMaps, mapName: 'db', model: 'Grant' });
  const grantLens = { parent: grantBase, root: {} };

  test('validates outer refs against outerLenses and rejects hidden, unenabled, list, relation, and kind-mismatch refs', () => {
    // Valid $$. RHS, $$. LHS, and enabled outer relation
    expect(
      validateRuleInLens(
        {
          all: [
            { field: 'fromVersion', operator: Operator.lessThanEquals, path: '$$.version' },
            { field: '$$.version', operator: Operator.greaterThanEquals, path: '$.fromVersion' },
            {
              field: 'fromVersion',
              operator: Operator.greaterThanEquals,
              path: '$$.artifact.minVersion',
            },
          ],
        },
        grantLens,
        { outerLenses: [fvLens] },
      ),
    ).toEqual({ ok: true, errors: [] });

    // Multi-level outerLenses: bare path resolves in outermost lens (orgLens)
    expect(
      validateRuleInLens(
        {
          all: [
            { field: 'fromVersion', operator: Operator.greaterThanEquals, path: 'minVersion' },
            { field: 'fromVersion', operator: Operator.greaterThanEquals, path: '$$$.minVersion' },
            { field: 'fromVersion', operator: Operator.lessThanEquals, path: '$$.version' },
          ],
        },
        grantLens,
        { outerLenses: [orgLens, fvLens] },
      ),
    ).toEqual({ ok: true, errors: [] });

    // Hidden column in outer lens is refused
    expect(
      validateRuleInLens({ field: '$$.hiddenNote', operator: Operator.exists }, grantLens, {
        outerLenses: [fvLens],
      }).errors,
    ).toEqual([expect.objectContaining({ code: 'not_in_lens', path: '$$.hiddenNote' })]);

    // Hidden column in outermost lens via bare path is refused
    expect(
      validateRuleInLens({ field: 'id', operator: Operator.equals, path: 'secret' }, grantLens, {
        outerLenses: [orgLens, fvLens],
      }).errors,
    ).toEqual([expect.objectContaining({ code: 'not_in_lens', path: 'secret' })]);

    // Relation not turned on in outer lens (`artifact.org` is off in fvLens)
    expect(
      validateRuleInLens(
        { field: 'fromVersion', operator: Operator.equals, path: '$$.artifact.org.minVersion' },
        grantLens,
        { outerLenses: [fvLens] },
      ).errors,
    ).toEqual([
      expect.objectContaining({
        code: 'not_in_lens',
        message: expect.stringMatching(/relation the lens does not turn on/),
      }),
    ]);

    // Outer relation as value ref is refused
    expect(
      validateRuleInLens(
        { field: 'fromVersion', operator: Operator.equals, path: '$$.artifact' },
        grantLens,
        { outerLenses: [fvLens] },
      ).errors,
    ).toEqual([
      expect.objectContaining({
        code: 'not_in_lens',
        message: expect.stringMatching(/not a relation/),
      }),
    ]);

    // Kind mismatch on outer column
    expect(
      validateRuleInLens(
        { field: '$$.version', operator: Operator.contains, value: '3' },
        grantLens,
        { outerLenses: [fvLens] },
      ).errors,
    ).toEqual([expect.objectContaining({ code: 'operator_kind_mismatch' })]);

    // Scope out of bounds
    expect(
      validateRuleInLens(
        { field: 'fromVersion', operator: Operator.equals, path: '$$$.version' },
        grantLens,
        { outerLenses: [fvLens] },
      ).errors,
    ).toEqual([expect.objectContaining({ code: 'scope_out_of_bounds' })]);
  });

  test('narrowRule injects outer lens relation clamps under $$. prefix', () => {
    const rule = {
      field: 'fromVersion',
      operator: Operator.greaterThanEquals,
      path: '$$.artifact.minVersion',
    };
    const narrowed = narrowRule(rule, grantLens, { outerLenses: [fvLens] });

    const grant = { id: 'g-1', fromVersion: 3 };
    const activeOuter = {
      id: 'fv-1',
      version: 3,
      artifact: { id: 'a-1', status: 'active', minVersion: 2 },
    };
    const archivedOuter = {
      id: 'fv-1',
      version: 3,
      artifact: { id: 'a-1', status: 'archived', minVersion: 2 },
    };

    expect(check(narrowed, grant, { outerScopes: [activeOuter] })).toBe(true);
    expect(check(narrowed, grant, { outerScopes: [archivedOuter] })).not.toBe(true);
  });

  test('narrowRule re-anchors inner root where bare paths under outerLenses (top-level and nested array)', () => {
    const clampedGrantLens = {
      parent: grantBase,
      root: {
        where: { field: 'fromVersion', operator: Operator.lessThanEquals, path: 'maxVersion' },
      },
    };
    const badGrant = { id: 'g-1', fromVersion: 5, maxVersion: 1 };
    const goodGrant = { id: 'g-2', fromVersion: 1, maxVersion: 5 };
    const outer = { id: 'fv-1', version: 3, maxVersion: 100 };

    const narrowed = narrowRule(
      { field: 'fromVersion', operator: Operator.exists },
      clampedGrantLens,
      { outerLenses: [fvLens] },
    );
    expect(check(narrowed, badGrant, { outerScopes: [outer] })).not.toBe(true);
    expect(check(narrowed, goodGrant, { outerScopes: [outer] })).toBe(true);

    // Nested array inside inner root where with bare path to inner root's own column
    const nestedClampGrantLens = {
      parent: grantBase,
      root: {
        where: {
          field: 'parts',
          arrayOperator: ArrayOperator.any,
          condition: { field: 'n', operator: Operator.greaterThan, path: 'fromVersion' },
        },
        relations: { parts: {} },
      },
    };
    const narrowedNested = narrowRule(
      { field: 'fromVersion', operator: Operator.exists },
      nestedClampGrantLens,
      { outerLenses: [fvLens] },
    );
    const outerWithLowFromVersion = { id: 'fv-1', version: 3, fromVersion: 0 };
    expect(
      check(
        narrowedNested,
        { id: 'g-1', fromVersion: 10, parts: [{ id: 'p-1', n: 5 }] },
        { outerScopes: [outerWithLowFromVersion] },
      ),
    ).not.toBe(true);
    expect(
      check(
        narrowedNested,
        { id: 'g-2', fromVersion: 10, parts: [{ id: 'p-1', n: 15 }] },
        { outerScopes: [outerWithLowFromVersion] },
      ),
    ).toBe(true);
  });

  test('narrowRule enforces outer lens root where and mapDefaults clamps', () => {
    const clampedFvLens = {
      parent: fvBase,
      root: {
        where: { field: 'version', operator: Operator.greaterThanEquals, value: 2 },
      },
      mapDefaults: {
        db: {
          models: {
            FileVersion: {
              where: { field: 'hiddenNote', operator: Operator.notEquals, value: 'revoked' },
            },
          },
        },
      },
    };
    const rule = { field: 'fromVersion', operator: Operator.lessThanEquals, path: '$$.version' };
    const narrowed = narrowRule(rule, grantLens, { outerLenses: [clampedFvLens] });
    const grant = { id: 'g-1', fromVersion: 1 };

    expect(
      check(narrowed, grant, { outerScopes: [{ id: 'fv-1', version: 1, hiddenNote: 'ok' }] }),
    ).not.toBe(true);
    expect(
      check(narrowed, grant, { outerScopes: [{ id: 'fv-2', version: 3, hiddenNote: 'revoked' }] }),
    ).not.toBe(true);
    expect(
      check(narrowed, grant, { outerScopes: [{ id: 'fv-3', version: 3, hiddenNote: 'ok' }] }),
    ).toBe(true);

    // Outer root where with bare path and nested array stays anchored to outer row
    const clampedArtifactLens = {
      parent: createLens({ ...fieldMaps, mapName: 'db', model: 'Artifact' }),
      root: {
        where: {
          field: 'grants',
          arrayOperator: ArrayOperator.any,
          condition: {
            field: 'fromVersion',
            operator: Operator.greaterThanEquals,
            path: 'minVersion',
          },
        },
        relations: { grants: {} },
      },
    };
    const narrowedOuterArray = narrowRule(
      { field: 'fromVersion', operator: Operator.exists },
      grantLens,
      { outerLenses: [clampedArtifactLens] },
    );
    expect(
      check(
        narrowedOuterArray,
        { id: 'g-1', fromVersion: 1, minVersion: 0 },
        { outerScopes: [{ id: 'a-1', minVersion: 5, grants: [{ id: 'g-x', fromVersion: 2 }] }] },
      ),
    ).not.toBe(true);
    expect(
      check(
        narrowedOuterArray,
        { id: 'g-1', fromVersion: 1, minVersion: 99 },
        { outerScopes: [{ id: 'a-1', minVersion: 5, grants: [{ id: 'g-x', fromVersion: 6 }] }] },
      ),
    ).toBe(true);
  });

  test('projectRows and readLensValue strip outerScopes from shared CheckOptions', () => {
    const clampedGrantLens = {
      parent: grantBase,
      root: {
        where: { field: 'fromVersion', operator: Operator.lessThanEquals, path: 'maxVersion' },
      },
    };
    const hiddenRow = { id: 'g-1', fromVersion: 5, maxVersion: 1 };
    const sharedOpts: CheckOptions = { outerScopes: [{ maxVersion: 100 }] };

    expect(projectRows(clampedGrantLens, [hiddenRow], sharedOpts)).toEqual([]);
    expect(readLensValue(clampedGrantLens, hiddenRow, 'fromVersion', sharedOpts)).toEqual({
      ok: true,
      value: null,
    });
  });

  test('coerceRule with outerLenses stamps outer-scope fields so DateTime compares chronologically', () => {
    const rule = {
      field: '$$.createdAt',
      operator: Operator.lessThan,
      value: '2026-06-01T00:00:00Z',
    };
    const stamped = coerceRule(rule, grantLens, { outerLenses: [fvLens] });
    expect(stamped).toEqual({ ...rule, coerceType: 'DateTime' });

    // 2026-06-01T02:00:00+05:00 is 2026-05-31T21:00:00Z (earlier than 2026-06-01T00:00:00Z)
    expect(
      check(
        stamped,
        { id: 'g-1', fromVersion: 1 },
        { outerScopes: [{ id: 'fv-1', createdAt: '2026-06-01T02:00:00+05:00' }] },
      ),
    ).toBe(true);
  });
});
