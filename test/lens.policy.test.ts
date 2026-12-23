import { describe, expect, it } from 'bun:test';
import {
  bindLens,
  type Condition,
  createLens,
  type LensFieldMap,
  type LensNarrowing,
  type ModelNarrowing,
  narrowRule,
  toLensWhereSql,
} from '../index';

const app: LensFieldMap = {
  models: {
    User: {
      fields: {
        id: { kind: 'scalar', type: 'Int' },
        name: { kind: 'scalar', type: 'String' },
        orgId: { kind: 'scalar', type: 'Int' },
        org: {
          kind: 'object',
          type: 'Org',
          relationName: 'members',
          fromFields: ['orgId'],
          toFields: ['id'],
        },
        posts: { kind: 'object', type: 'Post', isList: true, relationName: 'author' },
      },
    },
    Org: {
      fields: {
        id: { kind: 'scalar', type: 'Int' },
        name: { kind: 'scalar', type: 'String' },
        taxId: { kind: 'scalar', type: 'BigInt' },
        users: { kind: 'object', type: 'User', isList: true, relationName: 'members' },
      },
    },
    Post: {
      fields: {
        id: { kind: 'scalar', type: 'Int' },
        title: { kind: 'scalar', type: 'String' },
        authorId: { kind: 'scalar', type: 'Int' },
        author: {
          kind: 'object',
          type: 'User',
          relationName: 'author',
          fromFields: ['authorId'],
          toFields: ['id'],
        },
      },
    },
  },
};
const users = createLens({ maps: { app }, mapName: 'app', model: 'User' });

describe('a narrowing object used in two places', () => {
  it('is read by its place: a relation of one model default, and another model default', () => {
    const columns = { 'org.name': 'o.name', 'Org.name': 'Org.name' };
    const acme: ModelNarrowing = { where: { field: 'name', operator: 'equals', value: 'Acme' } };
    const sqlOf = (onRelation: ModelNarrowing, onModel: ModelNarrowing) => {
      const narrowing: LensNarrowing = {
        parent: users,
        mapDefaults: {
          app: { models: { User: { relations: { org: onRelation } }, Org: onModel } },
        },
      };
      return toLensWhereSql(narrowing, { columns });
    };
    expect(sqlOf(acme, acme)).toEqual(sqlOf(acme, structuredClone(acme)));
    expect(sqlOf(acme, acme)).toEqual({
      root: null,
      relations: { org: "o.name = 'Acme'" },
      mapDefaults: { app: { models: { Org: "Org.name = 'Acme'" } } },
    });
  });
});

describe("a BigInt in a model default's where", () => {
  it('reads as it does in any other where', () => {
    const narrowing: LensNarrowing = {
      parent: users,
      root: { relations: { org: {} } },
      mapDefaults: {
        app: { models: { Org: { where: { field: 'taxId', operator: 'equals', bind: 'taxId' } } } },
      },
    };
    const hasOrg: Condition = { field: 'org', operator: 'exists' };
    // What Prisma returns for a BigInt column.
    const taxId = 1n as unknown as number;
    expect(narrowRule(hasOrg, bindLens(narrowing, { taxId }))).toEqual({
      all: [{ field: 'org.taxId', operator: 'equals', value: taxId }, hasOrg],
    });
  });
});
