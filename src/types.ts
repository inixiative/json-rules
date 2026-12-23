import type { FieldMapSet, LensFieldMap } from './fieldMap/types.ts';
import type { FuzzyConfig } from './fuzzy.ts';
import type { Lens, LensNarrowing } from './lens/types.ts';
import type { ArrayOperator, DateOperator, Operator } from './operator.ts';
import type { FieldKind, JsonListKind } from './operatorCatalog.ts';

type OperatorValues = typeof import('./operator.ts').Operator;
type ArrayOperatorValues = typeof import('./operator.ts').ArrayOperator;
type DateOperatorValues = typeof import('./operator.ts').DateOperator;

export type RuleScalar = string | number | boolean | null | undefined;

/** What an aggregate rule compares: a sum, an average, or the picked values (`pick`: the window's
 *  `aggregate.field` values, one for `take: 1`, a list otherwise; check() only). */
export type AggregateMode = 'sum' | 'avg' | 'pick';
/** What a value expression's aggregate computes: an aggregate rule's modes, plus `count`, the
 *  least / greatest item value and the distinct values. */
export type ValueAggregateMode = AggregateMode | 'count' | 'min' | 'max' | 'distinct';

export type RuleValue = RuleScalar | Date | RegExp | RuleValue[] | { [key: string]: RuleValue };
export type OrderedRuleValue = string | number | Date;

export type DateInputValue = string | number | Date;

// Where a value comes from: a literal, a path read (`$.` from the current element, `$$.` and
// up from enclosing scopes, bare from the root row), or a bound value — the caller's values. Every slot that reads a value takes this one shape: a
// comparison value, an offset, a unit amount, the evaluation's time zone.
type SourceSlots<TValue> = { value: TValue; path: string; bind: string; bindOptional: boolean };
type Never<K extends PropertyKey> = { [P in K]?: never };
export type ValueSourceOf<TValue> =
  | (Pick<SourceSlots<TValue>, 'value'> & Never<'path' | 'bind' | 'bindOptional'>)
  | (Pick<SourceSlots<TValue>, 'path'> & Never<'value' | 'bind' | 'bindOptional'>)
  | (Pick<SourceSlots<TValue>, 'bind'> &
      Partial<Pick<SourceSlots<TValue>, 'bindOptional'>> &
      Never<'value' | 'path'>);

// The same slot on the loose rule types; validateRule enforces exactly one. An unsupplied
// binding is a caller bug unless `bindOptional`, which reads an absent name as `null`.
export type ValueSourceFields<TValue> = Partial<SourceSlots<TValue>>;

// A unit amount: a literal number, or a value source that reads one.
export type Magnitude = number | ValueSourceOf<number>;

// --- Relative & calendar date expressions (v2.6.0) ---
// Positive magnitudes only; direction lives in the keyword.
// `TAmount` is `Magnitude` as authored, `number` once every amount is read.
export type RelativeUnits<TAmount = Magnitude> = {
  years?: TAmount;
  quarters?: TAmount;
  months?: TAmount;
  weeks?: TAmount;
  days?: TAmount;
  hours?: TAmount;
  minutes?: TAmount;
  seconds?: TAmount;
};
export type PeriodUnit =
  | 'year'
  | 'quarter'
  | 'month'
  | 'week'
  | 'isoWeek'
  | 'day'
  | 'hour'
  | 'minute'
  | 'second';

// Point expressions — resolve to a single instant.
export type RollingExpr<TAmount = Magnitude> =
  | { ago: RelativeUnits<TAmount> }
  | { ahead: RelativeUnits<TAmount> };
export type PeriodExpr = { this: PeriodUnit } | { last: PeriodUnit } | { next: PeriodUnit };
export type EdgeExpr = { start: PeriodExpr } | { end: PeriodExpr };

// A date expression is either a point (rolling/edge) or a range (period/rolling).
export type DateExpr<TAmount = Magnitude> = RollingExpr<TAmount> | PeriodExpr | EdgeExpr;

