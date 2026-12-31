import { afterEach, describe, expect, test } from 'bun:test';
import { engineGlobals } from '@inixiative/globals';
import {
  ArrayOperator,
  type Condition,
  DateOperator,
  describeRule,
  describeValue,
  type Lens,
  type LensNarrowing,
  Operator,
  toLensWhereSql,
  toPrisma,
  toSql,
  validateNarrowing,
  validateRuleInLens,
} from '../index';
import type { LensFieldMap } from '../src/fieldMap/types';
import { getWhere } from './fixtures/helpers';

const text = { kind: 'scalar', type: 'String' } as const;
const int = { kind: 'scalar', type: 'Int' } as const;
const dateTime = { kind: 'scalar', type: 'DateTime' } as const;
const textList = { kind: 'scalar', type: 'String', isList: true } as const;

const map: LensFieldMap = {
  models: {
    Customer: {
      fields: {
        id: text,
        note: text,
        score: int,
        createdAt: dateTime,
        tagId: text,
        tag: { kind: 'object', type: 'Tag', fromFields: ['tagId'], toFields: ['id'] },
        backupTagId: text,
        backupTag: { kind: 'object', type: 'Tag', fromFields: ['backupTagId'], toFields: ['id'] },
        tags: { kind: 'object', type: 'Tag', isList: true },
      },
    },
    Tag: {
      fields: {
        id: text,
        name: text,
        code: text,
        rank: int,
        publishedAt: dateTime,
        aliases: textList,
        orgId: text,
        org: { kind: 'object', type: 'Org', fromFields: ['orgId'], toFields: ['id'] },
      },
    },
    Org: {
      fields: { id: text, name: text },
    },
  },
  enums: {},
};

const base: Lens = { maps: { app: map }, mapName: 'app', model: 'Customer' };

const tagLens: LensNarrowing = {
  parent: base,
  root: {
    picks: ['id', 'note', 'score', 'createdAt'],
    relations: {
      tag: {
        picks: ['id', 'name', 'code', 'rank', 'publishedAt', 'aliases'],
        sources: { id: { label: 'name' } },
        relations: { org: { picks: ['id', 'name'] } },
      },
      backupTag: {
        picks: ['id', 'name', 'code'],
      },
      tags: {
        picks: ['id', 'name', 'code', 'rank', 'publishedAt', 'aliases'],
        sources: { id: { label: 'name' } },
        relations: { org: { picks: ['id', 'name'] } },
      },
    },
  },
};

afterEach(() => engineGlobals.reset());

