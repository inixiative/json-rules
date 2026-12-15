import { isObject, some } from 'lodash-es';
import { checkDate, coercionZone } from './date';
import { DEFAULT_ZONE } from './dateExpr';
import {
  conditionRequired,
  countRequired,
  unknownAggregateMode,
  unknownOperator,
  unrecognizedCondition,
} from './errors';
import { checkField } from './field';
import { bigIntToNumber } from './number';
import { ArrayOperator } from './operator';
import {
  AGGREGATE_MODES,
  ARRAY_CONDITION_OPERATORS,
  ARRAY_COUNT_OPERATORS,
  type FieldKind,
} from './operatorCatalog';
import { readField, readOwnPath, type Scopes } from './scope';
import { conditionShape, visitCondition } from './traverse';
import type {
  Absent,
  AggregateRule,
  All,
  Any,
  ArrayRule,
  CheckData,
  Condition,
  DateConfig,
  Row,
  Rule,
  RuleValue,
  WindowFields,
} from './types';
import { coerceAggregateValue } from './value/coerceAggregateValue';
import { applyWindow, picksOne } from './window';

/** `bindings`: the caller's values, read by `{ bind }`. `outerScopes`: enclosing scopes, outermost
 *  first, so `$$.` reads `outerScopes.at(-1)` and bare value `{ path }` reads `outerScopes[0]`. */
export type CheckOptions = {
  bindings?: Record<string, RuleValue>;
  absent?: Absent;
  outerScopes?: readonly unknown[];
} & DateConfig;

/** check()'s options plus the scopes it is at, innermost last. Internal. */
export type EvalOptions = CheckOptions & { scopes: Scopes };

/** Options for lens clamp checks that evaluate against one row with no outer scope stack. */
export type ClampCheckOptions = Omit<CheckOptions, 'outerScopes'>;

/** Build `EvalOptions` for `data` with any caller-supplied `outerScopes` outermost first. Internal. */
export const evalOptionsWith = (data: unknown, options?: CheckOptions): EvalOptions => ({
  ...options,
  scopes: options?.outerScopes?.length ? [...options.outerScopes, data] : [data],
});

/** Strip `outerScopes` before passing shared options into single-row lens clamp checks. Internal. */
export const withoutOuterScopes = (options?: CheckOptions): ClampCheckOptions => {
  if (!options || !('outerScopes' in options)) return options ?? {};
  const { outerScopes: _, ...rest } = options;
  return rest;
};

// Over a root array, every leaf is a fieldless array rule, composed with all / any only.
const validateRootArrayShape = (rule: Condition): void =>
  visitCondition(rule, (node) => {
    const shape = conditionShape(node as Record<string, unknown>);
    if (shape === 'all' || shape === 'any') return;
    if (shape === 'array' && !('field' in node)) return false;
    throw new Error(
      'check: when data is an array, every leaf must be a fieldless arrayOperator (composable with all/any)',
    );
  });

/** Evaluate a rule against one row, or a root array of rows (fieldless array rules under
 *  `all` / `any` only): `true` when it holds, else the failing rule's error text. Throws on a
 *  structurally invalid rule or malformed data. */
export const check = <TData extends CheckData>(
  conditions: Condition,
  data: TData,
  options?: CheckOptions,
): boolean | string => {
  if (Array.isArray(data)) validateRootArrayShape(conditions);
  return evaluate(conditions, data, evalOptionsWith(data, options));
};

const evaluate = <TData extends CheckData>(
  conditions: Condition,
  data: TData,
  opts: EvalOptions,
): boolean | string => {
  if (typeof conditions === 'boolean') return conditions;

  const node = conditions as never;
  switch (conditionShape(conditions)) {
    case 'all':
      return all((node as All).all, data, opts, (node as All).error);
    case 'any':
      return any((node as Any).any, data, opts, (node as Any).error);
    case 'if':
      return checkIfThenElse(node, data, opts);
    case 'array':
      return checkArray(node, opts);
    case 'aggregate':
      return checkAggregate(node, opts);
    case 'date':
      return checkDate(node, opts.scopes, opts, opts.bindings);
    case 'field':
      return checkField(node, opts.scopes, opts.bindings, opts);
    default:
      throw unrecognizedCondition(conditions);
  }
};

const enter = (opts: EvalOptions, item: unknown): EvalOptions => ({
  ...opts,
  scopes: [...opts.scopes, item],
});