export type DateInputOrExpr = DateInputValue | DateExpr;

export type DateRuleValue =
  | DateInputValue
  | DateExpr
  | [DateInputOrExpr, DateInputOrExpr]
  | string[];

export type WeekStart = 'monday' | 'sunday';
// The anchoring timezone for naive datetimes: an IANA zone, or a `{ bind }` that reads one from
// the evaluation's `bindings`. ONE zone per evaluation; absolute instants
// never consult it.
export type TimeZoneConfig = string | ValueSourceOf<string>;
/** How a value the row doesn't carry reads: as NULL (the default, as a column does on the compiled
 *  rails), or as unknown, which fails every operator that doesn't hold on a missing value. */
export type Absent = 'null' | 'unknown';

/** Whether a rule may hold only on values the row carries. `'strict'` refuses every shape that can
 *  hold on a missing one. `'guardedExclusions'` also accepts a `notEquals` or `notIn` of strings,
 *  booleans or finite numbers on the row's own field, with a plain `exists` on that field beside it
 *  in the rule's outer `all`. */
export type Positive = false | 'strict' | 'guardedExclusions';

export type DateConfig = {
  now?: DateInputValue;
  timeZone?: TimeZoneConfig;
  weekStart?: WeekStart;
};

type ValueSource<TValue, TOffset = never> = ValueSourceOf<TValue> & { offset?: TOffset };

// A field rule's offset is added to the comparison value; a date rule's is a rolling shift
// (`{ ago }` / `{ ahead }`) anchored on the comparison value instead of now.
export type NumberOffset = ValueSourceOf<number>;
export type DateOffset = ValueSourceOf<RollingExpr>;
type NoValueSource = Never<keyof SourceSlots<unknown> | 'offset'>;
type RuleBase<TOperator extends Operator> = {
  field: string;
  operator: TOperator;
  error?: string;
  caseInsensitive?: boolean;
  fuzzy?: boolean | FuzzyConfig;
};
type DateRuleBase<TOperator extends DateOperator> = {
  field: string;
  dateOperator: TOperator;
  error?: string;
};

export type StrictEqualityRule<TValue = RuleValue> =
  | (RuleBase<OperatorValues['equals']> & ValueSource<TValue, NumberOffset>)
  | (RuleBase<OperatorValues['notEquals']> & ValueSource<TValue, NumberOffset>);

export type StrictOrderedComparisonRule =
  | (RuleBase<OperatorValues['lessThan']> & ValueSource<OrderedRuleValue, NumberOffset>)
  | (RuleBase<OperatorValues['lessThanEquals']> & ValueSource<OrderedRuleValue, NumberOffset>)
  | (RuleBase<OperatorValues['greaterThan']> & ValueSource<OrderedRuleValue, NumberOffset>)
  | (RuleBase<OperatorValues['greaterThanEquals']> & ValueSource<OrderedRuleValue, NumberOffset>);

export type StrictMembershipRule<TValue = RuleValue> =
  | (RuleBase<OperatorValues['in']> & ValueSource<TValue[]>)
  | (RuleBase<OperatorValues['notIn']> & ValueSource<TValue[]>);

export type StrictContainsRule<TValue = RuleValue> =
  | (RuleBase<OperatorValues['contains']> & ValueSource<TValue>)
  | (RuleBase<OperatorValues['notContains']> & ValueSource<TValue>);

export type StrictPatternRule =
  | (RuleBase<OperatorValues['matches']> & ValueSource<RegExp | string>)
  | (RuleBase<OperatorValues['notMatches']> & ValueSource<RegExp | string>);

export type StrictStringBoundaryRule =
  | (RuleBase<OperatorValues['startsWith']> & ValueSource<string>)
  | (RuleBase<OperatorValues['notStartsWith']> & ValueSource<string>)
  | (RuleBase<OperatorValues['endsWith']> & ValueSource<string>)
  | (RuleBase<OperatorValues['notEndsWith']> & ValueSource<string>);

