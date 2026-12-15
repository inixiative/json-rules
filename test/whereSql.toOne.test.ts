import { describe, expect, it } from 'bun:test';
import type { Condition, FieldMapSet, Lens, LensNarrowing } from '../index';
import { engineGlobals, Operator, SqlDialect, toLensWhereSql, toWhereSql } from '../index';
import { whereSqlMaps } from './fixtures/whereSql';

const maps: FieldMapSet['maps'] = {
  app: {
    models: {
      BrandReferenceRequest: {
        fields: {
          id: { kind: 'scalar', type: 'Int' },
          status: { kind: 'scalar', type: 'String' },
          deletedAt: { kind: 'scalar', type: 'DateTime' },
          brandReferenceRequestFanUsers: {
            kind: 'object',
            type: 'BrandReferenceRequestFanUser',
            isList: true,
            relationName: 'RequestFanUsers',
            fromFields: [],
            toFields: [],
          },
        },
      },
      BrandReferenceRequestFanUser: {
        fields: {
          id: { kind: 'scalar', type: 'Int' },
          requestId: { kind: 'scalar', type: 'Int' },
          request: {
            kind: 'object',
            type: 'BrandReferenceRequest',
            relationName: 'RequestFanUsers',
            fromFields: ['requestId'],
            toFields: ['id'],
          },
        },
      },
    },
  },
};

const onMysql = <T>(fn: () => T): T =>
  engineGlobals.with({ sql: { dialect: SqlDialect.mysql } }, fn);

const participant = { map: { maps }, mapName: 'app', model: 'BrandReferenceRequestFanUser' };
const columns = {
  requestId: 'p.request_id',
  'request.id': 'r.id',
  'request.status': 'r.status',
  'request.deletedAt': 'r.deleted_at',
};
const tables = { request: 'brand_reference_request AS r' };
const keys = 'SELECT r.id FROM brand_reference_request AS r';
const absent = `p.request_id IS NULL OR p.request_id NOT IN (${keys} WHERE r.id IS NOT NULL)`;
const write = (condition: Condition, given: { tables?: Record<string, string> } = { tables }) =>
  onMysql(() => toWhereSql(condition, { columns, ...given, ...participant }));

describe('toWhereSql — a to-one relation named in tables reads its row in a subquery', () => {
  it("tests the row's key against the related keys the condition keeps, reading no column of the row inside", () => {
    expect(write({ field: 'request.status', operator: Operator.equals, value: 'open' })).toBe(
      `p.request_id IN (${keys} WHERE (r.status = 'open'))`,
    );
  });

  it('lets a condition that holds with the row absent hold when no row is there, as check() does', () => {
    expect(write({ field: 'request.status', operator: Operator.notEquals, value: 'draft' })).toBe(
      `(${absent} OR p.request_id IN (${keys} WHERE ((r.status <> 'draft' OR r.status IS NULL))))`,
    );
    expect(write({ field: 'request.deletedAt', operator: Operator.notExists })).toBe(
      `(${absent} OR p.request_id IN (${keys} WHERE (r.deleted_at IS NULL)))`,
    );
  });

  it("reads the relation's own existence as whether its row is there", () => {
    expect(write({ field: 'request', operator: Operator.exists })).toBe(
      `p.request_id IN (${keys})`,
    );
    expect(write({ field: 'request', operator: Operator.notExists })).toBe(`(${absent})`);
  });

  it('reads the joined column as before when tables does not name the relation', () => {
    expect(write({ field: 'request.status', operator: Operator.equals, value: 'open' }, {})).toBe(
      "r.status = 'open'",
    );
    expect(write({ field: 'request', operator: Operator.exists }, {})).toBe('r.id IS NOT NULL');
  });
});

