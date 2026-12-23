import { JSON_VALUE_TYPES, type JsonTypeName, type JsonValueType } from '@inixiative/field-map';
import { unknownOperator } from './errors';
import { ArrayOperator, DateOperator, Operator } from './operator';
import type { AggregateMode, CategorizationMatch, Positive, ValueAggregateMode } from './types';

export const FieldKind = {
  String: 'String',
  Boolean: 'Boolean',
  Int: 'Int',
  BigInt: 'BigInt',
  Float: 'Float',
  Decimal: 'Decimal',
  DateTime: 'DateTime',
  Json: 'Json',
  Bytes: 'Bytes',
  Enum: 'Enum',
} as const;

export type FieldKind = (typeof FieldKind)[keyof typeof FieldKind];

export const NUMERIC_KINDS: readonly FieldKind[] = ['Int', 'Float', 'Decimal', 'BigInt'];
export const isNumericKind = (kind: string | null | undefined): boolean =>
  kind != null && NUMERIC_KINDS.includes(kind as FieldKind);
const ORDERABLE_KINDS: readonly FieldKind[] = ['String', ...NUMERIC_KINDS, 'DateTime'];
const STRINGY_KINDS: readonly FieldKind[] = ['String'];
const EQUATABLE_KINDS: readonly FieldKind[] = [
  'String',
  'Boolean',
  'Int',
  'BigInt',
  'Float',
  'Decimal',
  'DateTime',
  'Enum',
];
export const ALL_KINDS: readonly FieldKind[] = Object.values(FieldKind);
// Any column can be nullable — nullability is a per-field property, not a per-kind one.
// isEmpty/notEmpty ("null or empty string") are therefore valid on every kind; the
// SQL/Prisma compilers emit meaningful `IS NULL OR = ''` for any nullable column.
const NULLABLE_KINDS: readonly FieldKind[] = ALL_KINDS;

export const RuleTarget = {
  check: 'check',
  toPrisma: 'toPrisma',
  toSql: 'toSql',
} as const;

export type RuleTarget = (typeof RuleTarget)[keyof typeof RuleTarget];

/** Whether a name is a FieldKind (own-property: `toString` is not). */
export const isFieldKind = (name: unknown): name is FieldKind =>
  typeof name === 'string' && Object.hasOwn(FieldKind, name);

/** A list of one kind of plain value, as a Json column holds one: `String[]`. */
export type ListKind = Extract<JsonTypeName, `${string}[]`>;

const LIST_KINDS: readonly string[] = JSON_VALUE_TYPES.map((type) => `${type}[]`);

export const isListKind = (name: unknown): name is ListKind => LIST_KINDS.includes(name as string);

/** Whether a name is a type a value in JSON has: `Int`, or `Int[]`. */
export const isJsonTypeName = (name: unknown): name is JsonTypeName =>
  isListKind(name) || JSON_VALUE_TYPES.includes(name as JsonValueType);

/** The kind a `coerceType` reads each value as: a list's is its members'. */
export const memberKind = (coerceType: FieldKind | ListKind | undefined): FieldKind | undefined =>
  isListKind(coerceType) ? (coerceType.slice(0, -2) as JsonValueType) : coerceType;

export const ALL_TARGETS: readonly RuleTarget[] = ['check', 'toPrisma', 'toSql'];
const NON_SQL_TARGETS: readonly RuleTarget[] = ['check', 'toPrisma'];
const NON_PRISMA_TARGETS: readonly RuleTarget[] = ['check', 'toSql'];

export const ValueShape = {
  none: 'none',
  scalar: 'scalar',
  ordered: 'ordered',
  array: 'array',
  string: 'string',
  pattern: 'pattern',
  range: 'range',
  dateValue: 'dateValue',
  dateRange: 'dateRange',
  dateWindow: 'dateWindow',
  dayList: 'dayList',
  count: 'count',
  predicate: 'predicate',
} as const;

export type ValueShape = (typeof ValueShape)[keyof typeof ValueShape];

/** How an ordered operator compares its field with its one operand (a count, its matches). */
export type Comparator = 'lt' | 'lte' | 'gt' | 'gte' | 'equals';

export type CatalogEntry = {
  kinds: readonly FieldKind[];
  targets: readonly RuleTarget[];
  valueShape: ValueShape;
  acceptsExpr?: boolean;
  comparator?: Comparator;
  /** The positive operator this one negates: its exact complement, keeping NULL fields. */
  negates?: string;
};

