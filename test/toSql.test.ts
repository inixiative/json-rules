import { describe, expect, it } from 'bun:test';
import type { LensFieldMap } from '../index';
import { ArrayOperator, DateOperator, Operator, toSql } from '../index';

const nativeArrayMap: LensFieldMap = {
  models: {
    Test: {
      fields: {
        tags: { kind: 'scalar', type: 'String', isList: true },
        items: { kind: 'scalar', type: 'String', isList: true },
      },
    },
  },
};

describe('toSql', () => {
  describe('field operators', () => {
    it('equals', () => {
      const { sql, params } = toSql({
        field: 'status',
        operator: Operator.equals,
        value: 'active',
      });
      expect(sql).toBe('"status" = $1');
      expect(params).toEqual(['active']);
    });

    it('equals null', () => {
      const { sql, params } = toSql({ field: 'deletedAt', operator: Operator.equals, value: null });
      expect(sql).toBe('"deletedAt" IS NULL');
      expect(params).toEqual([]);
    });

    it('notEquals', () => {
      const { sql, params } = toSql({
        field: 'role',
        operator: Operator.notEquals,
        value: 'guest',
      });
      expect(sql).toBe('("role" <> $1 OR "role" IS NULL)');
      expect(params).toEqual(['guest']);
    });

    it('notEquals null', () => {
      const { sql, params } = toSql({ field: 'email', operator: Operator.notEquals, value: null });
      expect(sql).toBe('"email" IS NOT NULL');
      expect(params).toEqual([]);
    });

    it('lessThan', () => {
      const { sql, params } = toSql({ field: 'age', operator: Operator.lessThan, value: 18 });
      expect(sql).toBe('"age" < $1');
      expect(params).toEqual([18]);
    });

    it('lessThanEquals', () => {
      const { sql, params } = toSql({
        field: 'price',
        operator: Operator.lessThanEquals,
        value: 100,
      });
      expect(sql).toBe('"price" <= $1');
      expect(params).toEqual([100]);
    });

    it('greaterThan', () => {
      const { sql, params } = toSql({ field: 'score', operator: Operator.greaterThan, value: 50 });
      expect(sql).toBe('"score" > $1');
      expect(params).toEqual([50]);
    });

    it('greaterThanEquals', () => {
      const { sql, params } = toSql({
        field: 'rating',
        operator: Operator.greaterThanEquals,
        value: 4.5,
      });
      expect(sql).toBe('"rating" >= $1');
      expect(params).toEqual([4.5]);
    });

    it('in', () => {
      const { sql, params } = toSql({
        field: 'status',
        operator: Operator.in,
        value: ['active', 'pending'],
      });
      expect(sql).toBe('"status" = ANY($1)');
      expect(params).toEqual([['active', 'pending']]);
    });

    it('in empty array', () => {
      const { sql, params } = toSql({ field: 'status', operator: Operator.in, value: [] });
      expect(sql).toBe('FALSE');
      expect(params).toEqual([]);
    });

    it('notIn', () => {
      const { sql, params } = toSql({
        field: 'type',
        operator: Operator.notIn,
        value: ['spam', 'deleted'],
      });
      expect(sql).toBe('("type" <> ALL($1) OR "type" IS NULL)');
      expect(params).toEqual([['spam', 'deleted']]);
    });

    it('notIn empty array', () => {
      const { sql, params } = toSql({ field: 'type', operator: Operator.notIn, value: [] });
      expect(sql).toBe('TRUE');
      expect(params).toEqual([]);
    });

    it('contains', () => {
      const { sql, params } = toSql({ field: 'name', operator: Operator.contains, value: 'test' });
      expect(sql).toBe('"name" LIKE $1');
      expect(params).toEqual(['%test%']);
    });

    it('notContains', () => {
      const { sql, params } = toSql({
        field: 'email',
        operator: Operator.notContains,
        value: 'spam',
      });
      expect(sql).toBe('("email" NOT LIKE $1 OR "email" IS NULL)');
      expect(params).toEqual(['%spam%']);
    });

    it('startsWith', () => {
      const { sql, params } = toSql({
        field: 'name',
        operator: Operator.startsWith,
        value: 'Admin',
      });
      expect(sql).toBe('"name" LIKE $1');
      expect(params).toEqual(['Admin%']);
    });

    it('endsWith', () => {
      const { sql, params } = toSql({
        field: 'email',
        operator: Operator.endsWith,
        value: '@gmail.com',
      });
      expect(sql).toBe('"email" LIKE $1');
      expect(params).toEqual(['%@gmail.com']);
    });

    it('matches (regex)', () => {
      const { sql, params } = toSql({ field: 'phone', operator: Operator.matches, value: '^\\+1' });
      expect(sql).toBe('"phone" ~ $1');
      expect(params).toEqual(['^\\+1']);
    });

    it('notMatches', () => {
      const { sql, params } = toSql({
        field: 'code',
        operator: Operator.notMatches,
        value: 'test',
      });
      expect(sql).toBe('("code" !~ $1 OR "code" IS NULL)');
      expect(params).toEqual(['test']);
    });

    it('between', () => {
      const { sql, params } = toSql({ field: 'age', operator: Operator.between, value: [18, 65] });
      expect(sql).toBe('"age" BETWEEN $1 AND $2');
      expect(params).toEqual([18, 65]);
    });

    it('[P2] between auto-sorts reversed range', () => {
      const { sql, params } = toSql({ field: 'age', operator: Operator.between, value: [65, 18] });
      expect(sql).toBe('"age" BETWEEN $1 AND $2');
      expect(params).toEqual([18, 65]);
    });

    it('notBetween', () => {
      const { sql, params } = toSql({
        field: 'score',
        operator: Operator.notBetween,
        value: [0, 10],
      });
      expect(sql).toBe('("score" NOT BETWEEN $1 AND $2 OR "score" IS NULL)');
      expect(params).toEqual([0, 10]);
    });

    it('[P2] notBetween auto-sorts reversed range', () => {
      const { sql, params } = toSql({
        field: 'score',
        operator: Operator.notBetween,
        value: [10, 0],
      });
      expect(sql).toBe('("score" NOT BETWEEN $1 AND $2 OR "score" IS NULL)');
      expect(params).toEqual([0, 10]);
    });

    it('isEmpty', () => {
      const { sql, params } = toSql({ field: 'bio', operator: Operator.isEmpty, value: true });
      expect(sql).toBe('("bio" IS NULL OR "bio" = \'\')');
      expect(params).toEqual([]);
    });

    it('notEmpty', () => {
      const { sql, params } = toSql({ field: 'name', operator: Operator.notEmpty, value: true });
      expect(sql).toBe('("name" IS NOT NULL AND "name" <> \'\')');
      expect(params).toEqual([]);
    });

    it('exists', () => {
      const { sql, params } = toSql({ field: 'avatar', operator: Operator.exists, value: true });
      expect(sql).toBe('"avatar" IS NOT NULL');
      expect(params).toEqual([]);
    });

    it('notExists', () => {
      const { sql, params } = toSql({
        field: 'deletedAt',
        operator: Operator.notExists,
        value: true,
      });
      expect(sql).toBe('"deletedAt" IS NULL');
      expect(params).toEqual([]);
    });
  });

  describe('JSON path fields', () => {
    it('single level JSON path', () => {
      const { sql, params } = toSql({
        field: 'data.theme',
        operator: Operator.equals,
        value: 'dark',
      });
      expect(sql).toBe(`("data" @> $1::jsonb AND "data"->'theme' = $2::jsonb)`);
      expect(params).toEqual(['{"theme":"dark"}', '"dark"']);
    });

    it('nested JSON path', () => {
      const { sql, params } = toSql({
        field: 'settings.display.mode',
        operator: Operator.equals,
        value: 'compact',
      });
      expect(sql).toBe(`("settings" @> $1::jsonb AND "settings"->'display'->'mode' = $2::jsonb)`);
      expect(params).toEqual(['{"display":{"mode":"compact"}}', '"compact"']);
    });
  });

  describe('date operators', () => {
    it('before', () => {
      const date = new Date('2024-01-01');
      const { sql, params } = toSql({
        field: 'createdAt',
        dateOperator: DateOperator.before,
        value: date,
      });
      expect(sql).toBe('"createdAt" < $1');
      expect(params).toEqual([date.toISOString()]);
    });

    it('after', () => {
      const date = new Date('2024-01-01');
      const { sql, params } = toSql({
        field: 'updatedAt',
        dateOperator: DateOperator.after,
        value: date,
      });
      expect(sql).toBe('"updatedAt" > $1');
      expect(params).toEqual([date.toISOString()]);
    });

    it('onOrBefore', () => {
      const date = new Date('2024-12-31');
      const { sql, params } = toSql({
        field: 'expiresAt',
        dateOperator: DateOperator.onOrBefore,
        value: date,
      });
      expect(sql).toBe('"expiresAt" <= $1');
      expect(params).toEqual([date.toISOString()]);
    });

    it('onOrAfter', () => {
      const date = new Date('2024-01-01');
      const { sql, params } = toSql({
        field: 'startDate',
        dateOperator: DateOperator.onOrAfter,
        value: date,
      });
      expect(sql).toBe('"startDate" >= $1');
      expect(params).toEqual([date.toISOString()]);
    });

    it('between dates', () => {
      const start = new Date('2024-01-01');
      const end = new Date('2024-12-31');
      const { sql, params } = toSql({
        field: 'eventDate',
        dateOperator: DateOperator.between,
        value: [start, end],
      });
      expect(sql).toBe('"eventDate" BETWEEN $1 AND $2');
      expect(params).toEqual([start.toISOString(), end.toISOString()]);
    });

    it('[P2] between dates auto-sorts reversed range', () => {
      const start = new Date('2024-01-01');
      const end = new Date('2024-12-31');
      const { sql, params } = toSql({
        field: 'eventDate',
        dateOperator: DateOperator.between,
        value: [end, start],
      });
      expect(sql).toBe('"eventDate" BETWEEN $1 AND $2');
      expect(params).toEqual([start.toISOString(), end.toISOString()]);
    });

    it('[P2] notBetween dates auto-sorts reversed range', () => {
      const start = new Date('2024-01-01');
      const end = new Date('2024-12-31');
      const { sql, params } = toSql({
        field: 'eventDate',
        dateOperator: DateOperator.notBetween,
        value: [end, start],
      });
      expect(sql).toBe('("eventDate" NOT BETWEEN $1 AND $2 OR "eventDate" IS NULL)');
      expect(params).toEqual([start.toISOString(), end.toISOString()]);
    });

    it('dayIn', () => {
      const { sql, params } = toSql({
        field: 'scheduledAt',
        dateOperator: DateOperator.dayIn,
        value: ['monday', 'wednesday', 'friday'],
      });
      expect(sql).toBe(
        `EXTRACT(DOW FROM (to_timestamp(EXTRACT(EPOCH FROM "scheduledAt")) AT TIME ZONE $1)) = ANY($2)`,
      );
      expect(params).toEqual(['UTC', [1, 3, 5]]);
    });

    it('dayNotIn', () => {
      const { sql, params } = toSql({
        field: 'deliveryDate',
        dateOperator: DateOperator.dayNotIn,
        value: ['saturday', 'sunday'],
      });
      expect(sql).toBe(
        `(EXTRACT(DOW FROM (to_timestamp(EXTRACT(EPOCH FROM "deliveryDate")) AT TIME ZONE $1)) <> ALL($2) OR "deliveryDate" IS NULL)`,
      );
      expect(params).toEqual(['UTC', [6, 0]]);
    });
  });

  describe('array operators', () => {
    describe('jsonb (default)', () => {
      it('empty', () => {
        const { sql, params } = toSql({ field: 'tags', arrayOperator: ArrayOperator.empty });
        expect(sql).toBe(
          `(CASE WHEN jsonb_typeof("tags") = 'array' THEN jsonb_array_length("tags") = 0 ELSE TRUE END)`,
        );
        expect(params).toEqual([]);
      });

      it('notEmpty', () => {
        const { sql, params } = toSql({ field: 'items', arrayOperator: ArrayOperator.notEmpty });
        expect(sql).toBe(
          `(CASE WHEN jsonb_typeof("items") = 'array' THEN jsonb_array_length("items") > 0 ELSE FALSE END)`,
        );
        expect(params).toEqual([]);
      });
    });

    describe('native (TEXT[], INT[], etc.)', () => {
      it('empty', () => {
        const { sql, params } = toSql(
          { field: 'tags', arrayOperator: ArrayOperator.empty },
          { map: nativeArrayMap, model: 'Test' },
        );
        expect(sql).toBe('("t0"."tags" IS NULL OR cardinality("t0"."tags") = 0)');
        expect(params).toEqual([]);
      });

      it('notEmpty', () => {
        const { sql, params } = toSql(
          { field: 'items', arrayOperator: ArrayOperator.notEmpty },
          { map: nativeArrayMap, model: 'Test' },
        );
        expect(sql).toBe('cardinality("t0"."items") > 0');
        expect(params).toEqual([]);
      });
    });

    it("throws for a condition on an item's fields", () => {
      expect(() =>
        toSql({
          field: 'items',
          arrayOperator: ArrayOperator.all,
          condition: { field: 'active', operator: Operator.equals, value: true },
        }),
      ).toThrow("'active', a field of a list item, has no SQL form");
    });
  });

  describe('logical operators', () => {
    it('all (AND)', () => {
      const { sql, params } = toSql({
        all: [
          { field: 'status', operator: Operator.equals, value: 'active' },
          { field: 'verified', operator: Operator.equals, value: true },
        ],
      });
      expect(sql).toBe('("status" = $1 AND "verified" = $2)');
      expect(params).toEqual(['active', true]);
    });

    it('any (OR)', () => {
      const { sql, params } = toSql({
        any: [
          { field: 'role', operator: Operator.equals, value: 'admin' },
          { field: 'role', operator: Operator.equals, value: 'superadmin' },
        ],
      });
      expect(sql).toBe('("role" = $1 OR "role" = $2)');
      expect(params).toEqual(['admin', 'superadmin']);
    });

    it('empty all', () => {
      const { sql, params } = toSql({ all: [] });
      expect(sql).toBe('TRUE');
      expect(params).toEqual([]);
    });

    it('empty any', () => {
      const { sql, params } = toSql({ any: [] });
      expect(sql).toBe('FALSE');
      expect(params).toEqual([]);
    });

    it('if/then', () => {
      const { sql, params } = toSql({
        if: { field: 'type', operator: Operator.equals, value: 'premium' },
        then: { field: 'credits', operator: Operator.greaterThan, value: 0 },
      });
      expect(sql).toBe('(("type" = $1) IS NOT TRUE OR "credits" > $2)');
      expect(params).toEqual(['premium', 0]);
    });

    it('if/then/else', () => {
      const { sql, params } = toSql({
        if: { field: 'type', operator: Operator.equals, value: 'trial' },
        then: { field: 'daysLeft', operator: Operator.greaterThan, value: 0 },
        else: { field: 'subscribed', operator: Operator.equals, value: true },
      });
      // Reuses $1 for the if clause in both branches (efficient)
      expect(sql).toBe(
        '((("type" = $1) IS NOT TRUE OR "daysLeft" > $2) AND (("type" = $1) IS TRUE OR "subscribed" = $3))',
      );
      expect(params).toEqual(['trial', 0, true]);
    });

    it('nested logical operators', () => {
      const { sql, params } = toSql({
        all: [
          { field: 'deletedAt', operator: Operator.equals, value: null },
          {
            any: [
              { field: 'public', operator: Operator.equals, value: true },
              { field: 'ownerId', operator: Operator.equals, value: 'user123' },
            ],
          },
        ],
      });
      expect(sql).toBe('("deletedAt" IS NULL AND ("public" = $1 OR "ownerId" = $2))');
      expect(params).toEqual([true, 'user123']);
    });
  });

  describe('boolean conditions', () => {
    it('true', () => {
      const { sql, params } = toSql(true);
      expect(sql).toBe('TRUE');
      expect(params).toEqual([]);
    });

    it('false', () => {
      const { sql, params } = toSql(false);
      expect(sql).toBe('FALSE');
      expect(params).toEqual([]);
    });
  });

  describe('error cases', () => {
    it('throws for between without array', () => {
      expect(() => toSql({ field: 'age', operator: Operator.between, value: 18 })).toThrow(
        'between operator requires an array of two values',
      );
    });

    it('throws for unknown day name', () => {
      expect(() =>
        toSql({ field: 'date', dateOperator: DateOperator.dayIn, value: ['notaday'] }),
      ).toThrow('Unknown day name: notaday');
    });
  });

  describe('aggregate condition filtering', () => {
    it('throws for condition on aggregate — not yet supported', () => {
      expect(() =>
        toSql({
          field: 'orders',
          aggregate: { mode: 'sum', field: 'total' },
          condition: { field: 'status', operator: Operator.equals, value: 'completed' },
          operator: Operator.greaterThan,
          value: 1000,
        }),
      ).toThrow('not yet supported by toSql()');
    });

    it('aggregate without condition still works', () => {
      const { sql, params } = toSql({
        field: 'orders',
        aggregate: { mode: 'sum', field: 'total' },
        operator: Operator.greaterThan,
        value: 1000,
      });
      expect(sql).toContain('SUM');
      expect(params).toEqual([1000]);
    });
  });
});