describe('strictSources — rules compare the key, not a source label', () => {
  test('default engineGlobal is true and rejects non-boolean values', () => {
    expect(engineGlobals.get('jsonRules.lens.strictSources')).toBe(true);
    expect(() => engineGlobals.set('jsonRules.lens.strictSources', 'yes' as never)).toThrow(
      /true or false/,
    );
  });

  test('blocks field comparisons on the label and suggests the key', () => {
    for (const rule of [
      { field: 'tag.name', operator: Operator.equals, value: 'VIP' },
      { field: 'tag.name', operator: Operator.notEquals, value: 'VIP' },
      { field: 'tag.name', operator: Operator.contains, value: 'vip' },
      { field: 'tag.name', operator: Operator.startsWith, value: 'vip-' },
      { field: 'tag.name', operator: Operator.in, value: ['VIP'] },
      { field: 'tag.name', operator: Operator.equals, bind: 'tagName' },
    ] as Condition[]) {
      const res = validateRuleInLens(rule, tagLens);
      expect(res.ok).toBe(false);
      expect(res.errors).toEqual([
        {
          path: 'tag.name',
          code: 'source_label_not_comparable',
          message:
            "'tag.name' labels 'tag.id' and cannot be compared in a rule: compare 'tag.id' instead",
        },
      ]);
    }
  });

  test('allows comparing the key and allows all presence checks on the label', () => {
    for (const rule of [
      { field: 'tag.id', operator: Operator.equals, value: 't1' },
      { field: 'tag.name', operator: Operator.exists },
      { field: 'tag.name', operator: Operator.notExists },
      { field: 'tag.name', operator: Operator.isEmpty },
      { field: 'tag.name', operator: Operator.notEmpty },
      { field: 'tag.name', operator: Operator.equals, value: null },
      { field: 'tag.name', operator: Operator.notEquals, value: null },
      // Same model on an unsourced path is unaffected.
      { field: 'backupTag.name', operator: Operator.equals, value: 'VIP' },
    ] as Condition[]) {
      expect(validateRuleInLens(rule, tagLens)).toEqual({ ok: true, errors: [] });
    }
  });

  test('blocks value-side refs (RHS path, scoped refs, offsets, date magnitudes)', () => {
    const rhs: Condition = { field: 'note', operator: Operator.equals, path: 'tag.name' };
    expect(validateRuleInLens(rhs, tagLens).errors).toEqual([
      {
        path: 'tag.name',
        code: 'source_label_not_comparable',
        message:
          "'tag.name' labels 'tag.id' and cannot be compared in a rule: compare 'tag.id' instead",
      },
    ]);

    const scopedRhs: Condition = {
      field: 'tags',
      arrayOperator: ArrayOperator.any,
      condition: { field: 'code', operator: Operator.equals, path: '$.name' },
    };
    expect(validateRuleInLens(scopedRhs, tagLens).errors).toEqual([
      {
        path: '$.name',
        code: 'source_label_not_comparable',
        message: "'$.name' labels '$.id' and cannot be compared in a rule: compare '$.id' instead",
      },
    ]);

    const outerScopedRhs: Condition = {
      field: 'tags',
      arrayOperator: ArrayOperator.any,
      condition: { field: 'code', operator: Operator.equals, path: '$$.tag.name' },
    };
    expect(validateRuleInLens(outerScopedRhs, tagLens).errors).toEqual([
      {
        path: '$$.tag.name',
        code: 'source_label_not_comparable',
        message:
          "'$$.tag.name' labels '$$.tag.id' and cannot be compared in a rule: compare '$$.tag.id' instead",
      },
    ]);

    const numericLabelLens: LensNarrowing = {
      parent: base,
      root: {
        picks: ['score', 'createdAt'],
        relations: {
          tag: { picks: ['id', 'rank', 'publishedAt'], sources: { id: { label: 'rank' } } },
        },
      },
    };
    const offsetRule: Condition = {
      field: 'score',
      operator: Operator.equals,
      value: 10,
      offset: { path: 'tag.rank' },
    };
    expect(validateRuleInLens(offsetRule, numericLabelLens).errors.map((e) => e.code)).toEqual([
      'source_label_not_comparable',
    ]);

    const magnitudeRule: Condition = {
      field: 'createdAt',
      dateOperator: DateOperator.after,
      value: { ago: { days: { path: 'tag.rank' } } },
    };
    expect(validateRuleInLens(magnitudeRule, numericLabelLens).errors.map((e) => e.code)).toEqual([
      'source_label_not_comparable',
    ]);
  });

  test('blocks date operators on a DateTime label', () => {
    const dateLabelLens: LensNarrowing = {
      parent: base,
      root: {
        relations: {
          tag: { picks: ['id', 'publishedAt'], sources: { id: { label: 'publishedAt' } } },
        },
      },
    };
    const res = validateRuleInLens(
      { field: 'tag.publishedAt', dateOperator: DateOperator.before, value: '2026-01-01' },
      dateLabelLens,
    );
    expect(res.errors.map((e) => e.code)).toEqual(['source_label_not_comparable']);
    expect(
      validateRuleInLens({ field: 'tag.publishedAt', operator: Operator.exists }, dateLabelLens).ok,
    ).toBe(true);
  });

  test('blocks dotted labels from the declaring visit and suggests its key', () => {
    const dottedLens: LensNarrowing = {
      parent: base,
      root: {
        relations: {
          tag: {
            picks: ['id', 'name'],
            sources: { id: { label: 'org.name' } },
            relations: { org: { picks: ['id', 'name'] } },
          },
          tags: {
            picks: ['id', 'name'],
            sources: { id: { label: 'org.name' } },
            relations: { org: { picks: ['id', 'name'] } },
          },
        },
      },
    };
    expect(validateNarrowing(dottedLens).ok).toBe(true);
    expect(
      validateRuleInLens(
        { field: 'tag.org.name', operator: Operator.equals, value: 'Acme' },
        dottedLens,
      ).errors,
    ).toEqual([
      {
        path: 'tag.org.name',
        code: 'source_label_not_comparable',
        message:
          "'tag.org.name' labels 'tag.id' and cannot be compared in a rule: compare 'tag.id' instead",
      },
    ]);
    expect(
      validateRuleInLens(
        {
          field: 'tags',
          arrayOperator: ArrayOperator.any,
          condition: { field: 'org.name', operator: Operator.equals, value: 'Acme' },
        },
        dottedLens,
      ).errors,
    ).toEqual([
      {
        path: 'org.name',
        code: 'source_label_not_comparable',
        message: "'org.name' labels 'id' and cannot be compared in a rule: compare 'id' instead",
      },
    ]);
    // Tag's own `name` is not the label here, so it remains comparable.
    expect(
      validateRuleInLens({ field: 'tag.name', operator: Operator.equals, value: 'VIP' }, dottedLens)
        .ok,
    ).toBe(true);
  });

  test('blocks aggregate comparisons on labels, while allowing presence, count, orderBy, and value reads', () => {
    for (const rule of [
      {
        field: 'tags',
        aggregate: { mode: 'pick', field: 'name' },
        take: 1,
        operator: Operator.equals,
        value: 'VIP',
      },
      {
        field: 'tags',
        aggregate: { mode: 'pick', field: 'name' },
        take: 3,
        operator: Operator.contains,
        value: 'VIP',
      },
      {
        field: 'tags',
        aggregate: { mode: 'pick', field: 'name' },
        operator: Operator.contains,
        value: 'VIP',
      },
      {
        field: 'tags',
        aggregate: { mode: 'count' },
        filter: { field: 'name', operator: Operator.equals, value: 'VIP' },
        operator: Operator.greaterThan,
        value: 0,
      },
    ] as Condition[]) {
      expect(validateRuleInLens(rule, tagLens).errors.map((e) => e.code)).toEqual([
        'source_label_not_comparable',
      ]);
    }

    const numericLabelLens: LensNarrowing = {
      parent: base,
      root: {
        relations: {
          tags: { picks: ['id', 'rank'], sources: { id: { label: 'rank' } } },
        },
      },
    };
    for (const mode of ['sum', 'avg'] as const) {
      expect(
        validateRuleInLens(
          {
            field: 'tags',
            aggregate: { mode, field: 'rank' },
            operator: Operator.greaterThan,
            value: 1,
          },
          numericLabelLens,
        ).errors.map((e) => e.code),
      ).toEqual(['source_label_not_comparable']);
    }

    for (const allowed of [
      {
        field: 'tags',
        aggregate: { mode: 'pick', field: 'name' },
        take: 1,
        operator: Operator.exists,
      },
      {
        field: 'tags',
        aggregate: { mode: 'pick', field: 'name' },
        operator: Operator.isEmpty,
      },
      {
        field: 'tags',
        aggregate: { mode: 'count' },
        operator: Operator.greaterThan,
        value: 0,
      },
      // Window orderBy on a label is allowed (sorting, not row identification).
      {
        field: 'tags',
        aggregate: { mode: 'pick', field: 'id' },
        orderBy: [{ field: 'rank', dir: 'asc' }],
        take: 1,
        operator: Operator.equals,
        value: 't1',
      },
    ] as Condition[]) {
      expect(validateRuleInLens(allowed, tagLens)).toEqual({ ok: true, errors: [] });
    }

    // Value reads (`describeValue`) remain allowed for path reads, presence ifs, and aggregates.
    expect(describeValue({ path: 'tag.name' }, tagLens).errors).toEqual([]);
    expect(
      describeValue(
        {
          if: { field: 'tag.name', operator: Operator.exists },
          then: { path: 'tag.name' },
          else: 'none',
        },
        tagLens,
      ).errors,
    ).toEqual([]);
    expect(
      describeValue({ field: 'tags', aggregate: { mode: 'distinct', field: 'name' } }, tagLens)
        .errors,
    ).toEqual([]);
    // An `if` inside a value expression that compares a label is still refused.
    expect(
      describeValue(
        {
          if: { field: 'tag.name', operator: Operator.equals, value: 'VIP' },
          then: 'yes',
          else: 'no',
        },
        tagLens,
      ).errors.map((e) => e.code),
    ).toEqual(['source_label_not_comparable']);
  });

  test('blocks non-presence array/aggregate rules on a scalar-list label', () => {
    const listLabelLens: LensNarrowing = {
      parent: base,
      root: {
        relations: {
          tag: { picks: ['id', 'aliases'], sources: { id: { label: 'aliases' } } },
          tags: { picks: ['code'] },
        },
      },
    };
    expect(
      validateRuleInLens(
        { field: 'tag.aliases', arrayOperator: ArrayOperator.empty },
        listLabelLens,
      ).ok,
    ).toBe(true);
    expect(
      validateRuleInLens(
        { field: 'tag.aliases', arrayOperator: ArrayOperator.notEmpty },
        listLabelLens,
      ).ok,
    ).toBe(true);
    expect(
      validateRuleInLens(
        {
          field: 'tag.aliases',
          arrayOperator: ArrayOperator.any,
          condition: { field: '$', operator: Operator.equals, value: 'vip' },
        },
        listLabelLens,
      ).errors.map((e) => e.code),
    ).toEqual(['source_label_not_comparable']);
    expect(
      validateRuleInLens(
        {
          field: 'tag.aliases',
          arrayOperator: ArrayOperator.empty,
          filter: { field: '$', operator: Operator.equals, value: 'vip' },
        },
        listLabelLens,
      ).errors.map((e) => e.code),
    ).toEqual(['source_label_not_comparable']);
    expect(
      validateRuleInLens(
        {
          field: 'tag.aliases',
          aggregate: { mode: 'pick' },
          operator: Operator.contains,
          value: 'vip',
        },
        listLabelLens,
      ).errors.map((e) => e.code),
    ).toEqual(['source_label_not_comparable']);
    // Scalar-list label comparisons inside aggregate filters and item-scope RHS refs are also blocked.
    for (const rule of [
      {
        field: 'tag.aliases',
        aggregate: { mode: 'pick' },
        take: 1,
        filter: { field: '$', operator: Operator.equals, value: 'vip' },
        operator: Operator.exists,
      },
      {
        field: 'tag.aliases',
        aggregate: { mode: 'pick' },
        take: 1,
        filter: { field: '$$.note', operator: Operator.equals, path: '$' },
        operator: Operator.exists,
      },
      {
        field: 'tag.aliases',
        arrayOperator: ArrayOperator.any,
        condition: {
          field: '$$.tags',
          arrayOperator: ArrayOperator.any,
          condition: { field: 'code', operator: Operator.equals, path: '$$' },
        },
      },
    ] as Condition[]) {
      expect(validateRuleInLens(rule, listLabelLens).errors.map((e) => e.code)).toEqual([
        'source_label_not_comparable',
      ]);
    }
    expect(
      describeValue(
        {
          field: 'tag.aliases',
          aggregate: { mode: 'distinct' },
          filter: { field: '$', operator: Operator.equals, value: 'vip' },
        },
        listLabelLens,
      ).errors.map((e) => e.code),
    ).toEqual(['source_label_not_comparable']);
  });

  test('allows self-labelled sources and never lets a second source on the label override protection', () => {
    const selfLabelled: LensNarrowing = {
      parent: base,
      root: {
        relations: { tag: { picks: ['name'], sources: { name: { label: 'name' } } } },
      },
    };
    expect(
      validateRuleInLens(
        { field: 'tag.name', operator: Operator.equals, value: 'VIP' },
        selfLabelled,
      ).ok,
    ).toBe(true);

    const doubleSourced: LensNarrowing = {
      parent: base,
      root: {
        relations: {
          tag: { picks: ['id', 'name'], sources: { id: { label: 'name' }, name: true } },
        },
      },
    };
    expect(
      validateRuleInLens(
        { field: 'tag.name', operator: Operator.equals, value: 'VIP' },
        doubleSourced,
      ).errors.map((e) => e.code),
    ).toEqual(['source_label_not_comparable']);
  });
});

