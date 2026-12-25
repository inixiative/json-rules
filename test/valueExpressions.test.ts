import { describe, expect, test } from 'bun:test';
import { engineGlobals } from '@inixiative/globals';
import {
  type AggregateValue,
  ArrayOperator,
  assertValidValue,
  type Condition,
  check,
  coerceValue,
  createLens,
  DateOperator,
  describeValue,
  evaluateValue,
  type FieldKind,
  type FieldMapEntry,
  type FieldMapSet,
  inferValueType,
  type LensNarrowing,
  Operator,
  UsageError,
  VALUE_AGGREGATE_MODES,
  type ValueExpression,
  type ValueType,
  validateRule,
  validateValue,
  valueClockUnit,
} from '../index';

// ─── A lens over a shopper row ─────────────────────────────────────────────

const rel = (type: string, isList = false): FieldMapEntry => ({
  kind: 'object',
  type,
  isList,
  relationName: type,
  fromFields: [],
  toFields: [],
});

const maps: FieldMapSet['maps'] = {
  app: {
    models: {
      Shopper: {
        fields: {
          name: { kind: 'scalar', type: 'String', isRequired: true },
          storeUuid: { kind: 'scalar', type: 'String', isRequired: true },
          score: { kind: 'scalar', type: 'Float' },
          tags: { kind: 'scalar', type: 'String', isList: true },
          meta: { kind: 'scalar', type: 'Json' },
          secret: { kind: 'scalar', type: 'String' },
          bookings: rel('Booking', true),
          storeQuoteRequestShoppers: rel('StoreQuoteRequestShopper', true),
          profile: rel('Profile'),
        },
      },
      Booking: {
        fields: {
          status: { kind: 'enum', type: 'BookingStatus', isRequired: true },
          points: { kind: 'scalar', type: 'Int' },
          weight: { kind: 'scalar', type: 'Decimal' },
          title: { kind: 'scalar', type: 'String' },
          approvedAt: { kind: 'scalar', type: 'DateTime' },
          isFeatured: { kind: 'scalar', type: 'Boolean' },
          payload: { kind: 'scalar', type: 'Json' },
          storeUuid: { kind: 'scalar', type: 'String' },
        },
      },
      StoreQuoteRequestShopper: {
        fields: {
          affiliation: { kind: 'scalar', type: 'String', isRequired: true },
          status: { kind: 'scalar', type: 'String', isRequired: true },
          activatedAt: { kind: 'scalar', type: 'DateTime' },
          storeQuoteRequest: rel('StoreQuoteRequest'),
        },
      },
      StoreQuoteRequest: {
        fields: { status: { kind: 'scalar', type: 'String', isRequired: true } },
      },
      Profile: {
        fields: { city: { kind: 'scalar', type: 'String' } },
      },
    },
    enums: { BookingStatus: ['approved', 'rejected', 'pending', 'draft'] },
  },
};

const base = createLens({ maps, mapName: 'app', model: 'Shopper' });
const lens: LensNarrowing = {
  parent: base,
  root: {
    omits: ['secret'],
    relations: {
      bookings: {},
      storeQuoteRequestShoppers: { relations: { storeQuoteRequest: {} } },
      profile: {},
    },
  },
};

const NOW = '2026-11-04T12:00:00Z';
const daysAgo = (n: number) => new Date(Date.parse(NOW) - n * 86_400_000);

// ─── Five derived values ───────────────────────────────────────────────────

const isAsk = {
  all: [
    { field: 'affiliation', operator: Operator.equals, value: 'regular' },
    { field: 'activatedAt', operator: Operator.exists },
  ],
};

const completedBookings: ValueExpression = {
  field: 'bookings',
  aggregate: { mode: 'count' },
  filter: { field: 'status', operator: Operator.equals, value: 'approved' },
};

const completedReferences: ValueExpression = {
  field: 'storeQuoteRequestShoppers',
  aggregate: { mode: 'count' },
  filter: {
    all: [
      { field: 'affiliation', operator: Operator.equals, value: 'regular' },
      { field: 'status', operator: Operator.in, value: ['active', 'accepted'] },
      {
        field: 'storeQuoteRequest.status',
        operator: Operator.in,
        value: ['completed', 'meeting_completed'],
      },
    ],
  },
};

const referenceAsks: ValueExpression = {
  field: 'storeQuoteRequestShoppers',
  aggregate: { mode: 'count' },
  filter: isAsk,
};

const referenceAsksLast90Days: ValueExpression = {
  field: 'storeQuoteRequestShoppers',
  aggregate: { mode: 'count' },
  filter: {
    all: [
      ...isAsk.all,
      { field: 'activatedAt', dateOperator: DateOperator.onOrAfter, value: { ago: { days: 90 } } },
    ],
  },
};

const lastReferenceAskAt: ValueExpression = {
  field: 'storeQuoteRequestShoppers',
  aggregate: { mode: 'max', field: 'activatedAt' },
  filter: isAsk,
};

const regular = {
  name: 'Ann',
  storeUuid: 'b1',
  bookings: [
    { status: 'approved', points: 10, approvedAt: daysAgo(5) },
    { status: 'approved', points: 20, approvedAt: daysAgo(200) },
    { status: 'rejected', points: 99, approvedAt: null },
    { status: 'draft', points: null },
  ],
  storeQuoteRequestShoppers: [
    {
      affiliation: 'regular',
      status: 'accepted',
      activatedAt: daysAgo(10),
      storeQuoteRequest: { status: 'completed' },
    },
    {
      affiliation: 'regular',
      status: 'active',
      activatedAt: daysAgo(120),
      storeQuoteRequest: { status: 'meeting_completed' },
    },
    {
      affiliation: 'regular',
      status: 'pending',
      activatedAt: null,
      storeQuoteRequest: { status: 'open' },
    },
    {
      affiliation: 'prospect',
      status: 'accepted',
      activatedAt: daysAgo(1),
      storeQuoteRequest: { status: 'completed' },
    },
    {
      affiliation: 'regular',
      status: 'accepted',
      activatedAt: daysAgo(89),
      storeQuoteRequest: { status: 'cancelled' },
    },
  ],
};
const neverAsked = {
  name: 'Bob',
  storeUuid: 'b1',
  bookings: [],
  storeQuoteRequestShoppers: [],
};

