import { describe, expect, test } from 'bun:test';
import {
  bindLens,
  check,
  clampLens,
  coerceRule,
  composeLens,
  conditionForRootRowsWithRelatedRows,
  createLens,
  describeRule,
  describeRuleSources,
  describeValue,
  inferValueType,
  type LensFieldMap,
  type LensNarrowing,
  LensRefusal,
  lensVisit,
  listLensBindings,
  materializeSourceQuery,
  materializeSources,
  narrowRule,
  projectLens,
  projectRows,
  readLensValue,
  storeLens,
  subLens,
  toLensSelect,
  toLensWhereSql,
  toPrisma,
  toSourceQueries,
  toSql,
  validateNarrowing,
  validateRuleInLens,
  walkLensPath,
} from '../index';

const appMap: LensFieldMap = {
  models: {
    User: {
      fields: {
        id: { kind: 'scalar', type: 'String' },
        email: { kind: 'scalar', type: 'String' },
        tags: { kind: 'scalar', type: 'String', isList: true },
        meta: { kind: 'scalar', type: 'Json' },
        orders: { kind: 'object', type: 'Order', isList: true },
        profile: { kind: 'object', type: 'Profile', isList: false },
        secretOrders: { kind: 'object', type: 'Order', isList: true },
      },
    },
    Profile: {
      fields: {
        id: { kind: 'scalar', type: 'String' },
        bio: { kind: 'scalar', type: 'String' },
      },
    },
    Order: {
      fields: {
        id: { kind: 'scalar', type: 'String' },
        status: { kind: 'enum', type: 'OrderStatus', values: ['draft', 'paid', 'refunded'] },
        total: { kind: 'scalar', type: 'Int' },
        subtotal: { kind: 'scalar', type: 'Int' },
        internalNote: { kind: 'scalar', type: 'String' },
        items: { kind: 'object', type: 'OrderItem', isList: true },
        hiddenItems: { kind: 'object', type: 'OrderItem', isList: true },
      },
    },
    OrderItem: {
      fields: {
        id: { kind: 'scalar', type: 'String' },
        sku: { kind: 'scalar', type: 'String' },
        cost: { kind: 'scalar', type: 'Int' },
        qty: { kind: 'scalar', type: 'Int' },
      },
    },
  },
  enums: {
    OrderStatus: ['draft', 'paid', 'refunded'],
  },
};

const crmMap: LensFieldMap = {
  models: {
    Account: {
      fields: {
        id: { kind: 'scalar', type: 'String' },
        tier: { kind: 'scalar', type: 'String' },
      },
    },
  },
};

const baseLens = createLens({
  maps: { app: appMap, crm: crmMap },
  bridges: [
    {
      endpoints: [
        { fieldMap: 'app', model: 'User', on: 'id' },
        { fieldMap: 'crm', model: 'Account', on: 'id' },
      ],
      cardinality: 'oneToOne',
    },
  ],
  mapName: 'app',
  model: 'User',
});

const narrowedUser: LensNarrowing = {
  parent: baseLens,
  root: {
    picks: ['id', 'email', 'tags', 'meta'],
    where: { field: 'email', operator: 'exists' },
    relations: {
      profile: { picks: ['id', 'bio'] },
      orders: {
        picks: ['id', 'status', 'total', 'subtotal', 'internalNote'],
        where: { field: 'status', operator: 'notEquals', value: 'draft' },
        sources: { status: true },
        relations: {
          items: {
            picks: ['id', 'sku', 'cost', 'qty'],
            where: { field: 'qty', operator: 'greaterThan', value: 0 },
          },
        },
      },
      'crm:Account': { picks: ['id', 'tier'] },
    },
  },
};

