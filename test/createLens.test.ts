import { describe, expect, test } from 'bun:test';
import type { LensFieldMap } from '../src/fieldMap/types';
import { createLens } from '../src/lens/createLens';

const prismaMap: LensFieldMap = {
  models: {
    Shopper: {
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

describe('createLens', () => {
  test('single map, no bridges', () => {
    const lens = createLens({
      maps: { prisma: prismaMap },
      mapName: 'prisma',
      model: 'Shopper',
    });
    expect(lens.mapName).toBe('prisma');
    expect(lens.model).toBe('Shopper');
    expect(lens.maps.prisma.models.Shopper).toBeDefined();
    expect(lens.bridges).toBeUndefined();
  });

  test('multi-map + bridges → auto-stitched', () => {
    const lens = createLens({
      maps: { prisma: prismaMap, salesforce: salesforceMap },
      bridges: [
        {
          endpoints: [
            { fieldMap: 'salesforce', model: 'Contact', on: 'id' },
            { fieldMap: 'prisma', model: 'Shopper', on: 'crmId' },
          ],
          cardinality: 'oneToOne',
        },
      ],
      mapName: 'prisma',
      model: 'Shopper',
    });
    expect(lens.maps.prisma.models.Shopper.fields['salesforce:Contact']).toEqual({
      kind: 'bridge',
      type: 'salesforce:Contact',
      isList: false,
    });
    expect(lens.maps.salesforce.models.Contact.fields['prisma:Shopper']).toEqual({
      kind: 'bridge',
      type: 'prisma:Shopper',
      isList: false,
    });
    expect(lens.bridges).toHaveLength(1);
  });

  test('no bridges → the lens holds the maps it was given, not a copy', () => {
    const maps = { prisma: prismaMap };
    for (const bridges of [undefined, []]) {
      const lens = createLens({ maps, bridges, mapName: 'prisma', model: 'Shopper' });
      expect(lens.maps).toBe(maps);
    }
  });

  test('does not mutate input maps', () => {
    const before = structuredClone(prismaMap);
    createLens({
      maps: { prisma: prismaMap, salesforce: salesforceMap },
      bridges: [
        {
          endpoints: [
            { fieldMap: 'salesforce', model: 'Contact', on: 'id' },
            { fieldMap: 'prisma', model: 'Shopper', on: 'crmId' },
          ],
          cardinality: 'oneToOne',
        },
      ],
      mapName: 'prisma',
      model: 'Shopper',
    });
    expect(prismaMap).toEqual(before);
  });
});