describe('five derived values', () => {
  const at = { now: NOW };

  test('over a regular with history', () => {
    expect(evaluateValue(completedBookings, regular, at)).toBe(2);
    expect(evaluateValue(completedReferences, regular, at)).toBe(2);
    expect(evaluateValue(referenceAsks, regular, at)).toBe(3);
    expect(evaluateValue(referenceAsksLast90Days, regular, at)).toBe(2);
    expect(evaluateValue(lastReferenceAskAt, regular, at)).toEqual(daysAgo(10));
  });

  test('over a regular never asked: counts are 0, the last ask is null', () => {
    expect(evaluateValue(completedBookings, neverAsked, at)).toBe(0);
    expect(evaluateValue(referenceAsks, neverAsked, at)).toBe(0);
    expect(evaluateValue(referenceAsksLast90Days, neverAsked, at)).toBe(0);
    expect(evaluateValue(lastReferenceAskAt, neverAsked, at)).toBeNull();
  });

  test('a count agrees with the exactly-N array rule over the same filter', () => {
    for (const row of [regular, neverAsked]) {
      const n = evaluateValue(referenceAsksLast90Days, row, at) as number;
      const rule = {
        field: 'storeQuoteRequestShoppers',
        arrayOperator: ArrayOperator.exactly,
        count: n,
        condition: (referenceAsksLast90Days as AggregateValue).filter as Condition,
      };
      expect(check(rule, row, at)).toBe(true);
    }
  });

  test('types: four numbers, one nullable date', () => {
    const int: ValueType = { kind: 'Int', isList: false, nullable: false };
    expect(inferValueType(completedBookings, lens)).toEqual(int);
    expect(inferValueType(completedReferences, lens)).toEqual(int);
    expect(inferValueType(referenceAsks, lens)).toEqual(int);
    expect(inferValueType(referenceAsksLast90Days, lens)).toEqual(int);
    expect(inferValueType(lastReferenceAskAt, lens)).toEqual({
      kind: 'DateTime',
      isList: false,
      nullable: true,
    });
  });

  test('clock: only the 90-day window reads one, at day', () => {
    expect(valueClockUnit(completedBookings)).toBeNull();
    expect(valueClockUnit(completedReferences)).toBeNull();
    expect(valueClockUnit(referenceAsks)).toBeNull();
    expect(valueClockUnit(referenceAsksLast90Days)).toBe('day');
    expect(valueClockUnit(lastReferenceAskAt)).toBeNull();
  });

  test('describeValue: the paths each reads, no errors', () => {
    expect(describeValue(completedBookings, lens)).toEqual({
      type: { kind: 'Int', isList: false, nullable: false },
      paths: ['bookings', 'bookings.status'],
      modelVisits: [{ mapName: 'app', model: 'Booking', path: 'bookings' }],
      clockUnit: null,
      errors: [],
    });
    expect(describeValue(completedReferences, lens).paths).toEqual([
      'storeQuoteRequestShoppers',
      'storeQuoteRequestShoppers.affiliation',
      'storeQuoteRequestShoppers.status',
      'storeQuoteRequestShoppers.storeQuoteRequest.status',
    ]);
    expect(describeValue(completedReferences, lens).modelVisits).toEqual([
      {
        mapName: 'app',
        model: 'StoreQuoteRequestShopper',
        path: 'storeQuoteRequestShoppers',
      },
      {
        mapName: 'app',
        model: 'StoreQuoteRequest',
        path: 'storeQuoteRequestShoppers.storeQuoteRequest',
      },
    ]);
    const last = describeValue(lastReferenceAskAt, lens);
    expect(last.paths).toEqual([
      'storeQuoteRequestShoppers',
      'storeQuoteRequestShoppers.activatedAt',
      'storeQuoteRequestShoppers.affiliation',
    ]);
    expect(last.errors).toEqual([]);
    expect(describeValue(referenceAsksLast90Days, lens).clockUnit).toBe('day');
  });
});

// ─── Each mode on empty, one and many rows ──────────────────────────────────

const over = (mode: string, field?: string): ValueExpression =>
  ({ field: 'bookings', aggregate: { mode, ...(field && { field }) } }) as ValueExpression;
const rows = (...bookings: Record<string, unknown>[]) => ({ bookings: bookings });

describe('aggregate modes', () => {
  test('VALUE_AGGREGATE_MODES lists every mode; aggregate rules compare sum, avg and pick only', () => {
    expect([...VALUE_AGGREGATE_MODES]).toEqual([
      'sum',
      'avg',
      'count',
      'min',
      'max',
      'distinct',
      'pick',
    ]);
    const countRule = {
      field: 'bookings',
      aggregate: { mode: 'count' },
      operator: Operator.greaterThan,
      value: 1,
    } as never;
    expect(validateRule(countRule).errors.map((e) => e.code)).toEqual(['invalid_aggregate_mode']);
    expect(() => check(countRule, rows())).toThrow('aggregate.mode must be one of sum / avg');
  });

  test('empty, absent and NULL lists', () => {
    for (const row of [rows(), {}, { bookings: null }]) {
      expect(evaluateValue(over('count'), row)).toBe(0);
      expect(evaluateValue(over('sum', 'points'), row)).toBe(0);
      expect(evaluateValue(over('avg', 'points'), row)).toBeNull();
      expect(evaluateValue(over('min', 'points'), row)).toBeNull();
      expect(evaluateValue(over('max', 'points'), row)).toBeNull();
    }
  });

  test('one row', () => {
    const row = rows({ points: 7 });
    expect(evaluateValue(over('count'), row)).toBe(1);
    expect(evaluateValue(over('sum', 'points'), row)).toBe(7);
    expect(evaluateValue(over('avg', 'points'), row)).toBe(7);
    expect(evaluateValue(over('min', 'points'), row)).toBe(7);
    expect(evaluateValue(over('max', 'points'), row)).toBe(7);
  });

  test('many rows; NULL values are skipped by every mode but count(*)', () => {
    const row = rows({ points: 4 }, { points: null }, { points: 10 }, {}, { points: 1 });
    expect(evaluateValue(over('count'), row)).toBe(5);
    expect(evaluateValue(over('count', 'points'), row)).toBe(3);
    expect(evaluateValue(over('sum', 'points'), row)).toBe(15);
    expect(evaluateValue(over('avg', 'points'), row)).toBe(5);
    expect(evaluateValue(over('min', 'points'), row)).toBe(1);
    expect(evaluateValue(over('max', 'points'), row)).toBe(10);
  });

  test('min / max order dates and numbers, return the value as stored, and order strings only through coerceType', () => {
    const a = new Date('2026-01-02T00:00:00Z');
    const b = new Date('2026-03-04T00:00:00Z');
    const row = rows({ approvedAt: b, title: 'beta' }, { approvedAt: a, title: 'alpha' });
    expect(evaluateValue(over('min', 'approvedAt'), row)).toBe(a);
    expect(evaluateValue(over('max', 'approvedAt'), row)).toBe(b);
    expect(() => evaluateValue(over('min', 'title'), row)).toThrow(
      'must be a finite number or a valid date for min / max',
    );
    const coerced = (mode: string, coerceType: string) =>
      ({ ...(over(mode, 'title') as object), coerceType }) as ValueExpression;
    const numbers = rows({ title: '10' }, { title: '9' }, { title: '100' });
    expect(evaluateValue(coerced('min', 'Int'), numbers)).toBe(9);
    expect(evaluateValue(coerced('max', 'Int'), numbers)).toBe(100);
    const stamps = rows({ title: '2026-03-04T00:00:00Z' }, { title: '2026-01-02T00:00:00Z' });
    expect(evaluateValue(coerced('min', 'DateTime'), stamps)).toEqual(a);
    expect(evaluateValue(coerced('max', 'DateTime'), stamps)).toEqual(b);
    expect(inferValueType(coerced('max', 'DateTime'), lens)).toEqual({
      kind: 'DateTime',
      isList: false,
      nullable: true,
    });
  });

  test('a primitive list aggregates its own values', () => {
    expect(
      evaluateValue({ field: 'scores', aggregate: { mode: 'max' } }, { scores: [3, 9, 2] }),
    ).toBe(9);
    expect(
      evaluateValue({ field: 'scores', aggregate: { mode: 'count' } }, { scores: [3, 9] }),
    ).toBe(2);
  });
});

