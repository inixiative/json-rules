import { describe, expect, test } from 'bun:test';
import type { LensFieldMap } from '../src/fieldMap/types';
import { assertValidFieldMaps, validateFieldMaps } from '../src/fieldMap/validate';

describe('validateFieldMaps', () => {
  test('passes for clean set', () => {
    expect(() =>
      assertValidFieldMaps({
        maps: {
          prisma: { models: { FanUser: { fields: { id: { kind: 'scalar', type: 'String' } } } } },
        },
      }),
    ).not.toThrow();
  });

  test('throws on dot in field name', () => {
    expect(() =>
      assertValidFieldMaps({
        maps: {
          prisma: {
            models: {
              FanUser: { fields: { 'foo.bar': { kind: 'scalar', type: 'String' } } },
            },
          },
        },
      }),
    ).toThrow(/prisma:FanUser\.foo\.bar: contains forbidden character/);
  });

  test('throws on colon in field name', () => {
    expect(() =>
      assertValidFieldMaps({
        maps: {
          prisma: {
            models: {
              FanUser: { fields: { 'foo:bar': { kind: 'scalar', type: 'String' } } },
            },
          },
        },
      }),
    ).toThrow(/prisma:FanUser\.foo:bar: contains forbidden character/);
  });

  test('accumulates errors and lists all in single throw', () => {
    let err: Error | undefined;
    try {
      assertValidFieldMaps({
        maps: {
          prisma: {
            models: {
              FanUser: {
                fields: {
                  'one.bad': { kind: 'scalar', type: 'String' },
                  'two:bad': { kind: 'scalar', type: 'String' },
                },
              },
              Brand: {
                fields: { 'three.bad': { kind: 'scalar', type: 'String' } },
              },
            },
          },
        },
      });
    } catch (e) {
      err = e as Error;
    }
    expect(err).toBeDefined();
    expect(err?.message).toContain('one.bad');
    expect(err?.message).toContain('two:bad');
    expect(err?.message).toContain('three.bad');
  });
});

describe('validateFieldMaps — stitched bridges', () => {
  test('accepts bridge entries with colon in name (stitched output)', () => {
    expect(() =>
      assertValidFieldMaps({
        maps: {
          prisma: {
            models: {
              FanUser: {
                fields: {
                  id: { kind: 'scalar', type: 'String' },
                  'salesforce:Contact': {
                    kind: 'bridge',
                    type: 'salesforce:Contact',
                    isList: false,
                  },
                },
              },
            },
          },
        },
      }),
    ).not.toThrow();
  });

  test('still rejects colons on non-bridge field entries', () => {
    expect(() =>
      assertValidFieldMaps({
        maps: {
          prisma: {
            models: {
              FanUser: {
                fields: {
                  'foo:bar': { kind: 'scalar', type: 'String' },
                },
              },
            },
          },
        },
      }),
    ).toThrow(/contains forbidden character/);
  });
});

describe('assertValidFieldMaps — a single map', () => {
  test('passes for clean map', () => {
    const fm: LensFieldMap = {
      models: {
        FanUser: { fields: { id: { kind: 'scalar', type: 'String' } } },
      },
    };
    expect(() => assertValidFieldMaps({ maps: { fieldMap: fm } })).not.toThrow();
  });

  test('names the map in each issue', () => {
    const fm: LensFieldMap = {
      models: {
        FanUser: { fields: { 'a.b': { kind: 'scalar', type: 'String' } } },
      },
    };
    expect(() => assertValidFieldMaps({ maps: { fieldMap: fm } })).toThrow(/fieldMap:FanUser/);
  });
});

test('jsonTypes names tagged columns and types JSON holds', () => {
  const errors = (types: object) =>
    validateFieldMaps({
      maps: {
        app: {
          models: {
            Setting: {
              fields: {
                key: { kind: 'scalar', type: 'String' },
                value: { kind: 'scalar', type: 'Json', annotations: { json: { typeBy: 'key' } } },
                picks: {
                  kind: 'scalar',
                  type: 'Json',
                  annotations: { jsonArray: { typeBy: 'key' } },
                },
              },
            },
          },
          jsonTypes: types,
        },
      },
    } as never).errors.map(({ path }) => path);
  expect(errors({ Setting: { value: { a: 'String[]' }, picks: { a: 'String' } } })).toEqual([]);
  expect(errors({ Settng: { value: { a: 'String' } } })).toEqual(['app:Settng.value']);
  expect(errors({ Setting: { key: { a: 'String' } } })).toEqual(['app:Setting.key']);
  expect(errors({ Setting: { value: { a: 'Text' } } })).toEqual(['app:Setting.value.a']);
  expect(errors({ Setting: { picks: { a: 'String[]' } } })).toEqual(['app:Setting.picks.a']);
});