export const FIELD_OPERATOR_CATALOG: Record<Operator, CatalogEntry> = {
  [Operator.equals]: { kinds: EQUATABLE_KINDS, targets: ALL_TARGETS, valueShape: 'scalar' },
  [Operator.notEquals]: {
    negates: Operator.equals,
    kinds: EQUATABLE_KINDS,
    targets: ALL_TARGETS,
    valueShape: 'scalar',
  },
  [Operator.lessThan]: {
    kinds: ORDERABLE_KINDS,
    targets: ALL_TARGETS,
    valueShape: 'ordered',
    comparator: 'lt',
  },
  [Operator.lessThanEquals]: {
    kinds: ORDERABLE_KINDS,
    targets: ALL_TARGETS,
    valueShape: 'ordered',
    comparator: 'lte',
  },
  [Operator.greaterThan]: {
    kinds: ORDERABLE_KINDS,
    targets: ALL_TARGETS,
    valueShape: 'ordered',
    comparator: 'gt',
  },
  [Operator.greaterThanEquals]: {
    kinds: ORDERABLE_KINDS,
    targets: ALL_TARGETS,
    valueShape: 'ordered',
    comparator: 'gte',
  },
  [Operator.in]: { kinds: EQUATABLE_KINDS, targets: ALL_TARGETS, valueShape: 'array' },
  [Operator.notIn]: {
    negates: Operator.in,
    kinds: EQUATABLE_KINDS,
    targets: ALL_TARGETS,
    valueShape: 'array',
  },
  [Operator.contains]: { kinds: STRINGY_KINDS, targets: ALL_TARGETS, valueShape: 'string' },
  [Operator.notContains]: {
    negates: Operator.contains,
    kinds: STRINGY_KINDS,
    targets: ALL_TARGETS,
    valueShape: 'string',
  },
  [Operator.startsWith]: { kinds: STRINGY_KINDS, targets: ALL_TARGETS, valueShape: 'string' },
  [Operator.notStartsWith]: {
    negates: Operator.startsWith,
    kinds: STRINGY_KINDS,
    targets: ALL_TARGETS,
    valueShape: 'string',
  },
  [Operator.endsWith]: { kinds: STRINGY_KINDS, targets: ALL_TARGETS, valueShape: 'string' },
  [Operator.notEndsWith]: {
    negates: Operator.endsWith,
    kinds: STRINGY_KINDS,
    targets: ALL_TARGETS,
    valueShape: 'string',
  },
  [Operator.matches]: { kinds: STRINGY_KINDS, targets: NON_PRISMA_TARGETS, valueShape: 'pattern' },
  [Operator.notMatches]: {
    negates: Operator.matches,
    kinds: STRINGY_KINDS,
    targets: NON_PRISMA_TARGETS,
    valueShape: 'pattern',
  },
  [Operator.between]: { kinds: ORDERABLE_KINDS, targets: ALL_TARGETS, valueShape: 'range' },
  [Operator.notBetween]: {
    negates: Operator.between,
    kinds: ORDERABLE_KINDS,
    targets: ALL_TARGETS,
    valueShape: 'range',
  },
  [Operator.isEmpty]: { kinds: NULLABLE_KINDS, targets: ALL_TARGETS, valueShape: 'none' },
  [Operator.notEmpty]: { kinds: NULLABLE_KINDS, targets: ALL_TARGETS, valueShape: 'none' },
  [Operator.exists]: { kinds: ALL_KINDS, targets: ALL_TARGETS, valueShape: 'none' },
  [Operator.notExists]: { kinds: ALL_KINDS, targets: ALL_TARGETS, valueShape: 'none' },
};

export const DATE_OPERATOR_CATALOG: Record<DateOperator, CatalogEntry> = {
  [DateOperator.before]: {
    kinds: ['DateTime'],
    targets: ALL_TARGETS,
    valueShape: 'dateValue',
    acceptsExpr: true,
    comparator: 'lt',
  },
  [DateOperator.after]: {
    kinds: ['DateTime'],
    targets: ALL_TARGETS,
    valueShape: 'dateValue',
    acceptsExpr: true,
    comparator: 'gt',
  },
  [DateOperator.onOrBefore]: {
    kinds: ['DateTime'],
    targets: ALL_TARGETS,
    valueShape: 'dateValue',
    acceptsExpr: true,
    comparator: 'lte',
  },
  [DateOperator.onOrAfter]: {
    kinds: ['DateTime'],
    targets: ALL_TARGETS,
    valueShape: 'dateValue',
    acceptsExpr: true,
    comparator: 'gte',
  },
  [DateOperator.notBefore]: {
    negates: DateOperator.before,
    kinds: ['DateTime'],
    targets: ALL_TARGETS,
    valueShape: 'dateValue',
    acceptsExpr: true,
    comparator: 'gte',
  },
  [DateOperator.notAfter]: {
    negates: DateOperator.after,
    kinds: ['DateTime'],
    targets: ALL_TARGETS,
    valueShape: 'dateValue',
    acceptsExpr: true,
    comparator: 'lte',
  },
  [DateOperator.within]: {
    kinds: ['DateTime'],
    targets: ALL_TARGETS,
    valueShape: 'dateWindow',
    acceptsExpr: true,
  },
  [DateOperator.notWithin]: {
    negates: DateOperator.within,
    kinds: ['DateTime'],
    targets: ALL_TARGETS,
    valueShape: 'dateWindow',
    acceptsExpr: true,
  },
  [DateOperator.between]: {
    kinds: ['DateTime'],
    targets: ALL_TARGETS,
    valueShape: 'dateRange',
    acceptsExpr: true,
  },
  [DateOperator.notBetween]: {
    negates: DateOperator.between,
    kinds: ['DateTime'],
    targets: ALL_TARGETS,
    valueShape: 'dateRange',
    acceptsExpr: true,
  },
  [DateOperator.dayIn]: {
    kinds: ['DateTime'],
    targets: NON_PRISMA_TARGETS,
    valueShape: 'dayList',
    acceptsExpr: false,
  },
  [DateOperator.dayNotIn]: {
    negates: DateOperator.dayIn,
    kinds: ['DateTime'],
    targets: NON_PRISMA_TARGETS,
    valueShape: 'dayList',
    acceptsExpr: false,
  },
};

