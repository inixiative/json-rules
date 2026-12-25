import { describe, expect, test } from 'bun:test';
import type { LensFieldMap } from '../src/fieldMap/types';
import type { Lens, LensNarrowing } from '../src/lens/types';
import { validateRuleInLens } from '../src/lens/validateRuleInLens';
import { ArrayOperator, Operator } from '../src/operator';
import type { Condition } from '../src/types';

const withParent = (
  parent: Lens | LensNarrowing,
  rest: Omit<LensNarrowing, 'parent'>,
): LensNarrowing => ({ parent, ...rest });

// FIX 3(a) — path (RHS) refs must be gated the same way as field (LHS) refs.
describe('validateRuleInLens — path (RHS) refs are gated', () => {
  const map: LensFieldMap = {
    models: {
      Article: {
        fields: {
          id: { kind: 'scalar', type: 'String' },
          title: { kind: 'scalar', type: 'String' },
          secret: { kind: 'scalar', type: 'String' },
          author: { kind: 'object', type: 'User' },
        },
      },
      User: {
        fields: {
          id: { kind: 'scalar', type: 'String' },
          name: { kind: 'scalar', type: 'String' },
          secret: { kind: 'scalar', type: 'String' },
        },
      },
    },
  };
  const lens: Lens = { maps: { prisma: map }, mapName: 'prisma', model: 'Article' };
  const declared = withParent(lens, { root: { relations: { author: {} } } });

  test('non-$ path to an omitted related field → ok:false', () => {
    const n = withParent(lens, { root: { relations: { author: { omits: ['secret'] } } } });
    const rule: Condition = { field: 'title', operator: Operator.equals, path: 'author.secret' };
    const result = validateRuleInLens(rule, n);
    expect(result.ok).toBe(false);
    expect(result.errors.some((v) => v.path === 'author.secret')).toBe(true);
  });

  test('non-$ path to an IN-lens related field → ok:true (control)', () => {
    const rule: Condition = { field: 'title', operator: Operator.equals, path: 'author.name' };
    expect(validateRuleInLens(rule, declared).ok).toBe(true);
  });

  test('non-$ path to a non-existent field → ok:false', () => {
    const rule: Condition = { field: 'title', operator: Operator.equals, path: 'author.ghost' };
    expect(validateRuleInLens(rule, declared).errors.map((v) => v.code)).toEqual(['not_in_lens']);
  });

  test('non-$ path through a relation that is off → ok:false', () => {
    const rule: Condition = { field: 'title', operator: Operator.equals, path: 'author.name' };
    expect(validateRuleInLens(rule, lens).errors.map((v) => v.code)).toEqual(['not_in_lens']);
  });

  test('$.-prefixed path to an omitted current-element field → ok:false', () => {
    const n = withParent(lens, { root: { omits: ['secret'] } });
    const rule: Condition = { field: 'title', operator: Operator.equals, path: '$.secret' };
    const result = validateRuleInLens(rule, n);
    expect(result.ok).toBe(false);
    expect(result.errors.some((v) => v.path === '$.secret')).toBe(true);
  });
});