// ─── Windows: filter, orderBy, take, skip, condition ────────────────────────

describe('windows', () => {
  const bookings = rows(
    { points: 1, approvedAt: daysAgo(1), status: 'approved' },
    { points: 2, approvedAt: daysAgo(40), status: 'approved' },
    { points: 3, approvedAt: daysAgo(100), status: 'rejected' },
    { points: 4, approvedAt: daysAgo(2), status: 'approved' },
  );

  test('a relative-date filter against a fixed now', () => {
    const last30: ValueExpression = {
      field: 'bookings',
      aggregate: { mode: 'sum', field: 'points' },
      filter: {
        field: 'approvedAt',
        dateOperator: DateOperator.after,
        value: { ago: { days: 30 } },
      },
    };
    expect(evaluateValue(last30, bookings, { now: NOW })).toBe(5);
    // The same rows a week later: the 2-day-old booking is still in, nothing else changes.
    expect(evaluateValue(last30, bookings, { now: daysAgo(-7).toISOString() })).toBe(5);
    // 40 days later none is inside the window.
    expect(evaluateValue(last30, bookings, { now: daysAgo(-40).toISOString() })).toBe(0);
  });

  test('a relative date needs now, as check() does', () => {
    const windowed: ValueExpression = {
      field: 'bookings',
      aggregate: { mode: 'count' },
      filter: {
        field: 'approvedAt',
        dateOperator: DateOperator.after,
        value: { ago: { days: 30 } },
      },
    };
    expect(() => evaluateValue(windowed, bookings)).toThrow(UsageError);
  });

  test('an offset on a row-to-row compare', () => {
    // Bookings approved more than 30 days before the row's own cutoff.
    const expr: ValueExpression = {
      field: 'bookings',
      aggregate: { mode: 'count' },
      filter: {
        field: 'approvedAt',
        dateOperator: DateOperator.before,
        path: '$$.cutoff',
        offset: { value: { ago: { days: 30 } } },
      },
    };
    expect(evaluateValue(expr, { ...bookings, cutoff: NOW })).toBe(2);
  });

  test('orderBy + take: the latest two', () => {
    const latestTwo = (mode: string): ValueExpression =>
      ({
        field: 'bookings',
        aggregate: { mode, field: 'points' },
        orderBy: [{ field: 'approvedAt', dir: 'desc' }],
        take: 2,
      }) as ValueExpression;
    expect(evaluateValue(latestTwo('sum'), bookings)).toBe(5);
    expect(evaluateValue(latestTwo('min'), bookings)).toBe(1);
    expect(evaluateValue(latestTwo('count'), bookings)).toBe(2);
  });

  test('skip, and the filter runs before the window, the condition after it', () => {
    const expr = (extra: object): ValueExpression =>
      ({
        field: 'bookings',
        aggregate: { mode: 'max', field: 'points' },
        orderBy: [{ field: 'points', dir: 'asc' }],
        ...extra,
      }) as ValueExpression;
    expect(evaluateValue(expr({ skip: 1, take: 2 }), bookings)).toBe(3);
    const approved = { field: 'status', operator: Operator.equals, value: 'approved' };
    // filter → [1, 2, 4] → take 2 → [1, 2]
    expect(evaluateValue(expr({ filter: approved, take: 2 }), bookings)).toBe(2);
    // take 2 → [1, 2] → condition (all approved) → [1, 2]; take 3 → [1, 2, 3] → [1, 2]
    expect(evaluateValue(expr({ take: 3, condition: approved }), bookings)).toBe(2);
  });

  test('a filter reads the row through $$.', () => {
    const row = {
      storeUuid: 'b1',
      bookings: [{ storeUuid: 'b1' }, { storeUuid: 'b2' }, { storeUuid: 'b1' }],
    };
    const sameBrand: ValueExpression = {
      field: 'bookings',
      aggregate: { mode: 'count' },
      filter: { field: 'storeUuid', operator: Operator.equals, path: '$$.storeUuid' },
    };
    expect(evaluateValue(sameBrand, row)).toBe(2);
  });

  test('bindings reach a filter', () => {
    const bound: ValueExpression = {
      field: 'bookings',
      aggregate: { mode: 'count' },
      filter: { field: 'status', operator: Operator.equals, bind: 'status' },
    };
    expect(evaluateValue(bound, bookings, { bindings: { status: 'rejected' } })).toBe(1);
    expect(() => evaluateValue(bound, bookings)).toThrow('Missing binding for "status"');
  });
});

// ─── Sources, if / else (first match) and lists (match-all) ─────────────────