type ArrayCatalogEntry = {
  targets: readonly RuleTarget[];
  valueShape: ValueShape;
  comparator?: Comparator;
  /** Whether it can hold on a relation (or list) with no rows: `all` and `none` vacuously,
   *  `empty`, and a count of 0. A join that keeps only parents with a row can't read it. */
  holdsOnNoRows: boolean;
};

export const ARRAY_OPERATOR_CATALOG: Record<ArrayOperator, ArrayCatalogEntry> = {
  [ArrayOperator.all]: { targets: NON_SQL_TARGETS, valueShape: 'predicate', holdsOnNoRows: true },
  [ArrayOperator.any]: { targets: NON_SQL_TARGETS, valueShape: 'predicate', holdsOnNoRows: false },
  [ArrayOperator.none]: { targets: NON_SQL_TARGETS, valueShape: 'predicate', holdsOnNoRows: true },
  [ArrayOperator.atLeast]: {
    targets: NON_SQL_TARGETS,
    valueShape: 'count',
    comparator: 'gte',
    holdsOnNoRows: true,
  },
  [ArrayOperator.atMost]: {
    targets: NON_SQL_TARGETS,
    valueShape: 'count',
    comparator: 'lte',
    holdsOnNoRows: true,
  },
  [ArrayOperator.exactly]: {
    targets: NON_SQL_TARGETS,
    valueShape: 'count',
    comparator: 'equals',
    holdsOnNoRows: true,
  },
  [ArrayOperator.empty]: { targets: ALL_TARGETS, valueShape: 'none', holdsOnNoRows: true },
  [ArrayOperator.notEmpty]: { targets: ALL_TARGETS, valueShape: 'none', holdsOnNoRows: false },
};

/** Which catalog an operator belongs to — `between` is both a field and a date operator. */
export type OperatorFamily = 'field' | 'date' | 'array';

const CATALOGS: Record<OperatorFamily, Record<string, CatalogEntry | ArrayCatalogEntry>> = {
  field: FIELD_OPERATOR_CATALOG,
  date: DATE_OPERATOR_CATALOG,
  array: ARRAY_OPERATOR_CATALOG,
};

/** An operator's catalog entry within its family; undefined when the family doesn't have it. */
export const catalogEntry = (
  operator: string,
  family: OperatorFamily,
): CatalogEntry | ArrayCatalogEntry | undefined =>
  Object.hasOwn(CATALOGS[family], operator) ? CATALOGS[family][operator] : undefined;

/** A field or date leaf's catalog entry: its operator read in its family. */
export const leafCatalogEntry = (node: {
  operator?: unknown;
  dateOperator?: unknown;
}): CatalogEntry | undefined => {
  if (typeof node.operator === 'string') {
    return catalogEntry(node.operator, 'field') as CatalogEntry | undefined;
  }
  if (typeof node.dateOperator === 'string') {
    return catalogEntry(node.dateOperator, 'date') as CatalogEntry | undefined;
  }
  return undefined;
};

/** How an operator compares its field with one operand; undefined when it doesn't. */
export const comparatorOf = (operator: string, family: OperatorFamily): Comparator | undefined =>
  catalogEntry(operator, family)?.comparator;

/** The operand an operator takes in its family (`between` is a field and a date operator).
 *  Throws on an operator the family doesn't have. */
export const getValueShape = (operator: string, family: OperatorFamily): ValueShape => {
  const entry = catalogEntry(operator, family);
  if (!entry) throw unknownOperator(operator, family);
  return entry.valueShape;
};

export const isOperatorSupportedForTarget = (
  operator: string,
  family: OperatorFamily,
  target: RuleTarget,
): boolean => catalogEntry(operator, family)?.targets.includes(target) ?? false;

