import { isValid } from 'date-fns';
import { parseDateValue, resolveDateConfig } from './date';
import { DEFAULT_ZONE } from './dateExpr';
import { resolveCaseInsensitive, resolveFuzzy } from './engineGlobals';
import { isEqualValue } from './equal';
import { fuzzyContains } from './fuzzy';
import { readsList } from './lens/jsonMark';
import { bigIntToNumber, isOrderedValue, orderPair, readOrderedPair, readSet } from './number';
import { addOffset, offsetAmount } from './offset';
import { Operator } from './operator';
import {
  CONTAINS_OPERATORS,
  DATE_RANGE_OPERATORS,
  EQUALITY_OPERATORS,
  type FieldKind,
  HOLDS_ON_ABSENT_OPERATORS,
  NEGATED_OPERATORS,
  NO_VALUE_OPERATORS,
  NUMERIC_KINDS,
  OPERAND_OPERATORS,
  RANGE_OPERATORS,
} from './operatorCatalog';
import { readPattern } from './pattern';
import { readField, readPath, type Scopes } from './scope';
import { allOf, anyOf } from './traverse';
import type {
  Absent,
  Condition,
  DateConfig,
  DateRule,
  OrderedRuleValue,
  Rule,
  RuleValue,
} from './types';
import { hasBinding, hasPath, readValueSource } from './valueSource';

// A value is "empty" iff it is null, undefined, the empty string, or an empty array — as the
// compilers read a column, a Json value and a list. (lodash isEmpty would also treat Dates and
// numbers as empty, which breaks soft-delete clamps like `deletedAt isEmpty`.)
export const isEmptyValue = (value: unknown): boolean =>
  value === null ||
  value === undefined ||
  value === '' ||
  (Array.isArray(value) && value.length === 0);

const hasNullOffset = (offset: unknown): boolean =>
  typeof offset === 'object' &&
  offset !== null &&
  'value' in offset &&
  (offset as { value: unknown }).value == null;

/** Whether a rule on a list looks for a null item: `contains` null, written or bound. One read off
 *  another field, moved by an offset, or left by an unsupplied bind is a value nobody gave. */
export const asksForNullItem = (
  rule: Pick<Rule, 'operator' | 'path'> & { offset?: unknown },
  value: unknown,
): boolean =>
  value === null &&
  CONTAINS_OPERATORS.includes(rule.operator) &&
  rule.path === undefined &&
  rule.offset === undefined;

/**
 * Nothing to compare against — no row matches on any rail, as SQL's NULL comparison and
 * arithmetic never do: a date rule with a missing operand, partial-null range, or null offset; or
 * a field rule whose ordered, string, pattern, set, or range comparison reads nothing (or a range
 * missing an end), or whose offset moved nothing. `equals` / `notEquals` against a plain null stay
 * the is-null sentinel, and `contains` null looks for a null item where the field may hold one (`isList`).
 */
export const hasNoOperand = (
  rule: (Pick<Rule, 'operator'> | Pick<DateRule, 'dateOperator'>) & { offset?: unknown },
  value: unknown,
  // A bind still on a rule being compiled is an optional one nobody supplied.
  isList = readsList(rule) && (rule as Rule).bind === undefined,
): boolean => {
  const missing = value === null || value === undefined;
  if ('dateOperator' in rule) {
    if (missing || hasNullOffset(rule.offset)) return true;
    return (
      DATE_RANGE_OPERATORS.includes(rule.dateOperator) &&
      Array.isArray(value) &&
      value.some((end) => end === null || end === undefined)
    );
  }
  if (hasNullOffset(rule.offset)) return true;
  if (isList && asksForNullItem(rule, value)) return false;
  if (missing && (rule.offset !== undefined || OPERAND_OPERATORS.includes(rule.operator)))
    return true;
  if (!RANGE_OPERATORS.includes(rule.operator)) return false;
  return (
    missing || (Array.isArray(value) && value.some((end) => end === null || end === undefined))
  );
};

const isLiteralNull = (rule: Pick<Rule, 'value' | 'path' | 'bind'>): boolean =>
  rule.value === null && rule.path === undefined && rule.bind === undefined;

/** A field rule that only asks whether its field is there: existence or emptiness, or equality
 *  with a null literal. */