describe('sources, if / else and lists', () => {
  test('a literal, a path (null when absent) and a binding', () => {
    expect(evaluateValue({ value: 3 }, {})).toBe(3);
    expect(evaluateValue({ path: 'profile.city' }, { profile: { city: 'Lisbon' } })).toBe('Lisbon');
    expect(evaluateValue({ path: 'profile.city' }, {})).toBeNull();
    expect(evaluateValue({ path: '$.name' }, { name: 'Ann' })).toBe('Ann');
    expect(evaluateValue({ bind: 'x' }, {}, { bindings: { x: 'y' } })).toBe('y');
  });

  // First match is an if / else chain: the first rule that holds picks the value, the last
  // `else` is the default.
  const tier: ValueExpression = {
    if: { field: 'bookings', arrayOperator: ArrayOperator.atLeast, count: 3, condition: true },
    then: { value: 'gold' },
    else: {
      if: { field: 'bookings', arrayOperator: ArrayOperator.notEmpty },
      then: { value: 'silver' },
      else: { value: 'none' },
    },
  };

  test('first match as if / else', () => {
    expect(evaluateValue(tier, rows({}, {}, {}))).toBe('gold');
    expect(evaluateValue(tier, rows({}))).toBe('silver');
    expect(evaluateValue(tier, rows())).toBe('none');
    expect(inferValueType(tier, lens)).toEqual({ kind: 'String', isList: false, nullable: false });
  });

  test('a branch can be computed; an if with no else is null', () => {
    const expr: ValueExpression = {
      if: { field: 'name', operator: Operator.exists },
      then: { field: 'bookings', aggregate: { mode: 'count' } },
    };
    expect(evaluateValue(expr, { name: 'Ann', bookings: [{}, {}] })).toBe(2);
    expect(evaluateValue(expr, { bookings: [{}, {}] })).toBeNull();
    expect(inferValueType(expr, lens)).toEqual({ kind: 'Int', isList: false, nullable: true });
  });

  // Experimental: match-all for a multiselect, as a list whose items are each an if / then.
  const badges: ValueExpression = [
    {
      if: { field: 'bookings', arrayOperator: ArrayOperator.notEmpty },
      then: { value: 'active' },
    },
    { if: { field: 'profile.city', operator: Operator.exists }, then: { path: 'profile.city' } },
    { value: 'member' },
  ];

  test('a list: each item that holds adds its value (experimental)', () => {
    expect(evaluateValue(badges, { bookings: [{}], profile: { city: 'Porto' } })).toEqual([
      'active',
      'Porto',
      'member',
    ]);
    expect(evaluateValue(badges, { bookings: [] })).toEqual(['member']);
    expect(inferValueType(badges, lens)).toEqual({ kind: 'String', isList: true, nullable: true });
  });
});

// ─── Type inference ─────────────────────────────────────────────────────────

describe('inferValueType', () => {
  const type = (kind: FieldKind | null, nullable = false, isList = false): ValueType => ({
    kind,
    isList,
    nullable,
  });

  test('literals', () => {
    expect(inferValueType({ value: 3 })).toEqual(type('Int'));
    expect(inferValueType({ value: 1.5 })).toEqual(type('Float'));
    expect(inferValueType({ value: 'x' })).toEqual(type('String'));
    expect(inferValueType({ value: true })).toEqual(type('Boolean'));
    expect(inferValueType({ value: null })).toEqual(type(null, true));
    expect(inferValueType({ value: ['a', 'b'] })).toEqual(type('String', false, true));
  });

  test('paths take their column kind through the lens', () => {
    expect(inferValueType({ path: 'name' }, lens)).toEqual(type('String'));
    expect(inferValueType({ path: 'score' }, lens)).toEqual(type('Float', true));
    expect(inferValueType({ path: 'tags' }, lens)).toEqual(type('String', true, true));
    expect(inferValueType({ path: 'meta.a.b' }, lens)).toEqual(type('Json', true));
    expect(inferValueType({ path: 'profile.city' }, lens)).toEqual(type('String', true));
  });

  test('each aggregate mode', () => {
    expect(inferValueType(over('count'), lens)).toEqual(type('Int'));
    expect(inferValueType(over('count'))).toEqual(type('Int'));
    expect(inferValueType(over('sum', 'points'), lens)).toEqual(type('Int'));
    expect(inferValueType(over('sum', 'weight'), lens)).toEqual(type('Decimal'));
    expect(inferValueType(over('avg', 'points'), lens)).toEqual(type('Float', true));
    expect(inferValueType(over('avg', 'weight'), lens)).toEqual(type('Decimal', true));
    expect(inferValueType(over('min', 'points'), lens)).toEqual(type('Int', true));
    expect(inferValueType(over('max', 'approvedAt'), lens)).toEqual(type('DateTime', true));
  });

  test('branches unify: two numbers read as Decimal when either is, else Float; a mismatch is refused', () => {
    expect(
      inferValueType({ if: true, then: over('count'), else: over('avg', 'points') }, lens),
    ).toEqual(type('Float', true));
    expect(
      inferValueType({ if: true, then: over('count'), else: over('sum', 'weight') }, lens),
    ).toEqual(type('Decimal'));
    expect(inferValueType({ if: true, then: 1.5, else: over('sum', 'weight') }, lens)).toEqual(
      type('Decimal'),
    );
    expect(inferValueType({ if: true, then: 1, else: 2.5 })).toEqual(type('Float'));
    expect(() => inferValueType({ if: true, then: { value: 1 }, else: { value: 'x' } })).toThrow(
      'inferValueType: $: the values here are Int and String',
    );
  });

  test('refusals name the node and why', () => {
    const cases: [ValueExpression, string][] = [
      [{ path: 'bookings.status' }, "reads through the to-many relation 'bookings'"],
      [{ path: 'bookings' }, "names a relation's rows, not a value"],
      [{ path: 'secret' }, "'secret' does not resolve through the lens (hidden)"],
      [{ path: 'nope' }, "'nope' does not resolve through the lens (missing)"],
      [over('sum', 'title'), 'sum adds numbers, not String values'],
      [
        over('min', 'status'),
        'min orders numbers and dates, not Enum values; read strings with coerceType',
      ],
      [over('max', 'title'), 'max orders numbers and dates, not String values'],
      [over('max'), 'max over rows names the field it reads'],
      [{ field: 'name', aggregate: { mode: 'count' } }, "'name' is not a list"],
      [{ bind: 'x' }, "{ bind: 'x' } has no type until it is bound"],
      [[{ value: 1 }, { value: [1] }], "$[1]: a list's items are single values"],
      [{ path: '$$.name' }, "Scope ref '$$.name' needs depth 2"],
    ];
    for (const [expr, message] of cases) expect(() => inferValueType(expr, lens)).toThrow(message);
  });

  test('a relation the lens does not turn on is hidden', () => {
    expect(() => inferValueType(over('count'), base)).toThrow('(hidden)');
  });

  test('a path with no lens is a usage error; a count needs none', () => {
    expect(() => inferValueType({ path: 'name' })).toThrow(UsageError);
    expect(() => inferValueType(over('max', 'points'))).toThrow(UsageError);
  });
});

