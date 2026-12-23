import { describe, expect, it } from 'bun:test';
import {
  type Bridge,
  check,
  createLens,
  describeRule,
  type LensFieldMap,
  type LensNarrowing,
  projectLens,
  toLensWhereSql,
  toSourceQueries,
  validateNarrowing,
} from '../index';

const int = { kind: 'scalar', type: 'Int' } as const;
const string = { kind: 'scalar', type: 'String' } as const;

describe("two relations whose paths differ only in where a name's dot falls", () => {
  const app: LensFieldMap = { models: { Org: { fields: { id: int, name: string } } } };
  const crm: LensFieldMap = {
    models: {
      Event: {
        fields: {
          id: int,
          tenant: string,
          payload: { kind: 'object', type: 'Event.payload', relationName: 'payload' },
        },
      },
      'Event.payload': {
        fields: {
          id: int,
          kind: string,
          eventId: int,
          event: {
            kind: 'object',
            type: 'Event',
            relationName: 'payload',
            fromFields: ['eventId'],
            toFields: ['id'],
          },
        },
      },
    },
  };
  const bridgeTo = (model: string): Bridge => ({
    endpoints: [
      { fieldMap: 'app', model: 'Org', on: 'id' },
      { fieldMap: 'crm', model, on: 'id' },
    ],
    cardinality: 'oneToOne',
  });
  const orgs = createLens({
    maps: { app, crm },
    mapName: 'app',
    model: 'Org',
    bridges: [bridgeTo('Event'), bridgeTo('Event.payload')],
  });

  const throughEvent = {
    where: { field: 'tenant', operator: 'equals', value: 't1' },
    relations: {
      payload: {
        where: { field: 'kind', operator: 'notEquals', value: 'draft' },
        sources: { kind: true },
      },
    },
  } as const;
  const direct = {
    where: { field: 'kind', operator: 'notEquals', value: 'secret' },
    sources: { kind: true },
  } as const;
  const both: LensNarrowing = {
    parent: orgs,
    root: { relations: { 'crm:Event': throughEvent, 'crm:Event.payload': direct } },
  };

  const org = { 'app:Org': { id: 1 } };
  const rows = [
    { id: 1, kind: 'mine', event: { id: 1, tenant: 't1', ...org }, ...org },
    { id: 2, kind: 'other tenant', event: { id: 2, tenant: 't2', ...org }, ...org },
    { id: 3, kind: 'secret', event: { id: 1, tenant: 't1', ...org }, ...org },
    { id: 4, kind: 'draft', event: { id: 1, tenant: 't1', ...org }, ...org },
  ];

  it('keep their own clamps in the source queries', () => {
    expect(validateNarrowing(both)).toEqual({ ok: true, errors: [] });
    const offered = toSourceQueries(both).map(({ path, composedWhere }) => [
      path,
      rows.filter((row) => check(composedWhere, row) === true).map(({ kind }) => kind),
    ]);
    expect(offered).toEqual([
      ['Org.crm:Event.payload', ['mine', 'secret']],
      ['Org.["crm:Event.payload"]', ['mine', 'other tenant', 'draft']],
    ]);
  });

  it('are two entries of the projection', () => {
    const projection = projectLens(both);
    expect(projection['Org.crm:Event.payload'].whereClauses).toEqual([
      throughEvent.relations.payload.where,
    ]);
    expect(projection['Org.["crm:Event.payload"]'].whereClauses).toEqual([direct.where]);
  });

  it('are two visits of a rule that reads both', () => {
    const exists = (field: string) => ({ field, operator: 'exists' }) as const;
    const rule = {
      all: [exists('crm:Event.payload.kind'), exists('["crm:Event.payload"].kind')],
    };
    const paths = describeRule(rule, both).modelVisits.map(({ path }) => path);
    expect(paths).toContain('crm:Event.payload');
    expect(paths).toContain('["crm:Event.payload"]');
  });

  it('are two predicates in SQL, each reading its own columns', () => {
    const { relations } = toLensWhereSql(both, {
      columns: {
        'crm:Event.tenant': 'e.tenant',
        'crm:Event.payload.kind': 'nested.kind',
        '["crm:Event.payload"].kind': 'direct.kind',
      },
    });
    expect(relations).toEqual({
      'crm:Event': "e.tenant = 't1'",
      'crm:Event.payload': expect.stringContaining('nested.kind'),
      '["crm:Event.payload"]': expect.stringContaining('direct.kind'),
    });
  });
});
