import { describe, expect, it } from 'bun:test';
import { engineGlobals } from '@inixiative/globals';
import type { Condition, FieldMapSet, Lens, LensNarrowing, RelationTable } from '../index';
import { ArrayOperator, Operator, SqlDialect, toLensWhereSql, toWhereSql } from '../index';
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
          affiliation: { kind: 'scalar', type: 'String' },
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
  engineGlobals.with({ 'jsonRules.sql.dialect': SqlDialect.mysql }, fn);

const participant = { map: { maps }, mapName: 'app', model: 'BrandReferenceRequestFanUser' };
const columns = {
  requestId: 'p.request_id',
  'request.id': 'r.id',
  'request.status': 'r.status',
  'request.deletedAt': 'r.deleted_at',
};
const requestTable: RelationTable = {
  from: 'brand_reference_request AS r',
  columns: { id: 'r.id', status: 'r.status', deletedAt: 'r.deleted_at' },
};
const tables = { request: requestTable };
const keys = 'SELECT r.id FROM brand_reference_request AS r';
const write = (
  condition: Condition,
  given: { tables?: Record<string, RelationTable> } = { tables },
) => onMysql(() => toWhereSql(condition, { columns, ...given, ...participant }));

describe('toWhereSql — a to-one relation named in tables reads its row in a subquery', () => {
  it("tests the row's key against the related keys the condition keeps, reading no column of the row inside", () => {
    expect(write({ field: 'request.status', operator: Operator.equals, value: 'open' })).toBe(
      `p.request_id IN (${keys} WHERE r.status = 'open')`,
    );
  });

  it('writes an absent-holding leaf as its null-safe complement inside outer IS NOT TRUE (Omni-safe, one subquery)', () => {
    expect(write({ field: 'request.status', operator: Operator.notEquals, value: 'draft' })).toBe(
      `(p.request_id IN (${keys} WHERE r.status = 'draft')) IS NOT TRUE`,
    );
    expect(write({ field: 'request.deletedAt', operator: Operator.notExists })).toBe(
      `(p.request_id IN (${keys} WHERE r.deleted_at IS NOT NULL)) IS NOT TRUE`,
    );
  });

  it("reads the relation's own existence as membership / non-membership", () => {
    expect(write({ field: 'request', operator: Operator.exists })).toBe(
      `p.request_id IN (${keys})`,
    );
    expect(write({ field: 'request', operator: Operator.notExists })).toBe(
      `(p.request_id IN (${keys})) IS NOT TRUE`,
    );
  });

  it('groups an all subtree over one subqueried to-one relation into one subquery, including mixed all with root columns, and leaves any ungrouped', () => {
    expect(
      write({
        all: [
          { field: 'request', operator: Operator.exists },
          { field: 'request.deletedAt', operator: Operator.notExists },
          { field: 'request.status', operator: Operator.notIn, value: ['draft', 'archived'] },
        ],
      }),
    ).toBe(
      `p.request_id IN (${keys} WHERE (r.deleted_at IS NULL AND (r.status NOT IN ('draft', 'archived') OR r.status IS NULL)))`,
    );
    // Mixed `all` with a root column still partitions the to-one arms into a single subquery.
    expect(
      onMysql(() =>
        toWhereSql(
          {
            all: [
              { field: 'affiliation', operator: Operator.equals, value: 'advocate' },
              { field: 'request', operator: Operator.exists },
              { field: 'request.deletedAt', operator: Operator.notExists },
            ],
          },
          { columns: { ...columns, affiliation: 'p.affiliation' }, tables, ...participant },
        ),
      ),
    ).toBe(`(p.affiliation = 'advocate' AND p.request_id IN (${keys} WHERE r.deleted_at IS NULL))`);
    // Multi-column `any` stays as separate subqueries OR'd outside (Omni rejects multi-field OR inside a subquery).
    expect(
      write({
        any: [
          { field: 'request.status', operator: Operator.equals, value: 'open' },
          { field: 'request.deletedAt', operator: Operator.notExists },
        ],
      }),
    ).toBe(
      `(p.request_id IN (${keys} WHERE r.status = 'open') OR (p.request_id IN (${keys} WHERE r.deleted_at IS NOT NULL)) IS NOT TRUE)`,
    );
  });

  it('reads the joined column as before when tables does not name the relation', () => {
    expect(write({ field: 'request.status', operator: Operator.equals, value: 'open' }, {})).toBe(
      "r.status = 'open'",
    );
    expect(write({ field: 'request', operator: Operator.exists }, {})).toBe('r.id IS NOT NULL');
  });

  it('supports composite keys with row-value IN and multi-column SELECT', () => {
    const compositeMaps: FieldMapSet['maps'] = {
      app: {
        models: {
          Order: {
            fields: {
              tenantId: { kind: 'scalar', type: 'Int' },
              id: { kind: 'scalar', type: 'Int' },
              status: { kind: 'scalar', type: 'String' },
            },
          },
          Line: {
            fields: {
              tenantId: { kind: 'scalar', type: 'Int' },
              orderId: { kind: 'scalar', type: 'Int' },
              order: {
                kind: 'object',
                type: 'Order',
                relationName: 'OrderLines',
                fromFields: ['tenantId', 'orderId'],
                toFields: ['tenantId', 'id'],
              },
            },
          },
        },
      },
    };
    const compositeTables: Record<string, RelationTable> = {
      order: {
        from: 'orders AS o',
        columns: { tenantId: 'o.tenant_id', id: 'o.id', status: 'o.status' },
      },
    };
    expect(
      onMysql(() =>
        toWhereSql(
          { field: 'order.status', operator: Operator.equals, value: 'open' },
          {
            columns: { tenantId: 'l.tenant_id', orderId: 'l.order_id' },
            tables: compositeTables,
            map: { maps: compositeMaps },
            mapName: 'app',
            model: 'Line',
          },
        ),
      ),
    ).toBe(
      "(l.tenant_id, l.order_id) IN (SELECT o.tenant_id, o.id FROM orders AS o WHERE o.status = 'open')",
    );
  });
});