/** The field and date operators a field kind takes, narrowed to one target when given. */
export const getOperatorsForKind = (
  kind: FieldKind,
  target?: RuleTarget,
  options: { positive?: Positive } = {},
): { field: Operator[]; date: DateOperator[] } => {
  const offered = (
    op: string,
    entry: { kinds: readonly FieldKind[]; targets: readonly RuleTarget[] },
  ) =>
    entry.kinds.includes(kind) &&
    (!target || entry.targets.includes(target)) &&
    (!options.positive ||
      !HOLDS_ON_ABSENT_OPERATORS.includes(op) ||
      (options.positive === 'guardedExclusions' && EXCLUSION_OPERATORS.includes(op)));
  const field = (Object.keys(FIELD_OPERATOR_CATALOG) as Operator[]).filter((op) =>
    offered(op, FIELD_OPERATOR_CATALOG[op]),
  );
  const date = (Object.keys(DATE_OPERATOR_CATALOG) as DateOperator[]).filter((op) =>
    offered(op, DATE_OPERATOR_CATALOG[op]),
  );
  return { field, date };
};

/** The array operators, narrowed to one target when given. */
export const getArrayOperators = (target?: RuleTarget): ArrayOperator[] => {
  return (Object.keys(ARRAY_OPERATOR_CATALOG) as ArrayOperator[]).filter((op) => {
    if (!target) return true;
    return ARRAY_OPERATOR_CATALOG[op].targets.includes(target);
  });
};

// --- Operator sets ---------------------------------------------------------------------------
// Every set of operators the rails and validation branch on, defined here once. Sets that
// follow from an entry's value shape are derived; the rest are listed.

const OPERATOR_ENTRIES: readonly [string, CatalogEntry][] = [
  ...Object.entries(FIELD_OPERATOR_CATALOG),
  ...Object.entries(DATE_OPERATOR_CATALOG),
];
const withShape = (...shapes: ValueShape[]): readonly string[] =>
  OPERATOR_ENTRIES.flatMap(([operator, entry]) =>
    shapes.includes(entry.valueShape) ? [operator] : [],
  );

/** Operators that read no comparison value. */
export const NO_VALUE_OPERATORS = withShape('none');
/** Field comparisons with an order: `<`, `<=`, `>`, `>=`. */
export const ORDERED_OPERATORS = withShape('ordered');
/** A window expression (`within`), not a pair. */
export const WINDOW_OPERATORS = withShape('dateWindow');
/** Operators that compare against two ends. */
export const RANGE_OPERATORS = withShape('range', 'dateRange', 'dateWindow');
/** Operators a null operand leaves with nothing to compare against — unlike `equals` /
 *  `notEquals`, where null is the is-null sentinel. */
export const OPERAND_OPERATORS = withShape('ordered', 'string', 'pattern', 'array');
/** Containment — of a substring, or of a list's member: `contains` / `notContains`. */
export const CONTAINS_OPERATORS: readonly string[] = [Operator.contains, Operator.notContains];
/** The field operators `toWhereSql` writes: equality, membership and existence. */
export const WHERE_SQL_OPERATORS: readonly Operator[] = [
  Operator.equals,
  Operator.notEquals,
  Operator.in,
  Operator.notIn,
  Operator.exists,
  Operator.notExists,
];
/** What an aggregate rule asks of the number it computes — equality, order, ranges, and whether
 *  there is one (an average over no values is NULL); every target compiles all of them. */
export const AGGREGATE_OPERATORS = [
  ...withShape('scalar', 'ordered', 'range'),
  Operator.exists,
  Operator.notExists,
] as readonly Operator[];

/** The kinds `min` / `max` order: numbers and dates. A string column orders through `coerceType`,
 *  never by character code. */
export const ORDERED_VALUE_KINDS: readonly FieldKind[] = [...NUMERIC_KINDS, 'DateTime'];

/** The kinds `distinct` lists: strings, enums, dates, booleans and numbers — each compared as
 *  stored, so `1` and `Decimal('1')` stay two values unless `coerceType` reads them as one. */
export const DISTINCT_VALUE_KINDS: readonly FieldKind[] = [
  'String',
  'Enum',
  'DateTime',
  'Boolean',
  ...NUMERIC_KINDS,
];

/** What an aggregate computes over its items, and what it gives back: a number, a count, one of
 *  the items' own values (the least or greatest; null over no items), the list of their distinct
 *  values, or the picked values (`pick`: the window's values in its order, one for `take: 1` and
 *  null over no items, else a list, `[]` over none). `comparable` modes are the ones an aggregate
 *  rule compares; the rest are value expressions only (`evaluateValue`), evaluated in memory.
 *  `compiled` comparable modes compile on `toSql` / `toPrisma` too; an aggregate rule in any other
 *  is check() only, and `validateRule` refuses it for a compiler. `nullOverNoValues` modes give
 *  no value over no items (`avg`, `min` / `max`, and `pick` when it picks one: `isNullOverNoValues`
 *  reads it off a node), where `sum` and `count` give 0 and a list is empty. `kinds` are the kinds
 *  of value each mode reads, as read (after any `coerceType`); `nonPrismaKinds` are stored-only
 *  kinds (`Json` for `sum` / `avg`) that `check()`, `evaluateValue` and `toSql` read without
 *  coercion, but Prisma cannot group-aggregate (excluded when `{ compiled: true }`). */
