import { describe, expect, test } from 'bun:test';
import { stitchFieldMaps } from '../src/fieldMap/stitch';
import type { Bridge, LensFieldMap } from '../src/fieldMap/types';
import { projectPaths } from '../src/lens/projectPaths';
import type { Lens, LensNarrowing } from '../src/lens/types';
import { at } from './fixtures/helpers';

const prismaMap: LensFieldMap = {
  models: {
    Shopper: {
      fields: {
        id: { kind: 'scalar', type: 'String' },
        email: { kind: 'scalar', type: 'String' },
        name: { kind: 'scalar', type: 'String' },
        deletedAt: { kind: 'scalar', type: 'DateTime' },
        crmId: { kind: 'scalar', type: 'String' },
        bookings: { kind: 'object', type: 'Booking', isList: true },
      },
    },
    Booking: {
      fields: {
        id: { kind: 'scalar', type: 'String' },
        bookingUuid: { kind: 'scalar', type: 'String' },
        status: { kind: 'scalar', type: 'String' },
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
    { fieldMap: 'prisma', model: 'Shopper', on: 'crmId' },
  ],
  cardinality: 'oneToMany',
};

const stitched = stitchFieldMaps({
  maps: { prisma: prismaMap, salesforce: salesforceMap },
  bridges: [bridge],
});

const lens: Lens = {
  ...stitched,
  mapName: 'prisma',
  model: 'Shopper',
};

const withParent = (
  parent: Lens | LensNarrowing,
  rest: Omit<LensNarrowing, 'parent'>,
): LensNarrowing => ({ parent, ...rest });

describe('projectPaths', () => {
  test('empty chain returns single root entry with all fields', () => {
    const out = projectPaths(lens);
    expect(Object.keys(out)).toEqual(['Shopper']);
    const root = at(out, 'Shopper');
    expect(root.fields.email).toBeDefined();
    expect(root.fields.name).toBeDefined();
  });

  test('picks restrict to listed fields at root', () => {
    const n = withParent(lens, { root: { picks: ['email'] } });
    const out = projectPaths(n);
    const root = at(out, 'Shopper');
    expect(root.fields.email).toBeDefined();
    expect(root.fields.name).toBeUndefined();
    expect(root.fields.deletedAt).toBeUndefined();
  });

  test('omits drop listed fields at root', () => {
    const n = withParent(lens, { root: { omits: ['deletedAt', 'name'] } });
    const out = projectPaths(n);
    const root = at(out, 'Shopper');
    expect(root.fields.email).toBeDefined();
    expect(root.fields.name).toBeUndefined();
    expect(root.fields.deletedAt).toBeUndefined();
  });

  test('picks keep relation fields that have nested narrowings; nested visit narrows the target', () => {
    const n = withParent(lens, {
      root: {
        picks: ['email'],
        relations: { bookings: { picks: ['bookingUuid'] } },
      },
    });
    const out = projectPaths(n);
    const root = at(out, 'Shopper');
    expect(root.fields.email).toBeDefined();
    expect(root.fields.bookings).toBeDefined();
    const nested = at(out, 'Shopper.bookings');
    expect(nested.model).toBe('Booking');
    expect(nested.fields.bookingUuid).toBeDefined();
    expect(nested.fields.status).toBeUndefined();
    expect(nested.fields.id).toBeUndefined();
  });

  test('cascades through cross-map bridge', () => {
    const n = withParent(lens, {
      root: {
        relations: {
          'salesforce:Contact': { picks: ['industry'] },
        },
      },
    });
    const out = projectPaths(n);
    const bridged = at(out, 'Shopper.salesforce:Contact');
    expect(bridged.mapName).toBe('salesforce');
    expect(bridged.model).toBe('Contact');
    expect(bridged.fields.industry).toBeDefined();
    expect(bridged.fields.id).toBeUndefined();
  });

  test('multi-level chain applies all narrowings cumulatively', () => {
    const n1 = withParent(lens, { root: { picks: ['email', 'name', 'id'] } });
    const n2 = withParent(n1, { root: { picks: ['email', 'name'] } });
    const n3 = withParent(n2, { root: { omits: ['name'] } });
    const out = projectPaths(n3);
    const root = at(out, 'Shopper');
    expect(root.fields.email).toBeDefined();
    expect(root.fields.name).toBeUndefined();
    expect(root.fields.id).toBeUndefined();
    expect(root.fields.deletedAt).toBeUndefined();
  });

  test('does not mutate input', () => {
    const n = withParent(lens, { root: { picks: ['email'] } });
    projectPaths(n);
    expect(stitched.maps.prisma.models.Shopper.fields.email).toBeDefined();
    expect(stitched.maps.prisma.models.Shopper.fields.name).toBeDefined();
  });
});