describe('strictSources — monotonic across layers and exempt on surface wheres', () => {
  test('hiding the key, shutting the source, or relabelling never reopens an earlier label', () => {
    const byNameRule: Condition = { field: 'tag.name', operator: Operator.equals, value: 'VIP' };
    const byCodeRule: Condition = { field: 'tag.code', operator: Operator.equals, value: 'V' };

    const keyHidden: LensNarrowing = {
      parent: tagLens,
      root: { relations: { tag: { omits: ['id'] } } },
    };
    expect(validateNarrowing(keyHidden).ok).toBe(true);
    expect(validateRuleInLens(byNameRule, keyHidden).errors).toEqual([
      {
        path: 'tag.name',
        code: 'source_label_not_comparable',
        message: "'tag.name' labels 'id' and cannot be compared in a rule",
      },
    ]);

    const shut: LensNarrowing = {
      parent: tagLens,
      root: { relations: { tag: { sources: { id: false } } } },
    };
    expect(validateRuleInLens(byNameRule, shut).errors.map((e) => e.code)).toEqual([
      'source_label_not_comparable',
    ]);

    const relabelled: LensNarrowing = {
      parent: tagLens,
      root: { relations: { tag: { sources: { id: { label: 'code' } } } } },
    };
    expect(validateNarrowing(relabelled).ok).toBe(true);
    expect(validateRuleInLens(byNameRule, relabelled).errors.map((e) => e.code)).toEqual([
      'source_label_not_comparable',
    ]);
    expect(validateRuleInLens(byCodeRule, relabelled).errors.map((e) => e.code)).toEqual([
      'source_label_not_comparable',
    ]);
  });

  test('when two sources share a label and one key is hidden, suggests the key still shown', () => {
    const shared: LensNarrowing = {
      parent: base,
      root: {
        relations: {
          tag: {
            picks: ['id', 'code', 'name'],
            sources: { id: { label: 'name' }, code: { label: 'name' } },
          },
        },
      },
    };
    const hideId: LensNarrowing = {
      parent: shared,
      root: { relations: { tag: { omits: ['id'] } } },
    };
    expect(
      validateRuleInLens({ field: 'tag.name', operator: Operator.equals, value: 'VIP' }, hideId)
        .errors,
    ).toEqual([
      {
        path: 'tag.name',
        code: 'source_label_not_comparable',
        message:
          "'tag.name' labels 'tag.code' and cannot be compared in a rule: compare 'tag.code' instead",
      },
    ]);
  });

  test('does not block a label on an unvalidated lens whose key was never shown', () => {
    const unvalidated: LensNarrowing = {
      parent: base,
      mapDefaults: { app: { models: { Tag: { sources: { id: { label: 'name' } } } } } },
      root: { relations: { tag: { picks: ['name'] } } },
    };
    expect(
      validateRuleInLens(
        { field: 'tag.name', operator: Operator.equals, value: 'VIP' },
        unvalidated,
      ).ok,
    ).toBe(true);
  });

  test('lens wheres and source wheres stay allowed to filter by the label under strict mode', () => {
    const filteredLayer1: LensNarrowing = {
      parent: base,
      root: {
        relations: {
          tag: {
            picks: ['id', 'name'],
            where: { field: 'name', operator: Operator.notEquals, value: 'Internal' },
            sources: {
              id: {
                label: 'name',
                where: { field: 'name', operator: Operator.startsWith, value: 'vip-' },
              },
            },
          },
        },
      },
    };
    expect(validateNarrowing(filteredLayer1)).toEqual({ ok: true, errors: [] });

    const filteredLayer2: LensNarrowing = {
      parent: tagLens,
      root: {
        relations: {
          tag: {
            where: { field: 'name', operator: Operator.startsWith, value: 'vip-' },
            sources: {
              id: { where: { field: 'name', operator: Operator.notEquals, value: 'vip-old' } },
            },
          },
        },
      },
    };
    expect(validateNarrowing(filteredLayer2)).toEqual({ ok: true, errors: [] });
  });
});