export const AGGREGATE_MODE_CATALOG: Record<
  ValueAggregateMode,
  {
    result: 'number' | 'count' | 'element' | 'list' | 'pick';
    comparable: boolean;
    compiled: boolean;
    nullOverNoValues: boolean;
    kinds: readonly FieldKind[];
    /** Stored-only kinds read by `check()`, `evaluateValue` and `toSql`, refused by `toPrisma`. */
    nonPrismaKinds?: readonly FieldKind[];
  }
> = {
  sum: {
    result: 'number',
    comparable: true,
    compiled: true,
    nullOverNoValues: false,
    kinds: NUMERIC_KINDS,
    nonPrismaKinds: ['Json'],
  },
  avg: {
    result: 'number',
    comparable: true,
    compiled: true,
    nullOverNoValues: true,
    kinds: NUMERIC_KINDS,
    nonPrismaKinds: ['Json'],
  },
  count: {
    result: 'count',
    comparable: false,
    compiled: false,
    nullOverNoValues: false,
    kinds: ALL_KINDS,
  },
  min: {
    result: 'element',
    comparable: false,
    compiled: false,
    nullOverNoValues: true,
    kinds: ORDERED_VALUE_KINDS,
  },
  max: {
    result: 'element',
    comparable: false,
    compiled: false,
    nullOverNoValues: true,
    kinds: ORDERED_VALUE_KINDS,
  },
  distinct: {
    result: 'list',
    comparable: false,
    compiled: false,
    nullOverNoValues: false,
    kinds: DISTINCT_VALUE_KINDS,
  },
  pick: {
    result: 'pick',
    comparable: true,
    compiled: false,
    nullOverNoValues: true,
    kinds: ALL_KINDS,
  },
};

/** The aggregate modes that read values of `kind`; `{ comparable: true }` keeps the ones an
 *  aggregate rule compares, `{ compiled: true }` the ones that compile on both SQL and Prisma
 *  (excluding `nonPrismaKinds` such as `Json` for `sum` / `avg`). */
export const aggregateModesForKind = (
  kind: FieldKind,
  options: { comparable?: boolean; compiled?: boolean } = {},
): ValueAggregateMode[] =>
  (Object.keys(AGGREGATE_MODE_CATALOG) as ValueAggregateMode[]).filter((mode) => {
    const entry = AGGREGATE_MODE_CATALOG[mode];
    const readsKind = options.compiled
      ? entry.compiled && entry.kinds.includes(kind)
      : entry.kinds.includes(kind) || entry.nonPrismaKinds?.includes(kind) === true;
    return readsKind && (!options.comparable || entry.comparable);
  });

/** Whether an aggregate rule in `mode` compiles on `toSql` / `toPrisma` (`sum`, `avg`). */
export const isCompiledAggregateMode = (mode: unknown): boolean =>
  isValueAggregateMode(mode) && AGGREGATE_MODE_CATALOG[mode].compiled;

/** Whether `mode` adds numeric values (`sum`, `avg`). */
export const isNumericAggregateMode = (mode: unknown): mode is 'sum' | 'avg' =>
  isValueAggregateMode(mode) && AGGREGATE_MODE_CATALOG[mode].result === 'number';

/** The modes an aggregate rule compares (`sum`, `avg`, `pick`). */
export const AGGREGATE_MODES = Object.keys(AGGREGATE_MODE_CATALOG).filter(
  (mode) => AGGREGATE_MODE_CATALOG[mode as ValueAggregateMode].comparable,
) as readonly AggregateMode[];

/** Every mode a value expression's aggregate takes. */
export const VALUE_AGGREGATE_MODES = Object.keys(
  AGGREGATE_MODE_CATALOG,
) as readonly ValueAggregateMode[];

/** Whether a name is a value expression's aggregate mode (own-property: `toString` is not). */
export const isValueAggregateMode = (mode: unknown): mode is ValueAggregateMode =>
  typeof mode === 'string' && Object.hasOwn(AGGREGATE_MODE_CATALOG, mode);

/** The modes that give back their items' own values, read through `coerceType` (`min`, `max`,
 *  `distinct`, `pick`): the ones whose result is not a number they compute. */
export const VALUE_READING_AGGREGATE_MODES = VALUE_AGGREGATE_MODES.filter(
  (mode) => !['number', 'count'].includes(AGGREGATE_MODE_CATALOG[mode].result),
);

/** Equality with one value: `equals` / `notEquals`. */
export const EQUALITY_OPERATORS = withShape('scalar');
/** Membership in a list: `in` / `notIn`. */
export const SET_OPERATORS = withShape('array');
/** What a list of plain values answers: the whole list compared, a member looked for, or whether it
 *  holds anything. It has no order, no prefix and no pattern. */