// ─── describeValue ──────────────────────────────────────────────────────────

describe('describeValue', () => {
  test('paths through an if, a list and a value-side path', () => {
    const expr: ValueExpression = {
      if: { field: 'score', operator: Operator.greaterThan, path: 'meta.min' },
      then: [
        { path: 'profile.city' },
        { field: 'bookings', aggregate: { mode: 'max', field: 'points' } },
      ],
    } as never;
    expect(describeValue(expr, lens).paths).toEqual([
      'bookings',
      'bookings.points',
      'meta.min',
      'profile.city',
      'score',
    ]);
  });

  test('the lens gate reports a hidden column inside a filter', () => {
    const expr: ValueExpression = {
      field: 'bookings',
      aggregate: { mode: 'count' },
      filter: { field: 'missing', operator: Operator.equals, value: 1 },
    };
    const { errors, type } = describeValue(expr, lens);
    expect(type).toEqual({ kind: 'Int', isList: false, nullable: false });
    expect(errors.length).toBeGreaterThan(0);
    expect(errors[0].path).toBe('missing');
  });

  test('a type refusal is an issue, not a throw', () => {
    expect(describeValue(over('sum', 'title'), lens)).toMatchObject({
      type: null,
      errors: [{ path: '$.aggregate.field', code: 'aggregate_kind_mismatch' }],
    });
  });

  test('a shape problem stops there', () => {
    expect(describeValue({ value: 1, path: 'x' } as never, lens).errors[0].code).toBe(
      'ambiguous_value_source',
    );
  });
});

// ─── clockUnit folding ──────────────────────────────────────────────────────

describe('valueClockUnit', () => {
  test('folds the finest unit from every condition an expression holds', () => {
    const expr: ValueExpression = {
      if: { field: 'createdAt', dateOperator: DateOperator.after, value: { this: 'week' } },
      then: {
        field: 'bookings',
        aggregate: { mode: 'count' },
        filter: {
          field: 'approvedAt',
          dateOperator: DateOperator.after,
          value: { ago: { hours: 6 } },
        },
      },
      else: { value: 0 },
    };
    expect(valueClockUnit(expr)).toBe('hour');
    expect(valueClockUnit({ value: 1 })).toBeNull();
    expect(valueClockUnit({ path: 'name' })).toBeNull();
    expect(valueClockUnit([{ if: true, then: { value: 1 } }])).toBeNull();
  });

  test('a unit finer than jsonRules.clock.finestUnit throws, and evaluating it does too', () => {
    const expr: ValueExpression = {
      field: 'bookings',
      aggregate: { mode: 'count' },
      filter: {
        field: 'approvedAt',
        dateOperator: DateOperator.after,
        value: { ago: { minutes: 5 } },
      },
    };
    engineGlobals.with({ 'jsonRules.clock.finestUnit': 'hour' }, () => {
      expect(() => valueClockUnit(expr)).toThrow();
      expect(() => evaluateValue(expr, rows({ approvedAt: NOW }), { now: NOW })).toThrow();
      expect(describeValue(expr, lens).errors.map((e) => e.code)).toEqual([
        'clock_unit_below_floor',
      ]);
    });
  });
});

// ─── Invalid input ──────────────────────────────────────────────────────────

describe('invalid expressions', () => {
  const codes = (expr: unknown) => validateValue(expr).errors.map((e) => `${e.path} ${e.code}`);

  test('validateValue reports each problem at its node', () => {
    expect(codes({ value: 1 })).toEqual([]);
    expect(codes(lastReferenceAskAt)).toEqual([]);
    expect(codes(3)).toEqual([]);
    expect(codes(undefined)).toEqual(['$ invalid_value_expression']);
    expect(codes({ list: 'a' })).toEqual(['$.list invalid_list']);
    expect(codes({ list: [], distinct: 'yes' })).toEqual(['$.distinct invalid_distinct']);
    expect(codes({ list: [], unique: true })).toEqual(['$.unique unknown_key']);
    expect(codes([{ list: [1] }])).toEqual(['$[0] nested_list']);
    expect(codes({})).toEqual(['$ invalid_value_expression']);
    expect(codes({ value: 1, path: 'x' })).toEqual(['$ ambiguous_value_source']);
    expect(codes({ value: 1, offset: 2 })).toEqual(['$.offset invalid_offset']);
    expect(codes({ value: 1, bogus: 2 })).toEqual(['$.bogus unknown_key']);
    expect(codes({ path: '' })).toEqual(['$.path invalid_value_source']);
    expect(
      codes({
        field: 'bookings',
        aggregate: { mode: 'count' },
        operator: 'greaterThan',
        value: 1,
      }),
    ).toEqual(['$ unexpected_comparison']);
    expect(codes({ field: 'bookings', aggregate: { mode: 'median' } })).toEqual([
      '$.aggregate.mode invalid_aggregate_mode',
    ]);
    expect(codes({ aggregate: { mode: 'count' } })).toContain('$.field field_required');
    expect(codes({ field: 'bookings', aggregate: { mode: 'count' }, take: -1 })).toContain(
      '$.take invalid_window_take',
    );
    expect(
      codes({
        field: 'bookings',
        aggregate: { mode: 'count' },
        filter: { field: 'x', operator: 'nope' },
      }),
    ).toEqual(['$.filter.operator invalid_operator']);
    expect(codes({ if: { field: 'x' }, then: { value: 1 } })[0]).toMatch(/^\$\.if/);
    expect(codes({ if: true })).toEqual(['$.then value_required']);
    expect(codes([[{ value: 1 }]])).toEqual(['$[0] nested_list']);
    expect(codes({ path: '$$.x' })[0]).toMatch(/^\$\.path /);
  });

  test('assertValidValue throws them, one per line', () => {
    expect(() => assertValidValue({ field: 'bookings', aggregate: { mode: 'median' } })).toThrow(
      'Invalid value expression:\n$.aggregate.mode: aggregate.mode must be one of sum / avg / count / min / max',
    );
  });

  test('evaluateValue throws on what it cannot compute', () => {
    expect(() => evaluateValue({} as never, {})).toThrow('$: a value expression is exactly one of');
    expect(() =>
      evaluateValue(
        { field: 'bookings', aggregate: { mode: 'count' }, operator: 'gt' } as never,
        rows(),
      ),
    ).toThrow('takes no operator or value');
    expect(() => evaluateValue(over('median'), rows())).toThrow('aggregate.mode must be one of');
    expect(() => evaluateValue(over('count'), { bookings: 3 })).toThrow(
      'bookings must be an array',
    );
    expect(() => evaluateValue(over('sum', 'title'), rows({ title: 'x' }))).toThrow(
      'bookings[0].title must be a finite number',
    );
    expect(() => evaluateValue(over('max', 'v'), rows({ v: 1 }, { v: new Date(0) }))).toThrow(
      'bookings max orders one kind of value, not number and date',
    );
    expect(() => evaluateValue(over('min', 'v'), rows({ v: true }))).toThrow(
      'bookings[0].v must be a finite number or a valid date',
    );
    expect(() => evaluateValue([[{ value: 1 }]] as never, {})).toThrow(
      "$[0]: a list's items are single values",
    );
  });
});