export const isExistenceTest = (
  rule: Pick<Rule, 'operator' | 'value' | 'path' | 'bind'>,
): boolean =>
  NO_VALUE_OPERATORS.includes(rule.operator) ||
  (EQUALITY_OPERATORS.includes(rule.operator) && isLiteralNull(rule));

/** Whether an existence test holds when its field is null/absent (`notExists`, `isEmpty`, or
 *  literal `equals: null`). */
export const isNullMatchingExistenceTest = (
  rule: Pick<Rule, 'operator' | 'value' | 'path' | 'bind'>,
): boolean =>
  (NO_VALUE_OPERATORS.includes(rule.operator) &&
    HOLDS_ON_ABSENT_OPERATORS.includes(rule.operator)) ||
  (rule.operator === Operator.equals && isLiteralNull(rule));

/** A list's membership in a set of lists, as the equalities it means: the compilers have no list
 *  `in`. A member that isn't a list (or null) never equals one. */
export const listMembership = (rule: Rule, members: readonly unknown[]): Condition => {
  const lists = members.filter((member) => Array.isArray(member) || member === null);
  const each = (operator: Operator) =>
    lists.map((value) => ({ ...rule, operator, value }) as Condition);
  return rule.operator === Operator.in
    ? anyOf(each(Operator.equals))
    : allOf(each(Operator.notEquals));
};

/** Case-insensitivity lowers every string, a list's members included at any depth — never
 *  inside an object. Every rail lowers through this. */
export const lowerStrings = (v: unknown): unknown =>
  typeof v === 'string' ? v.toLowerCase() : Array.isArray(v) ? v.map(lowerStrings) : v;

// A bigint compares as a number (refused past the safe range).
const fromBigInt = (value: unknown): unknown => {
  if (typeof value === 'bigint') return bigIntToNumber(value);
  return Array.isArray(value) && value.some((v) => typeof v === 'bigint')
    ? value.map((v) => (typeof v === 'bigint' ? bigIntToNumber(v) : v))
    : value;
};

// Mirrors the server-side coerceValueForField contract: null/undefined pass through
// (the is-null sentinel is valid on every field), arrays coerce element-wise, unknown
// kinds pass through, and an uncoercible value returns unchanged so the comparison
// fails with the rule's normal error instead of throwing on one dirty row.
const coerceScalar = (value: unknown, kind: FieldKind, zone: string): unknown => {
  if (value === null || value === undefined) return value;

  if (NUMERIC_KINDS.includes(kind)) {
    if (typeof value !== 'string' || value.trim() === '') return value;
    // A BigInt digit string past the safe range would round: refuse it, as for a bigint.
    if (kind === 'BigInt' && /^-?\d+$/.test(value.trim()))
      return bigIntToNumber(BigInt(value.trim()));
    const num = Number(value);
    return Number.isFinite(num) ? num : value;
  }

  switch (kind) {
    case 'DateTime': {
      // Everything lands on epoch ms so equals/ordered compare across Date instances, ISO
      // strings and ms-timestamp strings. A zoneless string anchors in the evaluation's zone,
      // through the date rail's own parser.
      if (value instanceof Date) return value.getTime();
      if (typeof value === 'number') return value;
      if (typeof value !== 'string') return value;
      const parsed = parseDateValue(value, zone);
      return isValid(parsed) ? parsed.getTime() : value;
    }
    case 'Boolean':
      if (value === 'true') return true;
      if (value === 'false') return false;
      return value;
    case 'String':
      return typeof value === 'number' || typeof value === 'boolean' || typeof value === 'bigint'
        ? String(value)
        : value;
    default:
      return value;
  }
};

/** A value coerced to a field kind; a zoneless DateTime string anchors in `zone`. */
export const applyCoercion = (
  value: unknown,
  kind: FieldKind | undefined,
  zone: string = DEFAULT_ZONE,
): unknown => {
  if (kind === undefined) return value;
  if (Array.isArray(value)) return value.map((item) => coerceScalar(item, kind, zone));
  return coerceScalar(value, kind, zone);
};