export type StrictRangeRule =
  | (RuleBase<OperatorValues['between']> &
      ValueSource<[OrderedRuleValue, OrderedRuleValue], NumberOffset>)
  | (RuleBase<OperatorValues['notBetween']> &
      ValueSource<[OrderedRuleValue, OrderedRuleValue], NumberOffset>);

export type StrictPresenceRule =
  | (RuleBase<OperatorValues['isEmpty']> & NoValueSource)
  | (RuleBase<OperatorValues['notEmpty']> & NoValueSource)
  | (RuleBase<OperatorValues['exists']> & NoValueSource)
  | (RuleBase<OperatorValues['notExists']> & NoValueSource);

export type StrictRule<TValue = RuleValue> =
  | StrictEqualityRule<TValue>
  | StrictOrderedComparisonRule
  | StrictMembershipRule<TValue>
  | StrictContainsRule<TValue>
  | StrictPatternRule
  | StrictStringBoundaryRule
  | StrictRangeRule
  | StrictPresenceRule;

type ArrayRuleBase<TOperator extends ArrayOperator> = {
  field?: string;
  arrayOperator: TOperator;
  error?: string;
};

export type StrictArrayPredicateRule<TRuleValue = RuleValue, TDateValue = DateRuleValue> =
  | (ArrayRuleBase<ArrayOperatorValues['all']> & {
      condition: StrictCondition<TRuleValue, TDateValue>;
      count?: never;
    })
  | (ArrayRuleBase<ArrayOperatorValues['any']> & {
      condition: StrictCondition<TRuleValue, TDateValue>;
      count?: never;
    })
  | (ArrayRuleBase<ArrayOperatorValues['none']> & {
      condition: StrictCondition<TRuleValue, TDateValue>;
      count?: never;
    });

export type StrictArrayCountRule<TRuleValue = RuleValue, TDateValue = DateRuleValue> =
  | (ArrayRuleBase<ArrayOperatorValues['atLeast']> & {
      condition?: StrictCondition<TRuleValue, TDateValue>;
      count?: number;
    })
  | (ArrayRuleBase<ArrayOperatorValues['atMost']> & {
      condition?: StrictCondition<TRuleValue, TDateValue>;
      count?: number;
    })
  | (ArrayRuleBase<ArrayOperatorValues['exactly']> & {
      condition?: StrictCondition<TRuleValue, TDateValue>;
      count?: number;
    });

export type StrictArrayPresenceRule =
  | (ArrayRuleBase<ArrayOperatorValues['empty']> & {
      condition?: never;
      count?: never;
    })
  | (ArrayRuleBase<ArrayOperatorValues['notEmpty']> & {
      condition?: never;
      count?: never;
    });

export type StrictArrayRule<TRuleValue = RuleValue, TDateValue = DateRuleValue> =
  | StrictArrayPredicateRule<TRuleValue, TDateValue>
  | StrictArrayCountRule<TRuleValue, TDateValue>
  | StrictArrayPresenceRule;

export type StrictDateComparisonRule =
  | (DateRuleBase<DateOperatorValues['before']> & ValueSource<DateInputValue, DateOffset>)
  | (DateRuleBase<DateOperatorValues['after']> & ValueSource<DateInputValue, DateOffset>)
  | (DateRuleBase<DateOperatorValues['onOrBefore']> & ValueSource<DateInputValue, DateOffset>)
  | (DateRuleBase<DateOperatorValues['onOrAfter']> & ValueSource<DateInputValue, DateOffset>)
  | (DateRuleBase<DateOperatorValues['notBefore']> & ValueSource<DateInputValue, DateOffset>)
  | (DateRuleBase<DateOperatorValues['notAfter']> & ValueSource<DateInputValue, DateOffset>);

export type StrictDateRangeRule =
  | (DateRuleBase<DateOperatorValues['between']> &
      ValueSource<[DateInputValue, DateInputValue], DateOffset>)
  | (DateRuleBase<DateOperatorValues['notBetween']> &
      ValueSource<[DateInputValue, DateInputValue], DateOffset>);