describe('toLensWhereSql — a model default reads a to-one relation the lens hides, even alongside a joined to-many root', () => {
  const lens: Lens = { maps, mapName: 'app', model: 'BrandReferenceRequest' };
  const inNotDeletedRequest: Condition = {
    all: [
      { field: 'request', operator: Operator.exists },
      { field: 'request.deletedAt', operator: Operator.notExists },
    ],
  };
  const narrowing: LensNarrowing = {
    parent: lens,
    root: { relations: { brandReferenceRequestFanUsers: {} } },
    mapDefaults: {
      app: { models: { BrandReferenceRequestFanUser: { where: inNotDeletedRequest } } },
    },
  };
  const defaultColumns = {
    'BrandReferenceRequestFanUser.requestId': 'p.request_id',
    'BrandReferenceRequestFanUser.request.id': 'r.id',
    'BrandReferenceRequestFanUser.request.deletedAt': 'r.deleted_at',
  };

  it('compiles the hidden model default into one subquery when tables names the relation', () => {
    const sql = onMysql(() =>
      toLensWhereSql(narrowing, {
        columns: defaultColumns,
        tables: { 'BrandReferenceRequestFanUser.request': requestTable },
      }),
    );
    expect(sql.mapDefaults.app.models.BrandReferenceRequestFanUser).toBe(
      `p.request_id IN (${keys} WHERE r.deleted_at IS NULL)`,
    );
  });

  it('still refuses the hidden hop when tables does not name it', () => {
    expect(() => onMysql(() => toLensWhereSql(narrowing, { columns: defaultColumns }))).toThrow(
      "crosses 'request', a relation the lens hides",
    );
  });

  it('mixes a joined to-many root filter with a subqueried hidden to-one model default in one call', () => {
    const mixed: LensNarrowing = {
      parent: narrowing,
      root: {
        where: {
          field: 'brandReferenceRequestFanUsers',
          arrayOperator: ArrayOperator.notEmpty,
        } as Condition,
      },
    };
    const sql = onMysql(() =>
      toLensWhereSql(mixed, {
        columns: {
          ...defaultColumns,
          'brandReferenceRequestFanUsers.requestId': 'p.request_id',
        },
        tables: { 'BrandReferenceRequestFanUser.request': requestTable },
      }),
    );
    expect(sql.root).toBe('p.request_id IS NOT NULL');
    expect(sql.mapDefaults.app.models.BrandReferenceRequestFanUser).toBe(
      `p.request_id IN (${keys} WHERE r.deleted_at IS NULL)`,
    );
  });
});