describe('strictSources — compilers, describeRule, and engineGlobals.with', () => {
  const byName: Condition = { field: 'tag.name', operator: Operator.equals, value: 'VIP' };

  test('toPrisma, toSql, toLensWhereSql, and describeRule enforce strictSources by default', () => {
    expect(() => toPrisma(byName, { lens: tagLens })).toThrow(/compare 'tag\.id' instead/);
    expect(() => toSql(byName, { lens: tagLens })).toThrow(/compare 'tag\.id' instead/);
    expect(describeRule(byName, tagLens).errors.map((e) => e.code)).toEqual([
      'source_label_not_comparable',
    ]);
    // Lens clamps filtering by label still compile through toLensWhereSql.
    const clamped: LensNarrowing = {
      parent: tagLens,
      root: {
        relations: {
          tag: { where: { field: 'name', operator: Operator.equals, value: 'VIP' } },
        },
      },
    };
    expect(() => toLensWhereSql(clamped, { columns: { 'tag.name': '"t"."name"' } })).not.toThrow();
  });

  test('engineGlobals.with relaxes the check for ephemeral filters and restores strictness after', () => {
    const relaxed = engineGlobals.with({ 'jsonRules.lens.strictSources': false }, () => ({
      gate: validateRuleInLens(byName, tagLens),
      prisma: toPrisma(byName, { lens: tagLens }),
      sql: toSql(byName, { lens: tagLens }),
      desc: describeRule(byName, tagLens),
    }));
    expect(relaxed.gate).toEqual({ ok: true, errors: [] });
    expect(getWhere(relaxed.prisma)).toBeDefined();
    expect(relaxed.sql.sql).toContain('"name"');
    expect(relaxed.desc.errors).toEqual([]);

    // Strict again outside the block.
    expect(validateRuleInLens(byName, tagLens).ok).toBe(false);
    expect(() => toPrisma(byName, { lens: tagLens })).toThrow(/compare 'tag\.id' instead/);
  });
});