// ─── Bare literals and distinct lists ───────────────────────────────────────

describe('bare literals and distinct lists', () => {
  test('a stored value written as itself is its own literal', () => {
    for (const value of [5, 2.5, 'gold', true, false, null, new Date('2026-01-01T00:00:00Z')])
      expect(evaluateValue(value, {})).toEqual(value);
    expect(evaluateValue(['a', 'b'], {})).toEqual(['a', 'b']);
    expect(
      evaluateValue(
        { if: { field: 'tier', operator: 'equals', value: 'gold' }, then: 10, else: 0 },
        { tier: 'gold' },
      ),
    ).toBe(10);
  });

  test('a bare literal has the same type as its { value } form', () => {
    expect(inferValueType(5)).toEqual(inferValueType({ value: 5 }));
    expect(inferValueType('gold')).toEqual(inferValueType({ value: 'gold' }));
    expect(inferValueType(null)).toEqual(inferValueType({ value: null }));
    expect(inferValueType(['a', 'b'])).toEqual({ kind: 'String', isList: true, nullable: false });
    expect(valueClockUnit(5)).toBeNull();
  });

  test('distinct keeps the first of equal items; a bare array keeps them all', () => {
    const items = ['a', 'b', 'a', { value: 'b' }, 'c'];
    expect(evaluateValue(items, {})).toEqual(['a', 'b', 'a', 'b', 'c']);
    expect(evaluateValue({ list: items }, {})).toEqual(['a', 'b', 'a', 'b', 'c']);
    expect(evaluateValue({ list: items, distinct: true }, {})).toEqual(['a', 'b', 'c']);
    const day = (iso: string) => new Date(iso);
    expect(
      evaluateValue({ list: [day('2026-01-01'), day('2026-01-01'), 1, '1'], distinct: true }, {}),
    ).toEqual([day('2026-01-01'), 1, '1']);
    expect(inferValueType({ list: items, distinct: true })).toEqual({
      kind: 'String',
      isList: true,
      nullable: false,
    });
  });

  test('distinct keeps the first of equal dates, never folds a date into a number, and matches equal Bytes', () => {
    const [a, b] = [new Date(0), new Date(0)];
    const out = evaluateValue({ list: [a, b, 0], distinct: true }, {}) as unknown[];
    expect(out).toEqual([a, 0]);
    expect(out[0]).toBe(a);
    expect(
      evaluateValue(
        { list: [{ path: 'x' }, { path: 'y' }], distinct: true },
        { x: Buffer.from('hi'), y: Buffer.from('hi') },
      ),
    ).toHaveLength(1);
  });

  test('distinct is for values, not Json: refused at save', () => {
    const json = { list: [{ value: { a: 1 } }, { value: { a: 1 } }], distinct: true };
    expect(() => inferValueType(json)).toThrow('distinct drops repeated values, not Json');
    expect(inferValueType({ ...json, distinct: false })).toMatchObject({ kind: 'Json' });
  });

  test('a list mixing dates and numbers is refused at save, so distinct never compares them', () => {
    expect(() => inferValueType({ list: [new Date(0), 0], distinct: true })).toThrow(
      'the values here are DateTime and Int',
    );
  });
});

describe('an aggregate value is validated as the aggregate rule over the same rows', () => {
  test('its window and condition report at their node; its mode is a value mode', () => {
    const codes = (expr: unknown) =>
      validateValue(expr).errors.map((issue) => `${issue.path} ${issue.code}`);
    expect(
      codes({
        field: 'bookings',
        aggregate: { mode: 'count' },
        condition: { field: 'status', operator: 'nope', value: 1 },
      }),
    ).toEqual(['$.condition.operator invalid_operator']);
    expect(codes({ field: 'bookings', aggregate: { mode: 'median' } })).toEqual([
      '$.aggregate.mode invalid_aggregate_mode',
    ]);
    expect(codes({ field: 'bookings', aggregate: { mode: 'max', field: 7 } })).toEqual([
      '$.aggregate.field invalid_aggregate_field',
    ]);
  });
});

// ─── distinct ───────────────────────────────────────────────────────────────

