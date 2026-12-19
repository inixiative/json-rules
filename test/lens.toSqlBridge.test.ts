import { describe, expect, test } from 'bun:test';
import { stitchFieldMaps } from '../src/fieldMap/stitch';
import type { Bridge, LensFieldMap } from '../src/fieldMap/types';
import { Operator } from '../src/operator';
import { toSql } from '../src/toSql';

const prismaMap: LensFieldMap = {
  models: {
    FanUser: {
      fields: {
        id: { kind: 'scalar', type: 'String' },
        email: { kind: 'scalar', type: 'String' },
        crmId: { kind: 'scalar', type: 'String' },
      },
    },
  },
};

const salesforceMap: LensFieldMap = {
  models: {
    Contact: {
      fields: {
        id: { kind: 'scalar', type: 'String' },
        industry: { kind: 'scalar', type: 'String' },
      },
    },
  },
};

const bridge: Bridge = {
  endpoints: [
    { fieldMap: 'salesforce', model: 'Contact', on: 'id' },
    { fieldMap: 'prisma', model: 'FanUser', on: 'crmId' },
  ],
  cardinality: 'oneToMany',
};

const stitched = stitchFieldMaps({
  maps: { prisma: prismaMap, salesforce: salesforceMap },
  bridges: [bridge],
});

describe('toSql bridge handling', () => {
  test('standalone bridge predicate compiles to TRUE', () => {
    const result = toSql(
      { field: 'salesforce:Contact.industry', operator: Operator.equals, value: 'tech' },
      { map: stitched.maps.prisma, model: 'FanUser' },
    );
    expect(result.sql).toContain('TRUE');
  });

  test('AND with bridge: bridge TRUE folds away, keeping local predicate', () => {
    const result = toSql(
      {
        all: [
          { field: 'email', operator: Operator.equals, value: 'x' },
          { field: 'salesforce:Contact.industry', operator: Operator.equals, value: 'tech' },
        ],
      },
      { map: stitched.maps.prisma, model: 'FanUser' },
    );
    expect(result.sql).toBe('"t0"."email" = $1');
    expect(result.params).toEqual(['x']);
  });
});