export const checkField = (
  condition: Rule,
  scopes: Scopes,
  bindings?: Record<string, RuleValue>,
  config: DateConfig & { absent?: Absent } = {},
  // A computed left-hand side (an aggregate) in place of the field's value.
  computed?: { value: unknown },
): boolean | string => {
  const read = computed ? computed.value : readField(condition.field, scopes);
  if (
    config.absent === 'unknown' &&
    !HOLDS_ON_ABSENT_OPERATORS.includes(condition.operator) &&
    (read === undefined || (hasPath(condition) && readPath(condition.path, scopes) === undefined))
  )
    return condition.error || `${condition.field} is unknown`;
  const raw = read ?? null;
  // A Date compares as DateTime even unstamped, as the compilers read a DateTime column.
  const kind = condition.coerceType ?? (raw instanceof Date ? 'DateTime' : undefined);
  // Only a DateTime coercion reads the zone.
  const zone =
    kind === 'DateTime'
      ? resolveDateConfig(config, (source) => readValueSource(source, scopes, bindings)).timeZone
      : DEFAULT_ZONE;
  // An absent path reads as NULL, as a column does on the compiled rails.
  const fieldValue = applyCoercion(fromBigInt(raw), kind, zone);

  // Operators that don't need a value
  const needsValue = !NO_VALUE_OPERATORS.includes(condition.operator);
  const value = needsValue
    ? shift(
        applyCoercion(fromBigInt(readValueSource(condition, scopes, bindings) ?? null), kind, zone),
        condition,
        scopes,
        bindings,
      )
    : undefined;

  if (
    needsValue &&
    hasNoOperand(
      condition,
      value,
      Array.isArray(fieldValue) &&
        (condition.bind === undefined || hasBinding(condition.bind, bindings)),
    )
  ) {
    if (NEGATED_OPERATORS.includes(condition.operator) && fieldValue == null) return true;
    return condition.error || `${condition.field} has no comparison value`;
  }

  const getError = (op: string) =>
    condition.error ||
    `${condition.field} ${op}${needsValue ? ` ${value instanceof RegExp ? String(value) : JSON.stringify(value)}` : ''}`;

  const ci = resolveCaseInsensitive(condition.caseInsensitive);
  const lower = (v: unknown): unknown => (ci ? lowerStrings(v) : v);
  const lhs = lower(fieldValue);
  const rhs = lower(value);

  // Fuzzy applies to containment search: typo-tolerant token match over strings, else the
  // exact containment check. fuzzyContains lowercases internally, so it's case-insensitive. A
  // list contains a member exactly: case-insensitivity matches text, not membership.
  const fuzzy = resolveFuzzy(condition.fuzzy);
  const containsMatch = (): boolean =>
    fuzzy && typeof fieldValue === 'string' && typeof value === 'string'
      ? fuzzyContains(fieldValue, value, fuzzy)
      : Array.isArray(fieldValue)
        ? (lhs as unknown[]).some((item) => isEqualValue(item, rhs))
        : containsValue(lhs, rhs);

  switch (condition.operator) {
    // Values compare as JSON does: by value (a list or an object deeply), never across types.
    case Operator.equals:
      return isEqualValue(lhs, rhs) || getError(`must equal`);
    case Operator.notEquals:
      return !isEqualValue(lhs, rhs) || getError(`must not equal`);
    case Operator.lessThan:
      return compareOrderedValues(fieldValue, value, 'lt') || getError(`must be less than`);
    case Operator.lessThanEquals:
      return (
        compareOrderedValues(fieldValue, value, 'lte') || getError(`must be less than or equal to`)
      );
    case Operator.greaterThan:
      return compareOrderedValues(fieldValue, value, 'gt') || getError(`must be greater than`);
    case Operator.greaterThanEquals:
      return (
        compareOrderedValues(fieldValue, value, 'gte') ||
        getError(`must be greater than or equal to`)
      );
    case Operator.in:
      return readSet(rhs).some((item) => isEqualValue(item, lhs)) || getError(`must be one of`);
    case Operator.notIn:
      return (
        !readSet(rhs).some((item) => isEqualValue(item, lhs)) || getError(`must not be one of`)
      );
    case Operator.contains:
      return containsMatch() || getError(`must contain`);
    case Operator.notContains:
      return !containsMatch() || getError(`must not contain`);
    case Operator.matches:
      return (
        (hasMatch(fieldValue) && isPattern(value) && readPattern(value).re.test(fieldValue)) ||
        getError(`must match pattern`)
      );
    case Operator.notMatches:
      return (
        !hasMatch(fieldValue) ||
        !isPattern(value) ||
        !readPattern(value).re.test(fieldValue) ||
        getError(`must not match pattern`)
      );
    case Operator.between: {
      const range = orderedRange(value, condition.operator);
      if (!inRangeOrder(fieldValue, range)) return getError(`must be between`);
      const comparableFieldValue = toOrderedPrimitive(fieldValue);
      const [min, max] = range;
      return (
        (comparableFieldValue >= min && comparableFieldValue <= max) || getError(`must be between`)
      );
    }
    case Operator.notBetween: {
      const range = orderedRange(value, condition.operator);
      if (!inRangeOrder(fieldValue, range)) return true;
      const comparableFieldValue = toOrderedPrimitive(fieldValue);
      const [min, max] = range;
      return (
        comparableFieldValue < min || comparableFieldValue > max || getError(`must not be between`)
      );
    }
    case Operator.isEmpty:
      return isEmptyValue(fieldValue) || getError(`must be empty`);
    case Operator.notEmpty:
      return !isEmptyValue(fieldValue) || getError(`must not be empty`);
    case Operator.exists:
      return fieldValue != null || getError(`must exist`);
    case Operator.notExists:
      return fieldValue == null || getError(`must not exist`);
    case Operator.startsWith:
      return (
        (typeof lhs === 'string' && typeof rhs === 'string' && lhs.startsWith(rhs)) ||
        getError(`must start with`)
      );
    case Operator.endsWith:
      return (
        (typeof lhs === 'string' && typeof rhs === 'string' && lhs.endsWith(rhs)) ||
        getError(`must end with`)
      );
    case Operator.notStartsWith:
      return (
        !(typeof lhs === 'string' && typeof rhs === 'string' && lhs.startsWith(rhs)) ||
        getError(`must not start with`)
      );
    case Operator.notEndsWith:
      return (
        !(typeof lhs === 'string' && typeof rhs === 'string' && lhs.endsWith(rhs)) ||
        getError(`must not end with`)
      );
    default:
      throw new Error('Unknown operator');
  }
};