// FIX 3(b) — a window's filter (a full Condition) and orderBy must be gated too.
describe('validateRuleInLens — window filter/orderBy are gated', () => {
  const map: LensFieldMap = {
    models: {
      User: {
        fields: {
          id: { kind: 'scalar', type: 'String' },
          email: { kind: 'scalar', type: 'String' },
          posts: { kind: 'object', type: 'Post', isList: true },
        },
      },
      Post: {
        fields: {
          id: { kind: 'scalar', type: 'String' },
          title: { kind: 'scalar', type: 'String' },
          score: { kind: 'scalar', type: 'String' },
        },
      },
    },
  };
  const lens: Lens = { maps: { prisma: map }, mapName: 'prisma', model: 'User' };
  const declared = withParent(lens, { root: { relations: { posts: {} } } });
  const omitScore = withParent(lens, { root: { relations: { posts: { omits: ['score'] } } } });

  test('window filter referencing an omitted element field → ok:false', () => {
    const rule = {
      field: 'posts',
      arrayOperator: ArrayOperator.any,
      filter: { field: 'score', operator: Operator.greaterThan, value: '5' },
      condition: { field: 'title', operator: Operator.equals, value: 'x' },
    } as unknown as Condition;
    const result = validateRuleInLens(rule, omitScore);
    expect(result.ok).toBe(false);
    expect(result.errors.some((v) => v.path === 'score')).toBe(true);
  });

  test('window filter referencing an in-lens element field → ok:true (control)', () => {
    const rule = {
      field: 'posts',
      arrayOperator: ArrayOperator.any,
      filter: { field: 'title', operator: Operator.equals, value: 'x' },
      condition: { field: 'title', operator: Operator.equals, value: 'x' },
    } as unknown as Condition;
    expect(validateRuleInLens(rule, declared).ok).toBe(true);
  });

  test('orderBy on an omitted element field → ok:false', () => {
    const rule = {
      field: 'posts',
      arrayOperator: ArrayOperator.any,
      orderBy: [{ field: 'score', dir: 'asc' }],
      condition: { field: 'title', operator: Operator.equals, value: 'x' },
    } as unknown as Condition;
    const result = validateRuleInLens(rule, omitScore);
    expect(result.ok).toBe(false);
    expect(result.errors.some((v) => v.path === 'score')).toBe(true);
  });

  test('orderBy on an in-lens element field → ok:true (control)', () => {
    const rule = {
      field: 'posts',
      arrayOperator: ArrayOperator.any,
      orderBy: [{ field: 'title', dir: 'asc' }],
      condition: { field: 'title', operator: Operator.equals, value: 'x' },
    } as unknown as Condition;
    expect(validateRuleInLens(rule, declared).ok).toBe(true);
  });
});

// A rule nobody finished: an editor's new row names no field yet.
describe('validateRuleInLens — a blank field name is refused', () => {
  const lens: Lens = {
    maps: {
      prisma: {
        models: {
          User: {
            fields: {
              name: { kind: 'scalar', type: 'String' },
              meta: { kind: 'scalar', type: 'Json' },
              posts: { kind: 'object', type: 'Post', isList: true },
            },
          },
          Post: { fields: { title: { kind: 'scalar', type: 'String' } } },
        },
      },
    },
    mapName: 'prisma',
    model: 'User',
  };
  const declared = withParent(lens, { root: { relations: { posts: {} } } });
  const blank: Condition = { field: '', operator: Operator.equals, value: '' };
  const codes = (rule: Condition) =>
    validateRuleInLens(rule, declared).errors.map((issue) => issue.code);

  test('at the root, in a group, and in the condition on a relation', () => {
    expect(codes(blank)).toEqual(['not_in_lens']);
    expect(codes({ any: [{ field: 'name', operator: Operator.exists }, blank] })).toEqual([
      'not_in_lens',
    ]);
    expect(codes({ field: 'posts', arrayOperator: ArrayOperator.any, condition: blank })).toEqual([
      'not_in_lens',
    ]);
  });

  test('a date rule and an array rule', () => {
    expect(codes({ field: '', dateOperator: 'before', value: '2026-01-01' } as Condition)).toEqual([
      'not_in_lens',
    ]);
    expect(codes({ field: '', arrayOperator: ArrayOperator.notEmpty })).toEqual(['not_in_lens']);
  });

  test('the column an aggregate reads, and one the elements are ordered by', () => {
    expect(
      codes({
        field: 'posts',
        aggregate: { mode: 'sum', field: '' },
        operator: Operator.greaterThan,
        value: 1,
      }),
    ).toEqual(['not_in_lens']);
    expect(
      codes({
        field: 'posts',
        arrayOperator: ArrayOperator.any,
        orderBy: [{ field: '', dir: 'asc' }],
        take: 1,
        condition: { field: 'title', operator: Operator.exists },
      }),
    ).toEqual(['not_in_lens']);
  });

  test('inside a Json value, whose keys the lens does not know, it is a key like any other', () => {
    expect(codes({ field: 'meta', arrayOperator: ArrayOperator.any, condition: blank })).toEqual(
      [],
    );
  });
});