describe('multi-hop to-one paths: nested subqueries and mixed joined + subqueried hops', () => {
  const affiliation = { map: { maps: whereSqlMaps }, mapName: 'app', model: 'FanUserAffiliation' };
  const fanUserTable: RelationTable = {
    from: 'fan_users AS u',
    columns: { id: 'u.id', formId: 'u.form_id' },
  };
  const formTable: RelationTable = {
    from: 'forms AS f',
    columns: { id: 'f.id', status: 'f.status' },
  };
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
          tables: { fanUser: fanUserTable },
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
          tables: { fanUser: fanUserTable, 'fanUser.form': formTable },
          ...affiliation,
        }),
      ),
    ).toBe(
      "a.fan_user_id IN (SELECT u.id FROM fan_users AS u WHERE u.form_id IN (SELECT f.id FROM forms AS f WHERE f.status = 'closed'))",
    );
  });

  it('supports a joined first hop followed by a subqueried second hop, vetting the joined hop', () => {
    // Bare toWhereSql: fanUser is joined (`columns['fanUser.formId']`), form is subqueried.
    expect(
      onMysql(() =>
        toWhereSql(closedForm, {
          columns: { 'fanUser.formId': 'u.form_id' },
          tables: { 'fanUser.form': formTable },
          ...affiliation,
        }),
      ),
    ).toBe("u.form_id IN (SELECT f.id FROM forms AS f WHERE f.status = 'closed')");
    // Under a lens where fanUser is hidden, naming only fanUser.form still refuses the hidden joined hop.
    const narrowing: LensNarrowing = {
      parent: { maps: whereSqlMaps, mapName: 'app', model: 'FanUser' },
      root: { relations: { affiliations: {} } },
      mapDefaults: { app: { models: { FanUserAffiliation: { where: closedForm } } } },
    };
    const columns = Object.fromEntries(
      Object.entries(affiliationColumns).map(([path, sql]) => [`FanUserAffiliation.${path}`, sql]),
    );
    expect(() =>
      onMysql(() =>
        toLensWhereSql(narrowing, {
          columns,
          tables: { 'FanUserAffiliation.fanUser.form': formTable },
        }),
      ),
    ).toThrow("crosses 'fanUser', a relation the lens hides");
    // Naming fanUser only refuses the untabled inner hop `form`.
    expect(() =>
      onMysql(() =>
        toLensWhereSql(narrowing, {
          columns,
          tables: { 'FanUserAffiliation.fanUser': fanUserTable },
        }),
      ),
    ).toThrow("'form' inside the subquery over 'fanUser'");
    // Naming both hops compiles nested subqueries.
    expect(
      onMysql(() =>
        toLensWhereSql(narrowing, {
          columns,
          tables: {
            'FanUserAffiliation.fanUser': fanUserTable,
            'FanUserAffiliation.fanUser.form': formTable,
          },
        }),
      ).mapDefaults.app.models.FanUserAffiliation,
    ).toBe(
      "a.fan_user_id IN (SELECT u.id FROM fan_users AS u WHERE u.form_id IN (SELECT f.id FROM forms AS f WHERE f.status = 'closed'))",
    );
  });
});

describe('toWhereSql — review edge cases (single-arm wrappers, bracket paths, malformed nested all)', () => {
  const formTable: RelationTable = {
    from: 'forms AS f',
    columns: { id: 'f.id', status: 'f.status' },
  };
  const affiliationTable: RelationTable = {
    from: 'fan_user_affiliations AS a',
    columns: { id: 'a.id', fanUserId: 'a.fan_user_id', affiliation: 'a.affiliation' },
  };
  const fanUserOptions = {
    columns: { id: 'u.id', formId: 'u.form_id' },
    tables: { form: formTable, affiliations: affiliationTable },
    map: { maps: whereSqlMaps },
    mapName: 'app',
    model: 'FanUser',
  };

  it('unwraps single-arm all/any inside ArrayOperator.all so a bare scalar leaf never sits under IS NOT TRUE', () => {
    const eqAdvocate: Condition = {
      field: 'affiliation',
      operator: Operator.equals,
      value: 'advocate',
    };
    const expected =
      "(u.id IN (SELECT a.fan_user_id FROM fan_user_affiliations AS a WHERE (a.affiliation <> 'advocate' OR a.affiliation IS NULL))) IS NOT TRUE";
    expect(
      onMysql(() =>
        toWhereSql(
          {
            field: 'affiliations',
            arrayOperator: ArrayOperator.all,
            condition: { all: [eqAdvocate] },
          },
          fanUserOptions,
        ),
      ),
    ).toBe(expected);
    expect(
      onMysql(() =>
        toWhereSql(
          {
            field: 'affiliations',
            arrayOperator: ArrayOperator.all,
            condition: { any: [{ all: [eqAdvocate] }] },
          },
          fanUserOptions,
        ),
      ),
    ).toBe(expected);
  });

  it('resolves bracket-quoted field paths on subqueried to-one relations cleanly', () => {
    expect(
      onMysql(() =>
        toWhereSql(
          { field: '["form"].status', operator: Operator.equals, value: 'open' },
          fanUserOptions,
        ),
      ),
    ).toBe("u.form_id IN (SELECT f.id FROM forms AS f WHERE f.status = 'open')");
    expect(
      onMysql(() =>
        toWhereSql(
          { field: 'form["status"]', operator: Operator.equals, value: 'open' },
          fanUserOptions,
        ),
      ),
    ).toBe("u.form_id IN (SELECT f.id FROM forms AS f WHERE f.status = 'open')");
    expect(
      onMysql(() => toWhereSql({ field: '["form"]', operator: Operator.exists }, fanUserOptions)),
    ).toBe('u.form_id IN (SELECT f.id FROM forms AS f)');
  });

  it('folds contradictory grouped all arms (exists + notExists) cleanly to FALSE', () => {
    expect(
      onMysql(() =>
        toWhereSql(
          {
            all: [
              { field: 'form', operator: Operator.exists },
              { field: 'form', operator: Operator.notExists },
            ],
          },
          fanUserOptions,
        ),
      ),
    ).toBe('FALSE');
  });

  it('does not crash in conjuncts on malformed nested { all: null }', () => {
    expect(() =>
      onMysql(() =>
        toWhereSql(
          {
            all: [
              { field: 'form.status', operator: Operator.equals, value: 'open' },
              { all: null as never },
            ],
          },
          fanUserOptions,
        ),
      ),
    ).toThrow();
  });
});