export const LIST_OPERATORS: readonly string[] = [
  ...EQUALITY_OPERATORS,
  ...SET_OPERATORS,
  ...CONTAINS_OPERATORS,
  ...NO_VALUE_OPERATORS,
];
/** Whether an array rule holds over an empty array (one shared definition across check/simplify/toPrisma). */
export const holdsForEmpty = (rule: { arrayOperator: ArrayOperator; count?: unknown }): boolean => {
  const entry = catalogEntry(rule.arrayOperator, 'array') as ArrayCatalogEntry | undefined;
  if (!entry?.holdsOnNoRows) return false;
  if (entry.valueShape !== 'count') return true;
  switch (rule.arrayOperator) {
    case ArrayOperator.atMost:
      return typeof rule.count === 'number' && rule.count >= 0;
    case ArrayOperator.atLeast:
      return typeof rule.count === 'number' && rule.count <= 0;
    case ArrayOperator.exactly:
      return rule.count === 0;
    default:
      return false;
  }
};

/** What a `pick` rule asks of the value it picks, as a field holding it is asked: the aggregate
 *  comparisons, membership and containment. */
const PICK_OPERATORS = [
  ...AGGREGATE_OPERATORS,
  ...SET_OPERATORS,
  ...CONTAINS_OPERATORS,
] as readonly Operator[];

/** The comparisons an aggregate rule takes — in `mode` when given (`pick` takes more; a list
 *  pick, any `take` but 1, only whether the picked values hold a member: `{ list: true }`).
 *  `sum` / `avg` compile all of them on every target. */
export const getAggregateOperators = (
  mode?: AggregateMode,
  options: { list?: boolean } = {},
): readonly Operator[] => {
  if (mode !== 'pick') return AGGREGATE_OPERATORS;
  return options.list ? (CONTAINS_OPERATORS as readonly Operator[]) : PICK_OPERATORS;
};
/** Exact equality and membership: what a column answers by value, case-sensitively. */
export const EXACT_OPERATORS = withShape('scalar', 'array');
/** Weekday lists: `dayIn` / `dayNotIn`. */
export const DAY_LIST_OPERATORS = withShape('dayList');
/** Date ranges between two points: date `between` / `notBetween`. */
export const DATE_RANGE_OPERATORS = withShape('dateRange');
/** Operators with a point to move: the comparisons and both ends of a pair. */
export const OFFSET_OPERATORS = withShape('scalar', 'ordered', 'range', 'dateValue', 'dateRange');

const arrayWithShape = (...shapes: ValueShape[]): readonly string[] =>
  Object.entries(ARRAY_OPERATOR_CATALOG).flatMap(([operator, entry]) =>
    shapes.includes(entry.valueShape) ? [operator] : [],
  );
/** Array operators that count matching elements. */
export const ARRAY_COUNT_OPERATORS = arrayWithShape('count');
/** A count of one or zero is presence: `atLeast 1` is `any`, `atMost 0` and `exactly 0` are
 *  `none`. Every rail compiles it as that operator, so it needs no counting step. A boolean
 *  condition keeps the count. */
export const countPresenceOperator = (rule: {
  arrayOperator?: unknown;
  count?: unknown;
  condition?: unknown;
}): ArrayOperator | null => {
  if (typeof rule.condition !== 'object' || rule.condition === null) return null;
  if (rule.arrayOperator === ArrayOperator.atLeast && rule.count === 1) return ArrayOperator.any;
  if (
    (rule.arrayOperator === ArrayOperator.atMost || rule.arrayOperator === ArrayOperator.exactly) &&
    rule.count === 0
  )
    return ArrayOperator.none;
  return null;
};
/** Whether an array rule counts in a groupBy step: a count operator that is not presence. */
export const countsInAStep = (rule: {
  arrayOperator?: unknown;
  count?: unknown;
  condition?: unknown;
}): boolean =>
  ARRAY_COUNT_OPERATORS.includes(rule.arrayOperator as string) &&
  countPresenceOperator(rule) === null;
/** Array operators that test each element against a condition. */
export const ARRAY_CONDITION_OPERATORS = arrayWithShape('predicate', 'count');
/** The array operators `toWhereSql` writes over a to-many relation (uncorrelated key-membership
 *  subqueries via `tables`, or joined `notEmpty` / `any` when absent from `tables`). */
export const WHERE_SQL_ARRAY_OPERATORS: readonly string[] = [
  ArrayOperator.any,
  ArrayOperator.all,
  ArrayOperator.none,
  ArrayOperator.empty,
  ArrayOperator.notEmpty,
];
/** Array operators a broader condition only widens: more matching elements never make them false. */
export const ARRAY_MONOTONE_OPERATORS: readonly string[] = [
  ArrayOperator.any,
  ArrayOperator.atLeast,
];

/** The negations: each is the complement of its positive form and keeps NULL fields
 *  (the 2.19.0 ruling). */