const shift = (
  value: unknown,
  condition: Rule,
  scopes: Scopes,
  bindings?: Record<string, RuleValue>,
): unknown => {
  if (condition.offset === undefined) return value;
  const amount = offsetAmount(readValueSource(condition.offset, scopes, bindings));
  return amount === null ? null : addOffset(value, amount);
};

const toOrderedPrimitive = (value: OrderedRuleValue): string | number =>
  value instanceof Date ? value.getTime() : value;

const compareOrderedValues = (
  left: unknown,
  right: unknown,
  operator: 'lt' | 'lte' | 'gt' | 'gte',
): boolean => {
  if (!sameOrder(left, right) || !isOrderedValue(right)) return false;

  const lhs = toOrderedPrimitive(left);
  const rhs = toOrderedPrimitive(right);

  switch (operator) {
    case 'lt':
      return lhs < rhs;
    case 'lte':
      return lhs <= rhs;
    case 'gt':
      return lhs > rhs;
    case 'gte':
      return lhs >= rhs;
  }
};

const hasMatch = (value: unknown): value is string => typeof value === 'string';

const isPattern = (value: unknown): value is string | RegExp =>
  typeof value === 'string' || value instanceof RegExp;

/** A range operand's two ends, ordered. */
const orderedRange = (value: unknown, operator: string): [string | number, string | number] =>
  orderPair(
    readOrderedPair(value, operator).map((end) => toOrderedPrimitive(end as OrderedRuleValue)),
  ) as [string | number, string | number];

const containsValue = (container: unknown, search: unknown): boolean =>
  typeof container === 'string' && typeof search === 'string' && container.includes(search);

/** Two values that order against each other: both numbers, both strings, or both dates. */
const sameOrder = (a: unknown, b: unknown): a is OrderedRuleValue =>
  isOrderedValue(a) && isOrderedValue(b) && orderKind(a) === orderKind(b);

const orderKind = (value: OrderedRuleValue | number | string): string =>
  value instanceof Date ? 'date' : typeof value;

/** A field that orders against a range's ends (already reduced to primitives). */
const inRangeOrder = (
  value: unknown,
  range: [string | number, string | number],
): value is OrderedRuleValue =>
  isOrderedValue(value) && typeof toOrderedPrimitive(value) === typeof range[0];