describe('subLens', () => {
  test('identity on empty path and null where lensVisit is null', () => {
    expect(subLens(baseLens, '')).toBe(baseLens);
    expect(subLens(narrowedUser, '')).toBe(narrowedUser);

    expect(subLens(baseLens, 'orders')).toBeNull();
    expect(subLens(narrowedUser, 'secretOrders')).toBeNull();
    expect(subLens(narrowedUser, 'missing')).toBeNull();
    expect(subLens(narrowedUser, 'email')).toBeNull();
    expect(subLens(narrowedUser, 'tags')).toBeNull();
    expect(subLens(narrowedUser, 'meta')).toBeNull();
    expect(subLens(narrowedUser, 'meta.key')).toBeNull();
    expect(subLens(narrowedUser, 'orders.hiddenItems')).toBeNull();
    expect(subLens(narrowedUser, '.')).toBeNull();
    expect(subLens(narrowedUser, 'orders.')).toBeNull();
    expect(subLens(narrowedUser, '.orders')).toBeNull();
    expect(subLens(narrowedUser, 'orders..items')).toBeNull();

    const omittedOrders: LensNarrowing = {
      parent: narrowedUser,
      root: { omits: ['orders'] },
    };
    expect(subLens(omittedOrders, 'orders')).toBeNull();
  });

  test('re-anchors on to-many, to-one, multi-hop, and bridge paths', () => {
    const atOrders = subLens(narrowedUser, 'orders');
    const atProfile = subLens(narrowedUser, 'profile');
    const atItems = subLens(narrowedUser, 'orders.items');
    const atAccount = subLens(narrowedUser, 'crm:Account');

    expect(atOrders).toEqual({ parent: narrowedUser, at: 'orders' });
    expect(atProfile).toEqual({ parent: narrowedUser, at: 'profile' });
    expect(atItems).toEqual({ parent: narrowedUser, at: 'orders.items' });
    expect(atAccount).toEqual({ parent: narrowedUser, at: 'crm:Account' });

    expect(lensVisit(atOrders as LensNarrowing, '')).toEqual(lensVisit(narrowedUser, 'orders'));
    expect(lensVisit(atOrders as LensNarrowing, 'items')).toEqual(
      lensVisit(narrowedUser, 'orders.items'),
    );
    expect(lensVisit(atItems as LensNarrowing, '')).toEqual(
      lensVisit(narrowedUser, 'orders.items'),
    );
    expect(lensVisit(atAccount as LensNarrowing, '')).toEqual(
      lensVisit(narrowedUser, 'crm:Account'),
    );
  });

  test('preserves model-default tree without widening (A -> {b, d[]}, D -> {b, a}, B -> c)', () => {
    const treeMap: LensFieldMap = {
      models: {
        A: {
          fields: {
            id: { kind: 'scalar', type: 'String' },
            b: { kind: 'object', type: 'B', isList: false },
            d: { kind: 'object', type: 'D', isList: true },
          },
        },
        B: {
          fields: {
            id: { kind: 'scalar', type: 'String' },
            c: { kind: 'object', type: 'C', isList: false },
          },
        },
        C: {
          fields: {
            id: { kind: 'scalar', type: 'String' },
            x: { kind: 'scalar', type: 'String' },
          },
        },
        D: {
          fields: {
            id: { kind: 'scalar', type: 'String' },
            b: { kind: 'object', type: 'B', isList: false },
            a: { kind: 'object', type: 'A', isList: false },
          },
        },
      },
    };
    const rootLens = createLens({ maps: { m: treeMap }, mapName: 'm', model: 'A' });
    const withDefaults: LensNarrowing = {
      parent: rootLens,
      mapDefaults: {
        m: {
          models: {
            A: { relations: { b: {}, d: {} } },
            B: { relations: { c: {} } },
            D: { relations: { b: {}, a: {} } },
          },
        },
      },
    };

    expect(Object.keys(lensVisit(withDefaults, 'd')?.fields ?? {})).toEqual(['id']);
    expect(
      validateRuleInLens(
        {
          field: 'd',
          arrayOperator: 'any',
          condition: { field: 'b.c.x', operator: 'exists' },
        },
        withDefaults,
      ).ok,
    ).toBe(false);

    const atD = subLens(withDefaults, 'd') as LensNarrowing;
    expect(atD).not.toBeNull();
    expect(Object.keys(lensVisit(atD, '')?.fields ?? {})).toEqual(['id']);
    expect(validateRuleInLens({ field: 'id', operator: 'exists' }, atD).ok).toBe(true);
    expect(validateRuleInLens({ field: 'b.c.x', operator: 'exists' }, atD).ok).toBe(false);
    expect(validateRuleInLens({ field: 'a.id', operator: 'exists' }, atD).ok).toBe(false);

    const atB = subLens(withDefaults, 'b') as LensNarrowing;
    expect(atB).not.toBeNull();
    expect(validateRuleInLens({ field: 'c.x', operator: 'exists' }, atB).ok).toBe(true);
  });

  test('gates, coerces, narrows, describes, projects, and reads values on a subLens', () => {
    const atOrders = subLens(narrowedUser, 'orders') as LensNarrowing;

    const rule = { field: 'total', operator: 'greaterThan' as const, value: 10 };
    expect(validateRuleInLens(rule, atOrders).ok).toBe(true);
    expect(validateRuleInLens({ field: 'email', operator: 'exists' }, atOrders).ok).toBe(false);
    expect(validateRuleInLens({ field: '$$.email', operator: 'exists' }, atOrders).ok).toBe(false);

    expect(coerceRule({ field: 'total', operator: 'greaterThan', value: '10' }, atOrders)).toEqual({
      field: 'total',
      operator: 'greaterThan',
      value: '10',
      coerceType: 'Int',
    });

    const narrowed = narrowRule(rule, atOrders);
    expect(narrowed).toEqual({
      all: [
        { field: 'status', operator: 'notEquals', value: 'draft' },
        { field: 'total', operator: 'greaterThan', value: 10 },
      ],
    });
    expect(check(narrowed, { status: 'draft', total: 50 })).not.toBe(true);
    expect(check(narrowed, { status: 'paid', total: 50 })).toBe(true);

    const nestedRule = {
      all: [
        { field: 'status', operator: 'equals' as const, value: 'paid' },
        {
          field: 'items',
          arrayOperator: 'any' as const,
          condition: { field: 'sku', operator: 'equals' as const, value: 'A1' },
        },
      ],
    };
    const description = describeRule(nestedRule, atOrders);
    expect(description.errors).toEqual([]);
    expect(description.sources).toEqual(['app']);
    expect(description.modelVisits).toEqual([
      { mapName: 'app', model: 'Order', path: '' },
      { mapName: 'app', model: 'OrderItem', path: 'items' },
    ]);
    expect(describeRuleSources(nestedRule, atOrders)).toEqual([
      {
        path: 'Order',
        mapName: 'app',
        model: 'Order',
        field: 'status',
        values: ['paid'],
        dynamic: false,
      },
    ]);

    const byPath = projectLens(atOrders, { by: 'path' });
    expect(Object.keys(byPath).sort()).toEqual(['Order', 'Order.items']);

    const byModel = projectLens(atOrders, { by: 'model' });
    expect(byModel.model).toBe('Order');
    expect(byModel.mapName).toBe('app');
    expect(Object.keys(byModel.maps.app.models).sort()).toEqual(['Order', 'OrderItem']);

    const walked = walkLensPath(atOrders, 'items.sku');
    expect(walked.outcome).toBe('resolved');
    if (walked.outcome === 'resolved') {
      expect(walked.hops.map((hop) => hop.relPath)).toEqual([[], ['items']]);
      expect(walked.terminal.relPath).toEqual(['items']);
    }
    const walkedRoot = walkLensPath(atOrders, 'total');
    expect(walkedRoot.outcome).toBe('resolved');
    if (walkedRoot.outcome === 'resolved') expect(walkedRoot.terminal.relPath).toEqual([]);
    expect(inferValueType({ path: 'total' }, atOrders)).toEqual({
      kind: 'Int',
      isList: false,
      nullable: true,
    });
    expect(describeValue({ path: 'total' }, atOrders).errors).toEqual([]);

    expect(readLensValue(atOrders, { status: 'paid', total: 42 }, 'total')).toEqual({
      ok: true,
      value: 42,
    });
    expect(readLensValue(atOrders, { status: 'draft', total: 42 }, 'total')).toEqual({
      ok: true,
      value: null,
    });
  });

  test('allows narrowing below a subLens and chaining deeper subLenses', () => {
    const atOrders = subLens(narrowedUser, 'orders') as LensNarrowing;
    const narrowedOrders: LensNarrowing = {
      parent: atOrders,
      root: {
        omits: ['internalNote'],
        where: { field: 'total', operator: 'greaterThan', path: 'subtotal' },
        relations: {
          items: {
            omits: ['cost'],
            where: { field: 'sku', operator: 'exists' },
          },
        },
      },
    };
    expect(validateNarrowing(narrowedOrders)).toEqual({ ok: true, errors: [] });

    expect(
      validateRuleInLens({ field: 'internalNote', operator: 'exists' }, narrowedOrders).ok,
    ).toBe(false);
    expect(validateRuleInLens({ field: 'total', operator: 'exists' }, narrowedOrders).ok).toBe(
      true,
    );
    expect(
      validateRuleInLens(
        {
          field: 'items',
          arrayOperator: 'any',
          condition: { field: 'cost', operator: 'exists' },
        },
        narrowedOrders,
      ).ok,
    ).toBe(false);

    const narrowed = narrowRule(
      {
        field: 'items',
        arrayOperator: 'any',
        condition: { field: 'sku', operator: 'equals', value: 'A1' },
      },
      narrowedOrders,
    );
    expect(
      check(narrowed, {
        status: 'paid',
        total: 20,
        subtotal: 10,
        items: [{ sku: 'A1', qty: 1 }],
      }),
    ).toBe(true);
    expect(
      check(narrowed, {
        status: 'paid',
        total: 5,
        subtotal: 10,
        items: [{ sku: 'A1', qty: 1 }],
      }),
    ).not.toBe(true);
    expect(
      check(narrowed, {
        status: 'draft',
        total: 20,
        subtotal: 10,
        items: [{ sku: 'A1', qty: 1 }],
      }),
    ).not.toBe(true);

    const atItems = subLens(narrowedOrders, 'items') as LensNarrowing;
    expect(atItems).toEqual({ parent: narrowedOrders, at: 'items' });
    expect(validateRuleInLens({ field: 'cost', operator: 'exists' }, atItems).ok).toBe(false);
    expect(validateRuleInLens({ field: 'sku', operator: 'exists' }, atItems).ok).toBe(true);

    const narrowedItems: LensNarrowing = {
      parent: atItems,
      root: { omits: ['sku'] },
    };
    expect(validateNarrowing(narrowedItems)).toEqual({ ok: true, errors: [] });
    expect(validateRuleInLens({ field: 'sku', operator: 'exists' }, narrowedItems).ok).toBe(false);
    expect(validateRuleInLens({ field: 'qty', operator: 'exists' }, narrowedItems).ok).toBe(true);
  });

  test('supports mapDefaults and from: mapDefaults sources below a subLens', () => {
    const atOrders = subLens(narrowedUser, 'orders') as LensNarrowing;
    const withDefaults: LensNarrowing = {
      parent: atOrders,
      mapDefaults: {
        app: {
          models: {
            OrderItem: {
              omits: ['cost'],
              sources: { sku: true },
            },
          },
        },
      },
      root: {
        relations: {
          items: {
            sources: { sku: { from: 'mapDefaults' } },
          },
        },
      },
    };
    expect(validateNarrowing(withDefaults)).toEqual({ ok: true, errors: [] });
    expect(lensVisit(withDefaults, 'items')?.fields.cost).toBeUndefined();
    expect(lensVisit(withDefaults, 'items')?.sourceFrom.sku).toBe('mapDefaults');
  });

  test('refuses widening or invalid narrowings below a subLens', () => {
    const atOrders = subLens(narrowedUser, 'orders') as LensNarrowing;

    const widensRelation: LensNarrowing = {
      parent: atOrders,
      root: { relations: { hiddenItems: {} } },
    };
    expect(validateNarrowing(widensRelation).ok).toBe(false);

    const barePathInChildWhere: LensNarrowing = {
      parent: atOrders,
      root: {
        relations: {
          items: { where: { field: 'qty', operator: 'equals', path: 'total' } },
        },
      },
    };
    expect(validateNarrowing(barePathInChildWhere).ok).toBe(false);

    const invalidCombinedLayer: LensNarrowing = {
      parent: narrowedUser,
      at: 'orders',
      root: { omits: ['internalNote'] },
    };
    expect(validateNarrowing(invalidCombinedLayer).ok).toBe(false);

    const invalidHiddenAt: LensNarrowing = {
      parent: narrowedUser,
      at: 'secretOrders',
    };
    expect(validateNarrowing(invalidHiddenAt).ok).toBe(false);

    const invalidTypeAt: LensNarrowing = {
      parent: narrowedUser,
      at: 5 as unknown as string,
    };
    expect(validateNarrowing(invalidTypeAt).ok).toBe(false);
    expect(() => validateRuleInLens({ field: 'id', operator: 'exists' }, invalidTypeAt)).toThrow(
      LensRefusal,
    );

    const childOfInvalidSubLens: LensNarrowing = {
      parent: { parent: narrowedUser, at: 'secretOrders' },
      root: { omits: ['internalNote'] },
    };
    expect(validateNarrowing(childOfInvalidSubLens).ok).toBe(false);
    expect(validateNarrowing(childOfInvalidSubLens).errors[0]?.path).toBe('parent');
  });

  test('preserves strictSources dotted-label restrictions from ancestors above a subLens', () => {
    const withDottedLabel: LensNarrowing = {
      parent: baseLens,
      root: {
        picks: ['id'],
        sources: { id: { label: 'profile.bio' } },
        relations: {
          profile: { picks: ['id', 'bio'] },
        },
      },
    };
    expect(
      validateRuleInLens({ field: 'profile.bio', operator: 'equals', value: 'x' }, withDottedLabel)
        .errors[0]?.code,
    ).toBe('source_label_not_comparable');

    const atProfile = subLens(withDottedLabel, 'profile') as LensNarrowing;
    expect(
      validateRuleInLens({ field: 'bio', operator: 'equals', value: 'x' }, atProfile).errors[0]
        ?.code,
    ).toBe('source_label_not_comparable');

    const narrowedProfile: LensNarrowing = {
      parent: atProfile,
      root: { picks: ['bio'] },
    };
    expect(validateNarrowing(narrowedProfile)).toEqual({ ok: true, errors: [] });
    expect(
      validateRuleInLens({ field: 'bio', operator: 'equals', value: 'x' }, narrowedProfile)
        .errors[0]?.code,
    ).toBe('source_label_not_comparable');
  });

  test('attaches parent-fetched sourceValues on subLens lensVisit and projectLens', () => {
    const parentWithSource: LensNarrowing = {
      parent: baseLens,
      root: {
        picks: ['id'],
        relations: {
          orders: {
            picks: ['id', 'status'],
            where: { field: 'status', operator: 'notEquals', value: 'draft' },
            sources: { status: true },
          },
        },
      },
    };
    const atOrders = subLens(parentWithSource, 'orders') as LensNarrowing;
    const parentSourceValues = materializeSources(parentWithSource, [
      {
        id: 'u1',
        orders: [
          { id: 'o1', status: 'paid' },
          { id: 'o2', status: 'draft' },
        ],
      },
    ]);
    expect(parentSourceValues[0]?.path).toBe('User.orders');
    expect(
      lensVisit(atOrders, '', { sourceValues: parentSourceValues })?.fields.status.options,
    ).toEqual([{ value: 'paid' }]);
    expect(
      projectLens(atOrders, { by: 'path', sourceValues: parentSourceValues }).Order?.fields.status
        .options,
    ).toEqual([{ value: 'paid' }]);
    expect(
      projectLens(atOrders, { by: 'model', sourceValues: parentSourceValues }).maps.app.models.Order
        .fields.status.options,
    ).toEqual([{ value: 'paid' }]);

    const selfMap: LensFieldMap = {
      models: {
        User: {
          fields: {
            id: { kind: 'scalar', type: 'String' },
            role: { kind: 'scalar', type: 'String' },
            manager: { kind: 'object', type: 'User', isList: false },
          },
        },
      },
    };
    const selfBase = createLens({ maps: { app: selfMap }, mapName: 'app', model: 'User' });
    const selfParent: LensNarrowing = {
      parent: selfBase,
      root: {
        picks: ['id', 'role'],
        sources: { role: true },
        relations: {
          manager: {
            picks: ['id', 'role'],
            sources: { role: true },
            relations: {
              manager: {
                picks: ['id', 'role'],
                sources: { role: true },
              },
            },
          },
        },
      },
    };
    const selfValues = materializeSources(selfParent, [
      { id: 'u1', role: 'ROOT_ONLY', manager: { id: 'm1', role: 'MGR_ONLY', manager: null } },
    ]);
    const atManager = subLens(selfParent, 'manager') as LensNarrowing;
    expect(lensVisit(atManager, '', { sourceValues: selfValues })?.fields.role.options).toEqual([
      { value: 'MGR_ONLY' },
    ]);
    expect(
      projectLens(atManager, { by: 'path', sourceValues: selfValues }).User?.fields.role.options,
    ).toEqual([{ value: 'MGR_ONLY' }]);
    expect(
      lensVisit(atManager, 'manager', { sourceValues: selfValues })?.fields.role.options,
    ).toEqual([]);
  });

  test('at layer directly over a bare base lens never reads the menu or overflows cyclic maps', () => {
    expect(validateNarrowing({ parent: baseLens, at: 'orders' }).ok).toBe(false);
    expect(validateNarrowing({ parent: baseLens, at: '' }).ok).toBe(true);
    expect(Object.keys(projectLens({ parent: baseLens, at: '' }, { by: 'path' }))).toEqual([
      'User',
    ]);
    expect(
      validateRuleInLens(
        {
          field: 'secretOrders',
          arrayOperator: 'any',
          condition: { field: 'internalNote', operator: 'exists' },
        },
        { parent: baseLens, at: '' },
      ).ok,
    ).toBe(false);

    const cyclicMap: LensFieldMap = {
      models: {
        User: {
          fields: {
            id: { kind: 'scalar', type: 'String' },
            posts: { kind: 'object', type: 'Post', isList: true },
          },
        },
        Post: {
          fields: {
            id: { kind: 'scalar', type: 'String' },
            author: { kind: 'object', type: 'User', isList: false },
          },
        },
      },
    };
    const cyclicBase = createLens({ maps: { app: cyclicMap }, mapName: 'app', model: 'User' });
    expect(validateNarrowing({ parent: cyclicBase, at: 'posts' }).ok).toBe(false);
    expect(validateNarrowing({ parent: cyclicBase, at: '' }).ok).toBe(true);
    expect(Object.keys(projectLens({ parent: cyclicBase, at: '' }, { by: 'path' }))).toEqual([
      'User',
    ]);
  });

  test('supports bridge subLenses and narrowing below a bridge subLens', () => {
    const atAccount = subLens(narrowedUser, 'crm:Account') as LensNarrowing;
    expect(
      validateRuleInLens({ field: 'tier', operator: 'equals', value: 'pro' }, atAccount).ok,
    ).toBe(true);
    expect(readLensValue(atAccount, { id: 'a1', tier: 'pro' }, 'tier')).toEqual({
      ok: true,
      value: 'pro',
    });

    const narrowedAccount: LensNarrowing = {
      parent: atAccount,
      root: { omits: ['tier'] },
    };
    expect(validateNarrowing(narrowedAccount)).toEqual({ ok: true, errors: [] });
    expect(
      validateRuleInLens({ field: 'tier', operator: 'equals', value: 'pro' }, narrowedAccount).ok,
    ).toBe(false);
    expect(validateRuleInLens({ field: 'id', operator: 'exists' }, narrowedAccount).ok).toBe(true);
  });

  test('round-trips through storeLens/composeLens and binds through bindLens', () => {
    const withBindAbove: LensNarrowing = {
      parent: baseLens,
      root: {
        picks: ['id'],
        relations: {
          orders: {
            picks: ['id', 'total', 'status'],
            where: { field: 'total', operator: 'greaterThan', bind: 'minTotal' },
          },
        },
      },
    };
    const atOrders = subLens(withBindAbove, 'orders') as LensNarrowing;
    const withBindBelow: LensNarrowing = {
      parent: atOrders,
      root: {
        where: {
          all: [
            { field: 'total', operator: 'lessThan', bind: 'maxTotal' },
            { field: 'total', operator: 'greaterThanEquals', bind: 'parent:minTotal' },
          ],
        },
      },
    };

    expect(validateNarrowing(withBindBelow)).toEqual({ ok: true, errors: [] });
    expect(listLensBindings(withBindBelow)).toEqual(['maxTotal', 'minTotal']);

    const stored = storeLens(withBindBelow, ['base', 'user', 'sub-orders', 'narrow-orders']);
    const recordMap = Object.fromEntries(stored.map((record) => [record.id, record]));
    const restored = composeLens('narrow-orders', recordMap) as LensNarrowing;
    expect(restored).toEqual(withBindBelow);

    const bound = bindLens(restored, { minTotal: 10, maxTotal: 50 });
    const narrowed = narrowRule({ field: 'status', operator: 'equals', value: 'paid' }, bound);
    expect(check(narrowed, { status: 'paid', total: 25 })).toBe(true);
    expect(check(narrowed, { status: 'paid', total: 5 })).not.toBe(true);
    expect(check(narrowed, { status: 'paid', total: 60 })).not.toBe(true);
  });

  test('compile, fetch, and clampLens postures refuse a subLens with LensRefusal', () => {
    const atOrders = subLens(narrowedUser, 'orders') as LensNarrowing;
    const rule = { field: 'total', operator: 'greaterThan' as const, value: 10 };

    const expectUnsupported = (fn: () => unknown) => {
      try {
        fn();
        throw new Error('expected LensRefusal');
      } catch (error) {
        expect(error).toBeInstanceOf(LensRefusal);
        expect((error as LensRefusal).code).toBe('unsupported_sub_lens');
      }
    };

    expectUnsupported(() => toPrisma(rule, { lens: atOrders }));
    expectUnsupported(() => toSql(rule, { lens: atOrders }));
    expectUnsupported(() => toLensSelect(atOrders));
    expectUnsupported(() => toSourceQueries(atOrders));
    expectUnsupported(() => toLensWhereSql(atOrders, { columns: {} }));
    expectUnsupported(() => projectRows(atOrders, []));
    expectUnsupported(() => clampLens(atOrders, { root: { where: true } }));
    expectUnsupported(() => clampLens({ parent: baseLens, at: '' }, { root: { where: true } }));
    expectUnsupported(() => conditionForRootRowsWithRelatedRows(atOrders, 'items', []));
    expectUnsupported(() => materializeSources(atOrders, []));
    expectUnsupported(() =>
      materializeSourceQuery(
        {
          path: 'User.orders',
          mapName: 'app',
          model: 'Order',
          field: 'status',
          composedWhere: true,
          prisma: { model: 'Order', select: { status: true }, where: {} },
          sql: { sql: null, params: [] },
          recheck: true,
        },
        [],
        { lens: atOrders },
      ),
    );
  });
});