export const NEGATED_OPERATORS: readonly string[] = [
  ...Object.entries(FIELD_OPERATOR_CATALOG),
  ...Object.entries(DATE_OPERATOR_CATALOG),
].flatMap(([operator, entry]) => (entry.negates ? [operator] : []));
/** The operators that hold on a missing value: the negations, `isEmpty` and `notExists`. */
export const HOLDS_ON_ABSENT_OPERATORS: readonly string[] = [
  ...NEGATED_OPERATORS,
  Operator.isEmpty,
  Operator.notExists,
];
/** The negations a rule may use beside an `exists` under `positive: 'guardedExclusions'`. */
export const EXCLUSION_OPERATORS: readonly string[] = [Operator.notEquals, Operator.notIn];
/** The array operators that can hold on a relation with no rows (`holdsOnNoRows`): `all`, `none`,
 *  `empty` and the counts. Kept apart from `HOLDS_ON_ABSENT_OPERATORS`, which field rules read:
 *  `notEmpty` names a field operator too. */
export const HOLDS_ON_NO_ROWS_OPERATORS: readonly string[] = Object.entries(
  ARRAY_OPERATOR_CATALOG,
).flatMap(([operator, entry]) => (entry.holdsOnNoRows ? [operator] : []));
/** Negations of a string operator: `notContains`, `notStartsWith`, `notEndsWith`. */
export const NEGATED_STRING_OPERATORS = NEGATED_OPERATORS.filter((op) =>
  withShape('string').includes(op),
);
/** Negations of a two-ended range. */
export const NEGATED_RANGE_OPERATORS = NEGATED_OPERATORS.filter((op) =>
  RANGE_OPERATORS.includes(op),
);

/** Comparisons that bound a field from above / below — what a window's extremal rewrite reads. */
const bounding = (...comparators: Comparator[]): readonly string[] =>
  OPERATOR_ENTRIES.flatMap(([operator, entry]) =>
    entry.comparator &&
    comparators.includes(entry.comparator) &&
    !NEGATED_OPERATORS.includes(operator)
      ? [operator]
      : [],
  );
export const UPPER_BOUND_OPERATORS = bounding('lt', 'lte');
export const LOWER_BOUND_OPERATORS = bounding('gt', 'gte');
/** Positive exact equality or set membership: `equals` / `in`. */
export const POSITIVE_EXACT_OPERATORS: readonly string[] = EXACT_OPERATORS.filter(
  (op) => !NEGATED_OPERATORS.includes(op),
);
/** Existence operators that strictly require a non-null value: `exists` / `notEmpty`. */
export const NON_NULL_EXISTENCE_OPERATORS: readonly string[] = NO_VALUE_OPERATORS.filter(
  (op) => !HOLDS_ON_ABSENT_OPERATORS.includes(op),
);

const POSITIVE_BY_COMPARATOR = {
  field: Object.fromEntries(
    Object.entries(FIELD_OPERATOR_CATALOG).flatMap(([op, entry]) =>
      entry.comparator && !entry.negates ? [[entry.comparator, op as Operator]] : [],
    ),
  ) as Partial<Record<Comparator, Operator>>,
  date: Object.fromEntries(
    Object.entries(DATE_OPERATOR_CATALOG).flatMap(([op, entry]) =>
      entry.comparator && !entry.negates ? [[entry.comparator, op as DateOperator]] : [],
    ),
  ) as Partial<Record<Comparator, DateOperator>>,
};

/** Positive operator for a comparator (`lt` / `lte` / `gt` / `gte`) in its family. */
export const positiveOperatorForComparator = <F extends 'field' | 'date'>(
  comparator: Comparator,
  family: F,
): (F extends 'field' ? Operator : DateOperator) | undefined =>
  POSITIVE_BY_COMPARATOR[family][comparator] as
    | (F extends 'field' ? Operator : DateOperator)
    | undefined;

// --- Kind sets -------------------------------------------------------------------------------

/** Kinds a calendar unit amount can read: whole numbers. */
export const INTEGER_KINDS: readonly FieldKind[] = ['Int', 'BigInt'];
/** Kinds check() coerces a literal to (see coerceScalar in src/field.ts). */
export const COERCIBLE_KINDS: readonly FieldKind[] = [
  ...NUMERIC_KINDS,
  'DateTime',
  'Boolean',
  'String',
];
/** Kinds whose literal the compilers coerce exactly as check() does — Prisma rejects a string on
 *  Int/Float/Boolean; BigInt compares as Int. Decimal keeps its literal: Prisma and Postgres take
 *  the numeric string losslessly, and a JS number would not. */
export const COMPILE_COERCED_KINDS: readonly FieldKind[] = [
  'Int',
  'BigInt',
  'Float',
  'Boolean',
  'String',
];

/** Value shapes that take one literal. */
export const SINGLE_VALUE_SHAPES: readonly ValueShape[] = ['scalar', 'ordered', 'string'];

// --- Date units ------------------------------------------------------------------------------

/** The steps a clock-relative date moves by, finest first. */
export const CLOCK_UNITS = [
  'second',
  'minute',
  'hour',
  'day',
  'week',
  'month',
  'quarter',
  'year',
] as const;
export type ClockUnit = (typeof CLOCK_UNITS)[number];

/** Each relative unit: the Postgres interval field it adds to, its size there, whether it is
 *  a calendar unit (whole steps), and the clock unit it moves by. Applied months, then days,
 *  then time, as Postgres does. */