const all = <TData extends CheckData>(
  conditions: Condition[],
  data: TData,
  opts: EvalOptions,
  error?: string,
): boolean | string => {
  const errors: string[] = [];

  for (const condition of conditions) {
    const result = evaluate(condition, data, opts);
    if (result !== true) {
      if (typeof result === 'string') {
        errors.push(result);
      } else {
        errors.push('false');
      }
    }
  }

  if (!errors.length) return true;
  if (error) return error;
  if (errors.length === 1) return errors[0];
  return `All conditions must pass: ${errors.join(' AND ')}`;
};

const any = <TData extends CheckData>(
  conditions: Condition[],
  data: TData,
  opts: EvalOptions,
  error?: string,
): boolean | string => {
  const errors: string[] = [];

  for (const condition of conditions) {
    const result = evaluate(condition, data, opts);
    if (result === true) return true;
    if (typeof result === 'string') errors.push(result);
  }

  if (error) return error;
  if (errors.length === 1) return errors[0];
  return `At least one condition must pass: ${errors.join(' OR ')}`;
};

const checkIfThenElse = <TData extends CheckData>(
  condition: { if: Condition; then: Condition; else?: Condition },
  data: TData,
  opts: EvalOptions,
): boolean | string => {
  const ifResult = evaluate(condition.if, data, opts);
  if (ifResult === true) return evaluate(condition.then, data, opts);
  // `false` is a legal else value (deny branch); use !== undefined so it's
  // evaluated rather than skipped by truthiness.
  return condition.else !== undefined ? evaluate(condition.else, data, opts) : true;
};

/** The array a rule reads; an absent or NULL one is empty, as on the compiled rails. */
const readArray = (value: unknown, field: string): unknown[] => {
  if (value === null || value === undefined) return [];
  if (!Array.isArray(value)) throw new Error(`${field} must be an array`);
  return value;
};

/** check() in the scopes an evaluation is at: whether a condition holds there. Internal: the value
 *  evaluator reads an `if` with it. */
export const holdsIn = (condition: Condition, opts: EvalOptions): boolean =>
  evaluate(condition, opts.scopes[opts.scopes.length - 1] as Row, opts) === true;

type AggregateNode = WindowFields & { field: string; condition?: Condition };

/** The items an aggregate reads: its field's rows through the window (filter → order → skip →
 *  take), then its `condition`. Shared by the aggregate rule and the aggregate value. */
export const aggregateItems = (node: AggregateNode, opts: EvalOptions): unknown[] => {
  const rawArray = readArray(readField(node.field, opts.scopes), node.field);
  const windowFilter = node.filter;
  const arrayValue = applyWindow(
    rawArray,
    node,
    windowFilter
      ? (item) => evaluate(windowFilter, item as Row, enter(opts, item)) === true
      : undefined,
  );
  const nestedCondition = node.condition;
  return nestedCondition === undefined
    ? arrayValue
    : arrayValue.filter(
        (item) => evaluate(nestedCondition, item as Row, enter(opts, item)) === true,
      );
};

/** Each item's value an aggregate reads: `aggregate.field` on it, or the item itself. NULL
 *  values are skipped, as SQL's aggregates skip them; `read` vets each of the rest. */
export const aggregateValues = <T>(
  items: unknown[],
  field: string,
  itemField: string | undefined,
  read: (raw: unknown, loc: string) => T,
): T[] =>
  items.flatMap((item, index) => {
    const raw = itemField ? readOwnPath(item, itemField) : item;
    if (raw === null || raw === undefined) return [];
    return [read(raw, `${field}[${index}]${itemField ? `.${itemField}` : ''}`)];
  });

// A bigint adds as the number it compares as (refused past the safe range).
const finiteNumber = (stored: unknown, loc: string): number => {
  const raw = typeof stored === 'bigint' ? bigIntToNumber(stored) : stored;
  if (typeof raw !== 'number' || !Number.isFinite(raw))
    throw new Error(`${loc} must be a finite number`);
  return raw;
};

/** The sum or the average of an aggregate's numbers, each read through `coerceType` when it names
 *  one. The sum of nothing is 0 (the compilers coalesce to match); nothing has no average, so
 *  `avg` of nothing is null, as SQL's AVG is. */
export const sumOrAverage = (
  mode: 'sum' | 'avg',
  items: unknown[],
  field: string,
  itemField: string | undefined,
  coerceType?: FieldKind,
): number | null => {
  const coerce = coerceAggregateValue(coerceType, DEFAULT_ZONE);
  const numbers = aggregateValues(items, field, itemField, (raw, loc) =>
    finiteNumber(coerce(raw), loc),
  );
  const sum = numbers.reduce((total, n) => total + n, 0);
  if (mode === 'sum') return sum;
  return numbers.length === 0 ? null : sum / numbers.length;
};

