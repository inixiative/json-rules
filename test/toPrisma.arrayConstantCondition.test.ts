import { describe, expect, it } from 'bun:test';
import { ArrayOperator, toPrisma } from '../index';
import { getWhere } from './fixtures/helpers';

// A constant condition is a real condition: `false` is "no element qualifies", not a missing
// one. The other array paths (count steps, toSql) already test `=== undefined`; these pin the
// some/every/none compile to the same reading, so a lens can turn a relation off with `false`.
const map = {
  models: {
    User: { fields: { posts: { kind: 'object', type: 'Post', isList: true, isRequired: true } } },
    Post: { fields: { title: { kind: 'scalar', type: 'String', isRequired: false } } },
  },
} as never;

const opts = { map, model: 'User' };
const where = (arrayOperator: ArrayOperator, condition: boolean) =>
  getWhere(toPrisma({ field: 'posts', arrayOperator, condition } as never, opts));
const MATCH_NOTHING = { OR: [] };

describe('toPrisma: an array rule whose condition is a constant', () => {
  it('any: false matches no element, true matches any element', () => {
    expect(where(ArrayOperator.any, false)).toEqual({ posts: { some: MATCH_NOTHING } });
    expect(where(ArrayOperator.any, true)).toEqual({ posts: { some: {} } });
  });

  it('none: false holds for every row, true only where there is no element', () => {
    expect(where(ArrayOperator.none, false)).toEqual({ posts: { none: MATCH_NOTHING } });
    expect(where(ArrayOperator.none, true)).toEqual({ posts: { none: {} } });
  });

  it('all: false holds only where there is no element, true for every row', () => {
    expect(where(ArrayOperator.all, false)).toEqual({ posts: { none: {} } });
    expect(where(ArrayOperator.all, true)).toEqual({ posts: { none: MATCH_NOTHING } });
  });

  it('still refuses an array rule with no condition at all', () => {
    for (const arrayOperator of [ArrayOperator.any, ArrayOperator.none, ArrayOperator.all]) {
      expect(() => toPrisma({ field: 'posts', arrayOperator } as never, opts)).toThrow(
        /requires a condition to check against array elements/,
      );
    }
  });
});