describe('the distinct aggregate', () => {
  test('lists the values without repeats, first seen first, skipping NULLs; [] over none', () => {
    const [jan, feb] = [new Date('2026-01-01T00:00:00Z'), new Date('2026-02-01T00:00:00Z')];
    const bookings = rows(
      { title: 'b', status: 'approved', approvedAt: jan, isFeatured: true },
      { title: 'a', status: 'pending', approvedAt: null, isFeatured: null },
      { title: 'b', status: 'approved', approvedAt: new Date(jan), isFeatured: false },
      { title: null, status: 'draft', approvedAt: feb, isFeatured: true },
    );
    expect(evaluateValue(over('distinct', 'title'), bookings)).toEqual(['b', 'a']);
    expect(evaluateValue(over('distinct', 'status'), bookings)).toEqual([
      'approved',
      'pending',
      'draft',
    ]);
    expect(evaluateValue(over('distinct', 'approvedAt'), bookings)).toEqual([jan, feb]);
    expect(evaluateValue(over('distinct', 'isFeatured'), bookings)).toEqual([true, false]);
    for (const row of [rows(), {}, { bookings: null }, rows({ title: null })])
      expect(evaluateValue(over('distinct', 'title'), row)).toEqual([]);
  });

  test('reads through the window and condition, and over a scalar list column', () => {
    const bookings = rows(
      { title: 'a', status: 'approved' },
      { title: 'b', status: 'rejected' },
      { title: 'c', status: 'approved' },
    );
    expect(
      evaluateValue(
        {
          ...(over('distinct', 'title') as object),
          condition: { field: 'status', operator: Operator.equals, value: 'approved' },
        } as ValueExpression,
        bookings,
      ),
    ).toEqual(['a', 'c']);
    expect(
      evaluateValue({ field: 'tags', aggregate: { mode: 'distinct' } }, { tags: ['x', 'y', 'x'] }),
    ).toEqual(['x', 'y']);
  });

  test('types as a list of its column, never null; named values only', () => {
    expect(inferValueType(over('distinct', 'title'), lens)).toEqual({
      kind: 'String',
      isList: true,
      nullable: false,
    });
    expect(inferValueType(over('distinct', 'status'), lens)).toMatchObject({
      kind: 'Enum',
      isList: true,
    });
    expect(inferValueType(over('distinct', 'approvedAt'), lens)).toMatchObject({
      kind: 'DateTime',
      isList: true,
    });
    expect(inferValueType(over('distinct', 'isFeatured'), lens)).toMatchObject({
      kind: 'Boolean',
      isList: true,
    });
    expect(inferValueType({ field: 'tags', aggregate: { mode: 'distinct' } }, lens)).toMatchObject({
      kind: 'String',
      isList: true,
    });
    expect(inferValueType(over('distinct', 'points'), lens)).toMatchObject({
      kind: 'Int',
      isList: true,
    });
    expect(inferValueType(over('distinct', 'weight'), lens)).toMatchObject({
      kind: 'Decimal',
      isList: true,
    });
  });

  test('numbers are distinct by kind as stored; coerceType reads them as one', () => {
    const decimalOne = { toString: () => '1', toJSON: () => '1' };
    const bookings = rows({ v: 1 }, { v: decimalOne }, { v: 1n }, { v: '1' }, { v: 1 });
    expect(evaluateValue(over('distinct', 'v'), bookings)).toEqual([1, decimalOne, 1n, '1']);
    expect(
      evaluateValue(
        { ...(over('distinct', 'v') as object), coerceType: 'Decimal' } as ValueExpression,
        bookings,
      ),
    ).toEqual([1]);
  });

  test('caseInsensitive folds strings, keeping the first seen; the engine default applies', () => {
    const bookings = rows(
      { title: 'Acme' },
      { title: 'acme' },
      { title: 'Beta' },
      { title: 'ACME' },
    );
    const distinctTitles = over('distinct', 'title') as object;
    expect(evaluateValue(distinctTitles as ValueExpression, bookings)).toEqual([
      'Acme',
      'acme',
      'Beta',
      'ACME',
    ]);
    expect(
      evaluateValue({ ...distinctTitles, caseInsensitive: true } as ValueExpression, bookings),
    ).toEqual(['Acme', 'Beta']);
    engineGlobals.with({ 'jsonRules.string.caseInsensitive': true }, () => {
      expect(evaluateValue(distinctTitles as ValueExpression, bookings)).toEqual(['Acme', 'Beta']);
      expect(
        evaluateValue({ ...distinctTitles, caseInsensitive: false } as ValueExpression, bookings),
      ).toHaveLength(4);
    });
  });

  test('min / max order Decimal objects by value and return them as stored', () => {
    const decimal = (text: string) => ({ toString: () => text, toJSON: () => text });
    const [small, big] = [decimal('2.5'), decimal('10')];
    const bookings = rows({ weight: big }, { weight: small });
    expect(evaluateValue(over('min', 'weight'), bookings)).toBe(small);
    expect(evaluateValue(over('max', 'weight'), bookings)).toBe(big);
    expect(inferValueType(over('max', 'weight'), lens)).toMatchObject({ kind: 'Decimal' });
    expect(() =>
      evaluateValue(over('max', 'weight'), rows({ weight: decimal('9007199254740993') })),
    ).toThrow('more digits than a number holds exactly');
  });

  test('a value coerceType cannot read: distinct shows it, min / max refuse it', () => {
    const coerced = (mode: string) =>
      ({ ...(over(mode, 'title') as object), coerceType: 'Int' }) as ValueExpression;
    const bookings = rows({ title: '3' }, { title: 'abc' });
    expect(evaluateValue(coerced('distinct'), bookings)).toEqual([3, 'abc']);
    expect(() => evaluateValue(coerced('max'), bookings)).toThrow(
      'must be a finite number or a valid date for min / max',
    );
  });

  test('coerceType reads only what its column can become', () => {
    const coerced = (mode: string, field: string, coerceType: string) =>
      ({ ...(over(mode, field) as object), coerceType }) as ValueExpression;
    expect(() => inferValueType(coerced('distinct', 'payload', 'String'), lens)).toThrow(
      "Json values can't be read as String",
    );
    expect(() => inferValueType(coerced('min', 'isFeatured', 'Int'), lens)).toThrow(
      "Boolean values can't be read as Int",
    );
    expect(() => inferValueType(coerced('distinct', 'title', 'Enum'), lens)).toThrow(
      "String values can't be read as Enum",
    );
    expect(inferValueType(coerced('distinct', 'points', 'String'), lens)).toMatchObject({
      kind: 'String',
      isList: true,
    });
  });

  test('coerced numbers keep their precision or throw; strings and dates read as their kind', () => {
    const decimal = (text: string) => ({ toString: () => text, toJSON: () => text });
    const distinctV = (coerceType: string) =>
      ({ ...(over('distinct', 'v') as object), coerceType }) as ValueExpression;
    expect(() =>
      evaluateValue(distinctV('Decimal'), rows({ v: decimal('9007199254740993') })),
    ).toThrow('more digits than a number holds exactly');
    expect(evaluateValue(distinctV('Decimal'), rows({ v: decimal('0.25') }))).toEqual([0.25]);
    const when = new Date('2026-01-01T00:00:00Z');
    expect(
      evaluateValue(
        distinctV('String'),
        rows({ v: 1 }, { v: decimal('1') }, { v: 1n }, { v: '1' }, { v: when }),
      ),
    ).toEqual(['1', '2026-01-01T00:00:00.000Z']);
    expect(
      evaluateValue(
        { ...(over('min', 'v') as object), coerceType: 'DateTime' } as ValueExpression,
        rows({ v: 1700000000000n }, { v: 1600000000000n }),
      ),
    ).toEqual(new Date(1600000000000));
  });

  test('coerceType reads dates for distinct, and is refused where it means nothing', () => {
    const bookings = rows(
      { title: '2026-01-01T00:00:00Z' },
      { title: '2026-01-01T00:00:00.000Z' },
      { title: '2026-02-01T00:00:00Z' },
    );
    expect(
      evaluateValue(
        { ...(over('distinct', 'title') as object), coerceType: 'DateTime' } as ValueExpression,
        bookings,
      ),
    ).toEqual([new Date('2026-01-01T00:00:00Z'), new Date('2026-02-01T00:00:00Z')]);
    const codes = (expr: unknown) =>
      validateValue(expr).errors.map((issue) => `${issue.path} ${issue.code}`);
    expect(codes({ ...(over('count') as object), coerceType: 'Int' })).toEqual([
      '$.coerceType unexpected_coerce_type',
    ]);
    expect(codes({ ...(over('max', 'points') as object), coerceType: 'Nope' })).toEqual([
      '$.coerceType invalid_coerce_type',
    ]);
    expect(codes({ ...(over('max', 'points') as object), caseInsensitive: true })).toEqual([
      '$.caseInsensitive unexpected_case_insensitive',
    ]);
  });

  describe('coerceType on sum and avg parses each item, as an aggregate rule does', () => {
    const coerced = (mode: string, field: string, coerceType: string) =>
      ({ ...(over(mode, field) as object), coerceType }) as ValueExpression;
    const codes = (expr: unknown) =>
      validateValue(expr).errors.map((issue) => `${issue.path} ${issue.code}`);

    test('without it the items are numbers as stored', () => {
      expect(() => evaluateValue(over('sum', 'title'), rows({ title: '1' }))).toThrow(
        'must be a finite number',
      );
    });

    test('with it, items parse; one that will not keeps the error', () => {
      const bookings = rows({ title: '1' }, { title: 2.5 }, { title: null });
      expect(evaluateValue(coerced('sum', 'title', 'Float'), bookings)).toBe(3.5);
      expect(evaluateValue(coerced('avg', 'title', 'Int'), bookings)).toBe(1.75);
      expect(() => evaluateValue(coerced('sum', 'title', 'Float'), rows({ title: 'x' }))).toThrow(
        'must be a finite number',
      );
    });

    test('the value and the rule agree', () => {
      const bookings = rows({ title: '1' }, { title: '4' });
      const value = evaluateValue(coerced('avg', 'title', 'Float'), bookings);
      const rule = {
        ...(coerced('avg', 'title', 'Float') as object),
        operator: 'equals',
        value,
      } as Condition;
      expect(check(rule, bookings)).toBe(true);
    });

    test('validate: a numeric kind', () => {
      expect(codes(coerced('sum', 'title', 'Float'))).toEqual([]);
      expect(codes(coerced('avg', 'title', 'String'))).toEqual([
        '$.coerceType aggregate_kind_mismatch',
      ]);
      expect(codes(coerced('sum', 'title', 'Nope'))).toEqual(['$.coerceType invalid_coerce_type']);
    });

    test('types: the coerceType is the kind; it must read what the item is declared as', () => {
      expect(inferValueType(coerced('sum', 'title', 'Float'), lens)).toEqual({
        kind: 'Float',
        isList: false,
        nullable: false,
      });
      expect(inferValueType(coerced('avg', 'points', 'Decimal'), lens)).toEqual({
        kind: 'Decimal',
        isList: false,
        nullable: true,
      });
      expect(inferValueType(coerced('sum', 'payload', 'Int'), lens).kind).toBe('Int');
      expect(() => inferValueType(coerced('sum', 'isFeatured', 'Float'), lens)).toThrow(
        "Boolean values can't be read as Float",
      );
      expect(
        describeValue(coerced('sum', 'isFeatured', 'Float'), lens).errors.map(
          (issue) => issue.code,
        ),
      ).toEqual(['coerce_kind_mismatch']);
    });
  });

  test('is a value, never a list item or a comparison', () => {
    expect(() => inferValueType([over('distinct', 'title')], lens)).toThrow(
      "a list's items are single values",
    );
    const distinctRule = {
      ...(over('distinct', 'title') as object),
      operator: Operator.equals,
      value: 1,
    } as never;
    expect(validateRule(distinctRule).errors.map((e) => e.code)).toEqual([
      'invalid_aggregate_mode',
    ]);
  });
});