export type StrictDateDayRule =
  | (DateRuleBase<DateOperatorValues['dayIn']> & ValueSource<string[]>)
  | (DateRuleBase<DateOperatorValues['dayNotIn']> & ValueSource<string[]>);

export type StrictDateRule = StrictDateComparisonRule | StrictDateRangeRule | StrictDateDayRule;

type AggregateRuleBase<
  TRuleValue = RuleValue,
  TDateValue = DateRuleValue,
  TMode extends AggregateMode = Exclude<AggregateMode, 'pick'>,
> = {
  field: string;
  aggregate: { mode: TMode; field?: string };
  condition?: StrictCondition<TRuleValue, TDateValue>;
  error?: string;
};

type AggregateSingleOperator =
  | OperatorValues['equals']
  | OperatorValues['notEquals']
  | OperatorValues['lessThan']
  | OperatorValues['lessThanEquals']
  | OperatorValues['greaterThan']
  | OperatorValues['greaterThanEquals'];

type AggregateRangeOperator = OperatorValues['between'] | OperatorValues['notBetween'];

type AggregatePresenceOperator = OperatorValues['exists'] | OperatorValues['notExists'];

export type StrictAggregateRule<TRuleValue = RuleValue, TDateValue = DateRuleValue> =
  | (AggregateRuleBase<TRuleValue, TDateValue> & {
      operator: AggregateSingleOperator;
    } & ValueSource<number>)
  | (AggregateRuleBase<TRuleValue, TDateValue> & {
      operator: AggregateRangeOperator;
    } & ValueSource<[number, number]>)
  | (AggregateRuleBase<TRuleValue, TDateValue> & { operator: AggregatePresenceOperator })
  | StrictPickRule<TRuleValue, TDateValue>;

type PickMembershipOperator = OperatorValues['in'] | OperatorValues['notIn'];
type PickContainsOperator = OperatorValues['contains'] | OperatorValues['notContains'];

/** A `pick` aggregate rule: the picked value compared as a field holding it is — one value for
 *  `take: 1`, a list otherwise (which `contains` / `notContains` test for a member). */
export type StrictPickRule<TRuleValue = RuleValue, TDateValue = DateRuleValue> = WindowFields &
  AggregateRuleBase<TRuleValue, TDateValue, 'pick'> & {
    coerceType?: FieldKind;
    caseInsensitive?: boolean;
    fuzzy?: boolean | FuzzyConfig;
  } & (
    | ({ operator: AggregateSingleOperator } & ValueSource<OrderedRuleValue | boolean | null>)
    | ({ operator: AggregateRangeOperator } & ValueSource<[OrderedRuleValue, OrderedRuleValue]>)
    | ({ operator: PickMembershipOperator } & ValueSource<TRuleValue[]>)
    | ({ operator: PickContainsOperator } & ValueSource<TRuleValue>)
    | { operator: AggregatePresenceOperator }
  );

// --- Windowing selector (v2.6.0) ---
// Ordered selection on array/aggregate rules. Pipeline: order → skip → take.
export type SortDir = 'asc' | 'desc';
export type OrderBy = { field: string; dir: SortDir }[];
export type WindowFields = {
  filter?: Condition;
  orderBy?: OrderBy;
  take?: number;
  skip?: number;
};

export type AggregateRule<TRuleValue = RuleValue, TDateValue = DateRuleValue> = WindowFields & {
  field: string;
  aggregate: { mode: AggregateMode; field?: string };
  condition?: Condition<TRuleValue, TDateValue>;
  operator: Operator;
  error?: string;
  // A numeric kind each item is parsed as before it is added ('3' → 3); without it items are
  // numbers as stored. Under `pick`, any kind each picked value is read as.
  coerceType?: FieldKind;
  // Under `pick`, as on a field rule: how the picked value's text compares.
  caseInsensitive?: boolean;
  fuzzy?: boolean | FuzzyConfig;
} & ValueSourceFields<RuleValue>;