/** The values a `pick` returns: each item's `aggregate.field` (or the item itself), in the window's
 *  order, read through `read`; NULLs skipped, as every mode skips them. For `take: 1`, the one
 *  row's value: null when it holds NULL, and undefined over no row or a row that doesn't carry the
 *  field — absent, as a path the row doesn't carry is. Else the list (`[]` over none). */
export const pickValues = (
  node: WindowFields & { field: string },
  items: unknown[],
  itemField: string | undefined,
  read: (raw: unknown) => unknown,
): unknown => {
  const values = aggregateValues(items, node.field, itemField, read);
  if (!picksOne(node)) return values;
  if (values.length > 0) return values[0];
  const [item] = items;
  const raw = itemField ? readOwnPath(item, itemField) : item;
  return raw === undefined ? undefined : null;
};

const checkAggregate = (condition: AggregateRule, opts: EvalOptions): boolean | string => {
  const { mode, field: itemField } = condition.aggregate;
  // An unknown mode is a malformed rule, not a failed match: a negation must not turn it true.
  if (!AGGREGATE_MODES.includes(mode)) throw unknownAggregateMode(mode);
  const items = aggregateItems(condition, opts);
  const field = `${condition.field} ${mode}`;
  // A pick compares as a field holding the picked value does: its coerceType reads the picked
  // values as the value evaluator reads them, and checkField the comparison's side.
  if (mode === 'pick') {
    const read = coerceAggregateValue(
      condition.coerceType,
      coercionZone(condition.coerceType, opts),
    );
    const picked = pickValues(condition, items, itemField, read);
    return checkField(
      { ...condition, field } as unknown as Rule,
      opts.scopes,
      opts.bindings,
      opts,
      {
        value: picked,
      },
    );
  }
  // A sum or average compares like a field whose value it computes; its coerceType parsed the items.
  const { coerceType, ...comparison } = condition;
  const result = sumOrAverage(mode, items, condition.field, itemField, coerceType);
  const labelled = { ...comparison, field } as unknown as Rule;
  return checkField(labelled, opts.scopes, opts.bindings, opts, { value: result });
};

const checkArray = (condition: ArrayRule, opts: EvalOptions): boolean | string => {
  const rawArray = readArray(
    condition.field ? readField(condition.field, opts.scopes) : opts.scopes[opts.scopes.length - 1],
    condition.field || '(root)',
  );
  const windowFilter = condition.filter;
  const arrayValue = applyWindow(
    rawArray,
    condition,
    windowFilter
      ? (item) => evaluate(windowFilter, item as Row, enter(opts, item)) === true
      : undefined,
  );

  const getError = (defaultMsg: string) => condition.error || `${condition.field} ${defaultMsg}`;

  const itemCondition = condition.condition;
  const elementwise = ARRAY_CONDITION_OPERATORS.includes(condition.arrayOperator);
  if (elementwise && itemCondition === undefined) throw conditionRequired(condition.arrayOperator);

  const count = condition.count ?? 0;
  if (ARRAY_COUNT_OPERATORS.includes(condition.arrayOperator) && condition.count === undefined)
    throw countRequired(condition.arrayOperator);

  let matches = 0;
  let failures = 0;

  if (elementwise && itemCondition !== undefined) {
    if (arrayValue.length > 0 && !some(arrayValue, isObject))
      return getError(
        `contains only primitive values; use 'in' or 'contains' instead of array operators on primitive arrays`,
      );

    const results = arrayValue.map((item) =>
      evaluate(itemCondition, item as Row, enter(opts, item)),
    );
    matches = results.filter((r) => r === true).length;
    failures = results.filter((r) => typeof r === 'string').length;
  }

  switch (condition.arrayOperator) {
    case ArrayOperator.empty:
      return !arrayValue.length || getError('must be empty');

    case ArrayOperator.notEmpty:
      return !!arrayValue.length || getError('must not be empty');

    case ArrayOperator.all:
      return (
        matches === arrayValue.length || getError(`all elements must match (${failures} failed)`)
      );

    case ArrayOperator.any:
      return !!matches || getError('at least one element must match');

    case ArrayOperator.none:
      return !matches || getError(`no elements should match (${matches} matched)`);

    case ArrayOperator.atLeast:
      return (
        matches >= count || getError(`at least ${count} elements must match (${matches} matched)`)
      );

    case ArrayOperator.atMost:
      return (
        matches <= count || getError(`at most ${count} elements must match (${matches} matched)`)
      );

    case ArrayOperator.exactly:
      return (
        matches === count || getError(`exactly ${count} elements must match (${matches} matched)`)
      );

    default:
      throw unknownOperator((condition as ArrayRule).arrayOperator, 'array');
  }
};