// ─── coerceValue ────────────────────────────────────────────────────────────

describe('coerceValue', () => {
  const lastAsk = {
    field: 'storeQuoteRequestShoppers',
    aggregate: { mode: 'max', field: 'activatedAt' },
  } as ValueExpression;

  test('stamps a DateTime column so ISO strings read as dates', () => {
    const json = {
      storeQuoteRequestShoppers: [
        { activatedAt: '2026-01-02T00:00:00Z' },
        { activatedAt: '2026-03-04T00:00:00Z' },
      ],
    };
    expect(() => evaluateValue(lastAsk, json)).toThrow('must be a finite number or a valid date');
    const stamped = coerceValue(lastAsk, lens);
    expect(stamped).toEqual({ ...(lastAsk as object), coerceType: 'DateTime' } as ValueExpression);
    expect(evaluateValue(stamped, json)).toEqual(new Date('2026-03-04T00:00:00Z'));
    expect(inferValueType(stamped, lens)).toEqual(inferValueType(lastAsk, lens));
  });

  test('leaves other kinds, an explicit coercion, and what the lens cannot type alone', () => {
    for (const expr of [
      over('max', 'points'),
      over('distinct', 'title'),
      over('count'),
      { ...(over('max', 'title') as object), coerceType: 'Int' } as ValueExpression,
      over('max', 'nope'),
    ])
      expect(coerceValue(expr, lens)).toEqual(expr);
  });

  test('reaches aggregates inside if / else and lists, without mutating', () => {
    const expr = {
      if: { field: 'name', operator: Operator.exists },
      then: lastAsk,
      else: { list: [over('max', 'approvedAt'), new Date(0)], distinct: true },
    } as ValueExpression;
    const before = JSON.stringify(expr);
    const stamped = coerceValue(expr, lens) as unknown as {
      then: { coerceType?: string };
      else: { list: { coerceType?: string }[] };
    };
    expect(stamped.then.coerceType).toBe('DateTime');
    expect(stamped.else.list[0].coerceType).toBe('DateTime');
    expect(JSON.stringify(expr)).toBe(before);
    expect(() => coerceValue({} as never, lens)).toThrow('Invalid value expression');
  });
});