export type Rule<TValue = RuleValue> = ValueSourceFields<TValue> & {
  field: string;
  operator: Operator;
  offset?: NumberOffset;
  error?: string;
  caseInsensitive?: boolean;
  fuzzy?: boolean | FuzzyConfig;
  // Declared kind both sides coerce to before comparing — never inferred from the
  // values. Stamp mechanically from a lens via coerceRule(). A list (`'String[]'`) says what a
  // Json column holds, each member read as that kind; a value that isn't a list reads as null.
  coerceType?: FieldKind | JsonListKind;
};

export type ArrayRule<TRuleValue = RuleValue, TDateValue = DateRuleValue> = WindowFields & {
  field?: string;
  arrayOperator: ArrayOperator;
  condition?: Condition<TRuleValue, TDateValue>;
  count?: number;
  error?: string;
};

export type DateRule<TValue = DateRuleValue> = ValueSourceFields<TValue> & {
  field: string;
  dateOperator: DateOperator;
  offset?: DateOffset;
  error?: string;
};

export type All<TRuleValue = RuleValue, TDateValue = DateRuleValue> = {
  all: Condition<TRuleValue, TDateValue>[];
  error?: string;
};

export type Any<TRuleValue = RuleValue, TDateValue = DateRuleValue> = {
  any: Condition<TRuleValue, TDateValue>[];
  error?: string;
};

export type IfThenElse<TRuleValue = RuleValue, TDateValue = DateRuleValue> = {
  if: Condition<TRuleValue, TDateValue>;
  then: Condition<TRuleValue, TDateValue>;
  else?: Condition<TRuleValue, TDateValue>;
  error?: string;
};

export type Condition<TRuleValue = RuleValue, TDateValue = DateRuleValue> =
  | Rule<TRuleValue>
  | AggregateRule<TRuleValue, TDateValue>
  | ArrayRule<TRuleValue, TDateValue>
  | DateRule<TDateValue>
  | All<TRuleValue, TDateValue>
  | Any<TRuleValue, TDateValue>
  | IfThenElse<TRuleValue, TDateValue>
  | boolean;

export type StrictAll<TRuleValue = RuleValue, TDateValue = DateRuleValue> = {
  all: StrictCondition<TRuleValue, TDateValue>[];
  error?: string;
};

export type StrictAny<TRuleValue = RuleValue, TDateValue = DateRuleValue> = {
  any: StrictCondition<TRuleValue, TDateValue>[];
  error?: string;
};

export type StrictIfThenElse<TRuleValue = RuleValue, TDateValue = DateRuleValue> = {
  if: StrictCondition<TRuleValue, TDateValue>;
  then: StrictCondition<TRuleValue, TDateValue>;
  else?: StrictCondition<TRuleValue, TDateValue>;
  error?: string;
};

export type StrictCondition<TRuleValue = RuleValue, TDateValue = DateRuleValue> =
  | StrictRule<TRuleValue>
  | StrictAggregateRule<TRuleValue, TDateValue>
  | StrictArrayRule<TRuleValue, TDateValue>
  | StrictDateRule
  | StrictAll<TRuleValue, TDateValue>
  | StrictAny<TRuleValue, TDateValue>
  | StrictIfThenElse<TRuleValue, TDateValue>
  | boolean;

/** A row as a rule reads it: a record of fields. */
export type Row = Record<string, unknown>;

/** What both compilers take: the schema (a LensFieldMap, or a FieldMapSet with `mapName`), the
 *  model the rule reads, and the clock. `lens` compiles the
 *  rule under a lens instead — narrowed (`narrowRule`), against the base lens's maps, map and
 *  model — and can't be passed with `map` / `mapName` / `model`. */
export type CompileOptions = {
  map?: LensFieldMap | FieldMapSet;
  mapName?: string;
  model?: string;
  lens?: Lens | LensNarrowing;
} & DateConfig;