export const RELATIVE_UNITS = {
  years: { interval: 'months', factor: 12, calendar: true, clock: 'year' },
  quarters: { interval: 'months', factor: 3, calendar: true, clock: 'quarter' },
  months: { interval: 'months', factor: 1, calendar: true, clock: 'month' },
  weeks: { interval: 'days', factor: 7, calendar: true, clock: 'week' },
  days: { interval: 'days', factor: 1, calendar: true, clock: 'day' },
  hours: { interval: 'secs', factor: 3600, calendar: false, clock: 'hour' },
  minutes: { interval: 'secs', factor: 60, calendar: false, clock: 'minute' },
  seconds: { interval: 'secs', factor: 1, calendar: false, clock: 'second' },
} as const satisfies Record<
  string,
  { interval: string; factor: number; calendar: boolean; clock: ClockUnit }
>;
export type RelativeUnit = keyof typeof RELATIVE_UNITS;
export const INTERVAL_FIELDS = ['months', 'days', 'secs'] as const;
export const isRelativeUnit = (unit: string): unit is RelativeUnit =>
  Object.hasOwn(RELATIVE_UNITS, unit);
export const isCalendarUnit = (unit: string): boolean =>
  isRelativeUnit(unit) && RELATIVE_UNITS[unit].calendar;

/** Each period unit and the clock unit it turns over by: `week` and `isoWeek` differ only in
 *  the day a week starts. */
export const PERIOD_CLOCK_UNITS = {
  year: 'year',
  quarter: 'quarter',
  month: 'month',
  week: 'week',
  isoWeek: 'week',
  day: 'day',
  hour: 'hour',
  minute: 'minute',
  second: 'second',
} as const satisfies Record<string, ClockUnit>;

export const PERIOD_UNITS: readonly string[] = Object.keys(PERIOD_CLOCK_UNITS);
export const isPeriodUnit = (unit: unknown): unit is keyof typeof PERIOD_CLOCK_UNITS =>
  typeof unit === 'string' && Object.hasOwn(PERIOD_CLOCK_UNITS, unit);

// --- Weekdays -------------------------------------------------------------------------------

/** Weekday names in Postgres `EXTRACT(DOW)` order: sunday is 0. */
export const DAY_NAMES = [
  'sunday',
  'monday',
  'tuesday',
  'wednesday',
  'thursday',
  'friday',
  'saturday',
] as const;
export const isDayName = (name: string): boolean =>
  (DAY_NAMES as readonly string[]).includes(name.toLowerCase());

// --- Complements -----------------------------------------------------------------------------
// Each operator's complement under check(). A negation keeps NULL fields (the 2.19.0 ruling), so
// a flip is exact; an ordered comparison has no negated twin, so its complement is the opposite
// comparison or an absent field.

/** A catalog's negation pairs both ways, plus `extra` pairs that complement without being a
 *  NULL-keeping negation. */
const complements = (
  catalog: Record<string, CatalogEntry>,
  extra: readonly [string, string][] = [],
): Readonly<Record<string, string>> =>
  Object.fromEntries(
    [
      ...Object.entries(catalog).flatMap(([op, entry]) =>
        entry.negates ? [[entry.negates, op] as [string, string]] : [],
      ),
      ...extra,
    ].flatMap(([a, b]) => [
      [a, b],
      [b, a],
    ]),
  );

export const COMPLEMENT_OPERATORS = complements(FIELD_OPERATOR_CATALOG, [
  [Operator.isEmpty, Operator.notEmpty],
  [Operator.exists, Operator.notExists],
]);

export const COMPLEMENT_DATE_OPERATORS = complements(DATE_OPERATOR_CATALOG);

/** The opposite of a comparison with no negated twin: its complement, less the absent field. */
export const OPPOSITE_OPERATORS: Readonly<Record<string, string>> = {
  [Operator.lessThan]: Operator.greaterThanEquals,
  [Operator.lessThanEquals]: Operator.greaterThan,
  [Operator.greaterThan]: Operator.lessThanEquals,
  [Operator.greaterThanEquals]: Operator.lessThan,
  [DateOperator.onOrBefore]: DateOperator.after,
  [DateOperator.onOrAfter]: DateOperator.before,
};

/** Non-null equivalents of negated date boundary operators when the field is guaranteed present. */
export const NON_NULL_DATE_COMPLEMENTS: Readonly<Record<string, DateOperator>> = Object.fromEntries(
  Object.entries(OPPOSITE_OPERATORS).flatMap(([op, opp]) =>
    Object.hasOwn(COMPLEMENT_DATE_OPERATORS, opp)
      ? [[COMPLEMENT_DATE_OPERATORS[opp], op as DateOperator]]
      : [],
  ),
);

/** How a categorization picks its cases (`categorize`): `first` (the default) or `all`. */
export const CATEGORIZATION_MATCHES: readonly CategorizationMatch[] = ['first', 'all'];