describe('toLensWhereSql — a model default reads a to-one relation the lens hides', () => {
  const lens: Lens = { maps, mapName: 'app', model: 'BrandReferenceRequest' };
  const inLiveRequest: Condition = {
    all: [
      { field: 'request', operator: Operator.exists },
      { field: 'request.deletedAt', operator: Operator.notExists },
    ],
  };
  const narrowing: LensNarrowing = {
    parent: lens,
    root: { relations: { brandReferenceRequestFanUsers: {} } },
    mapDefaults: { app: { models: { BrandReferenceRequestFanUser: { where: inLiveRequest } } } },
  };
  const defaultColumns = {
    'BrandReferenceRequestFanUser.requestId': 'p.request_id',
    'BrandReferenceRequestFanUser.request.id': 'r.id',
    'BrandReferenceRequestFanUser.request.deletedAt': 'r.deleted_at',
  };

  it('compiles it to a subquery when tables names the relation', () => {
    const sql = onMysql(() =>
      toLensWhereSql(narrowing, {
        columns: defaultColumns,
        tables: { 'BrandReferenceRequestFanUser.request': 'brand_reference_request AS r' },
      }),
    );
    expect(sql.mapDefaults.app.models.BrandReferenceRequestFanUser).toBe(
      `(p.request_id IN (${keys}) AND (${absent} OR p.request_id IN (${keys} WHERE (r.deleted_at IS NULL))))`,
    );
  });

  it('still refuses the hidden hop when tables does not name it', () => {
    expect(() => onMysql(() => toLensWhereSql(narrowing, { columns: defaultColumns }))).toThrow(
      "crosses 'request', a relation the lens hides",
    );
  });
});

describe('a to-one relation inside the subquery of another reads only through tables', () => {
  const affiliation = { map: { maps: whereSqlMaps }, mapName: 'app', model: 'FanUserAffiliation' };
  const affiliationColumns = {
    fanUserId: 'a.fan_user_id',
    'fanUser.id': 'u.id',
    'fanUser.formId': 'u.form_id',
    'fanUser.form.id': 'f.id',
    'fanUser.form.status': 'f.status',
  };
  const closedForm: Condition = {
    field: 'fanUser.form.status',
    operator: Operator.equals,
    value: 'closed',
  };

  it('refuses a hop the subquery has no table for, instead of reading a column it never joins', () => {
    expect(() =>
      onMysql(() =>
        toWhereSql(closedForm, {
          columns: affiliationColumns,
          tables: { fanUser: 'fan_users AS u' },
          ...affiliation,
        }),
      ),
    ).toThrow("'form' inside the subquery over 'fanUser'");
  });

  it('nests a subquery per hop when tables names each', () => {
    expect(
      onMysql(() =>
        toWhereSql(closedForm, {
          columns: affiliationColumns,
          tables: { fanUser: 'fan_users AS u', 'fanUser.form': 'forms AS f' },
          ...affiliation,
        }),
      ),
    ).toBe(
      "a.fan_user_id IN (SELECT u.id FROM fan_users AS u WHERE (u.form_id IN (SELECT f.id FROM forms AS f WHERE (f.status = 'closed'))))",
    );
  });

  it('toLensWhereSql refuses a hidden hop unless tables names every relation on the path', () => {
    const narrowing: LensNarrowing = {
      parent: { maps: whereSqlMaps, mapName: 'app', model: 'FanUser' },
      root: { relations: { affiliations: {} } },
      mapDefaults: { app: { models: { FanUserAffiliation: { where: closedForm } } } },
    };
    const columns = Object.fromEntries(
      Object.entries(affiliationColumns).map(([path, sql]) => [`FanUserAffiliation.${path}`, sql]),
    );
    const compile = (tables: Record<string, string>) =>
      onMysql(() => toLensWhereSql(narrowing, { columns, tables }));
    expect(() => compile({ 'FanUserAffiliation.fanUser': 'fan_users AS u' })).toThrow(
      "crosses 'fanUser', a relation the lens hides",
    );
    expect(
      compile({
        'FanUserAffiliation.fanUser': 'fan_users AS u',
        'FanUserAffiliation.fanUser.form': 'forms AS f',
      }).mapDefaults.app.models.FanUserAffiliation,
    ).toContain('u.form_id IN (SELECT f.id FROM forms AS f');
  });
});