/** What check() evaluates: one row, or a root array of them. */
export type CheckData = Row | unknown[];

// --- Value expressions (3.19.0) ---
// What a value is computed from, in the grammar a rule already has: a value source, an aggregate
// rule without its comparison (the aggregate itself is the value), if / then / else picking a
// value, and a list of values.

/** An aggregate rule's shape without `operator` and value: the aggregate is the value. */
export type AggregateValue<TRuleValue = RuleValue, TDateValue = DateRuleValue> = WindowFields & {
  field: string;
  aggregate: { mode: ValueAggregateMode; field?: string };
  condition?: Condition<TRuleValue, TDateValue>;
  /** `distinct` / `min` / `max` / `pick`: read each value as this kind first (`'10'` as 10, an ISO
   *  string as a date, `Decimal('1')` as 1). Without it values compare as stored, kind by kind. */
  coerceType?: FieldKind;
  /** `distinct` over strings: `'Acme'` and `'acme'` are one value (the first seen is kept).
   *  Defaults to the engine's `jsonRules.string.caseInsensitive`. */
  caseInsensitive?: boolean;
  operator?: never;
  value?: never;
  path?: never;
  bind?: never;
};

/** First match as if / else: `then` when `if` holds, else `else` — null when there is none (in a
 *  list, nothing). */
export type IfThenElseValue = {
  if: Condition;
  then: ValueExpression;
  else?: ValueExpression;
};

/** One case of a categorization: `then` is its value when `if` holds. */
export type Category = {
  if: Condition;
  then: ValueExpression;
};

/** Cases checked in order against one row (`categorize`). `first` (the default) takes the first
 *  case that holds; `all` takes every one that holds, in order. `default` is the value when none
 *  holds. */
export type Categorization = {
  cases: Category[];
  match?: CategorizationMatch;
  default?: ValueExpression;
};

/** How a categorization picks its cases: the first that holds, or every one that holds. */
export type CategorizationMatch = 'first' | 'all';

/** Experimental. A list of values, each item evaluated in turn; an `if` with no `else` that does not
 *  hold adds nothing — match-all, for a multiselect. Items are single values, not lists. A bare
 *  array keeps every item; `{ list, distinct: true }` keeps the first of equal items. */
export type ListValue = ValueExpression[] | { list: ValueExpression[]; distinct?: boolean };

/** A scalar written as itself, as a stored value is: `5`, `'gold'`, `true`, `null`, a Date. */
export type BareLiteral = string | number | boolean | bigint | Date | null;

/** A literal read as a kind, with the field rule's own key: `{ value: '2027-01-01', coerceType:
 *  'DateTime' }` evaluates to a Date. Its kind is stamped by whoever knows it (the editor, from
 *  the caller's target); json-rules never guesses it. */
export type CoercedLiteral = { value: RuleValue; coerceType: FieldKind } & Never<
  'path' | 'bind' | 'bindOptional'
>;

/** An offset on a value source in a value expression: a rolling date shift or a number. */
export type ValueOffset = DateOffset | NumberOffset;

/** A value computed from a row: a literal (bare, `{ value }` — an object literal needs the
 *  wrapper — or a `CoercedLiteral`), a date expression (`{ ahead }`, `{ ago }`, `{ next }`,
 *  `{ start }`, `{ end }`), a path read (`{ path }`), a binding (`{ bind }`) — each source
 *  optionally shifted by `offset` — an aggregate over a relation's rows, if / then / else, or a
 *  list. */
export type ValueExpression =
  | BareLiteral
  | DateExpr
  | (ValueSourceOf<RuleValue> & { offset?: ValueOffset })
  | (CoercedLiteral & { offset?: ValueOffset })
  | AggregateValue
  | IfThenElseValue
  | ListValue;

/** What a value expression returns: its kind (null when it can only be null), whether it is a
 *  list, and whether it can be null. */
export type ValueType = { kind: FieldKind | null; isList: boolean; nullable: boolean };
