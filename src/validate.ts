import { separatedKey } from '@inixiative/field-map';
import { isValid } from 'date-fns';
import { isPlainObject as isPlainObjectLodash } from 'lodash-es';
import { unitAmountProblem } from './amount';
import { clockFloorProblem, writtenOffset } from './clock';
import { columnCompareProblem } from './columnCompare';
import { parseDateValue } from './date';
import {
  DEFAULT_ZONE,
  edgePeriod,
  isDateExpr,
  isEdgeExpr,
  isPeriodExpr,
  namedPeriod,
  rollingShift,
} from './dateExpr';
import {
  isPrismaRawWhereEnabled,
  type PrismaProvider,
  resolveCaseInsensitive,
} from './engineGlobals';
import {
  aggregateModeNotCompiled,
  aggregatePathUnsupported,
  ambiguousCondition,
  conditionRequired,
  countRequired,
  invalidCondition,
  noCompiledForm,
  rangeExprRequired,
  unknownAggregateMode,
  unknownOperator,
  unknownValueAggregateMode,
  windowUnsupported,
} from './errors';
import { isJsonEntry, isRelationEntry } from './fieldMap/entry';
import { resolveFieldMap } from './fieldMap/resolveFieldMap';
import { comparesText, valueKind } from './fieldMap/shape';
import type { FieldMapSet, LensFieldMap } from './fieldMap/types';
import { fieldEntry, relationTarget } from './fieldMap/walk';
import { isOrderedValue, readOrderedPair } from './number';
import type { ArrayOperator, DateOperator, Operator } from './operator';
import {
  AGGREGATE_MODES,
  CONTAINS_OPERATORS,
  catalogEntry,
  comparatorOf,
  countsInAStep,
  DAY_NAMES,
  EQUALITY_OPERATORS,
  EXCLUSION_OPERATORS,
  FieldKind,
  getAggregateOperators,
  getValueShape,
  HOLDS_ON_ABSENT_OPERATORS,
  isCompiledAggregateMode,
  isDayName,
  isFieldKind,
  isNumericAggregateMode,
  isOperatorSupportedForTarget,
  isRelativeUnit,
  isValueAggregateMode,
  NO_VALUE_OPERATORS,
  OFFSET_OPERATORS,
  PERIOD_UNITS,
  RANGE_OPERATORS,
  type RuleTarget,
  SET_OPERATORS,
  VALUE_READING_AGGREGATE_MODES,
  type ValueShape,
  WINDOW_OPERATORS,
} from './operatorCatalog';
import { patternProblem } from './pattern';
import { parseScopeRef, pathSegments, type ScopeRef, scopeOutOfBounds } from './scope';
import { aggregateFieldRequired, aggregateItemProblem } from './toPrisma/aggregate';
import { columnCompare, columnCompareError, dateColumnCompare } from './toPrisma/columnRef';
import { groupPath } from './toPrisma/groupStep';
import {
  canRawWhereDateColumnCompare,
  canRawWhereDateField,
  canRawWhereFieldColumnCompare,
  canRawWhereLiteral,
  canRawWhereOffsetPath,
} from './toPrisma/rawWhere/capabilities';
import { type RawWhereTerminal, rawWhereTerminal } from './toPrisma/rawWhere/terminal';
import { holdsReservedKey } from './toPrisma/sentinels';
import {
  type ConditionNode,
  type ConditionShape,
  conditionShape,
  conjuncts,
  getConditionShapeKeys,
  isPlainGroup,
  leafSources,
  valueRefs,
  visitCondition,
} from './traverse';
import type {
  AggregateMode,
  ArrayRule,
  Condition,
  DateExpr,
  DateRule,
  Positive,
  Rule,
  ValueAggregateMode,
  WindowFields,
} from './types';
import { unknownKeyIssues } from './unknownKeys';
import { numericAggregateKindIssue } from './value/aggregateType';
import { rowRef, SOURCE_FORMS, SOURCE_KEYS } from './valueSource';
import { hasWindow, orderByShapeIssues, picksOne, windowRewrite } from './window';

export type ValidationIssue = {
  path: string;
  message: string;
  code: string;
};

export type ValidationResult = {
  ok: boolean;
  errors: ValidationIssue[];
};

/** Every validator's result: ok when it found nothing. */
export const validationResult = (errors: ValidationIssue[]): ValidationResult => ({
  ok: errors.length === 0,
  errors,
});

/** Every validator's assert form: throws the issues, one per line, under `label`. */
export const throwIfInvalid = (result: ValidationResult, label: string): void => {
  if (result.ok) return;
  throw new Error(`${label}:\n${result.errors.map((e) => `${e.path}: ${e.message}`).join('\n')}`);
};

type ValidationContext = {
  target: RuleTarget;
  errors: ValidationIssue[];
  map?: LensFieldMap;
  /** The model each scope reads, outermost first (index = depth - 1), where the map knows it. */
  scopeModels: (string | undefined)[];
  /** Whether each scope sits inside a counting step (a count or relation aggregate condition). */
  stepScopes: boolean[];
  rowKey?: string;
  /** Whether PostgreSQL `rawWhere` mode is enabled for `target === 'toPrisma'`. */
  rawWhere: boolean;
};

/** Which engine a rule must compile for; `check` (the default) accepts every rule. The schema
 *  (`map` — a LensFieldMap, or a FieldMapSet with `mapName` — and `model`) lets the Prisma target
 *  accept a column compared with a column it can compile. */
export type ValidateRuleOptions = {
  target?: RuleTarget;
  map?: LensFieldMap | FieldMapSet;
  mapName?: string;
  model?: string;
  /** Override `engineGlobals` `'jsonRules.prismaOptions.rawWhere'` for `target: 'toPrisma'`. */
  rawWhere?: boolean;
  /** Override `engineGlobals` `'jsonRules.prismaOptions.datasource.provider'` for `target: 'toPrisma'`. */
  datasource?: { provider?: PrismaProvider };
  /** Refuse every shape that can hold on a value the row doesn't carry: `if`/`then`/`else`,
   *  array and aggregate rules, and the operators that hold on a missing value, less the
   *  exclusions `'guardedExclusions'` accepts. */
  positive?: Positive;
  /** Under `positive`, the column every row carries (`id`): a null check is accepted with an
   *  `exists` on its own row's key beside it in an `all`. Without it every null check is refused. */
  rowKey?: string;
};

/** A rule's shape checked without data: every node well formed, and runnable on `target`
 *  (operators, windows, scope refs, patterns). */
export const validateRule = (
  condition: unknown,
  options: ValidateRuleOptions = {},
): ValidationResult => {
  const context = newContext(options);
  validateCondition(condition, '$', context, 1);
  if (options.positive)
    validatePositive(
      options.positive === 'guardedExclusions'
        ? withoutGuardedExclusions(condition as Condition)
        : condition,
      context,
    );
  return validationResult(context.errors);
};

const newContext = (options: ValidateRuleOptions = {}): ValidationContext => ({
  target: options.target ?? 'check',
  errors: [],
  map: resolveFieldMap(options.map, options.mapName, 'toPrisma'),
  scopeModels: [options.model],
  stepScopes: [false],
  rowKey: options.rowKey,
  rawWhere: isPrismaRawWhereEnabled({ rawWhere: options.rawWhere, datasource: options.datasource }),
});

/** A value expression's aggregate checked without data: what the aggregate rule over the same
 *  rows reads (its list field, window, `aggregate.field` and condition), with a value mode
 *  (VALUE_AGGREGATE_MODES) in place of the comparison. */
export const validateAggregateValue = (node: unknown): ValidationResult => {
  const context = newContext();
  const agg = isPlainObject(node) ? validateAggregateReads(node, '$', context, 1) : null;
  if (agg && !isValueAggregateMode(agg.mode))
    pushIssue(
      context,
      '$.aggregate.mode',
      'invalid_aggregate_mode',
      unknownValueAggregateMode(agg.mode).message,
    );
  const value = (isPlainObject(node) ? node : {}) as Record<string, unknown>;
  const mode = agg?.mode;
  // sum / avg parse each item as their aggregate rule does.
  if (isNumericAggregateMode(mode)) validateAggregateKind(value, '$', context, 1, mode);
  else if (value.coerceType !== undefined) {
    if (
      validateCoerceTypeName(value, '$', context) &&
      !VALUE_READING_AGGREGATE_MODES.includes(mode as ValueAggregateMode)
    )
      pushIssue(
        context,
        '$.coerceType',
        'unexpected_coerce_type',
        'coerceType reads the values sum, avg, distinct, min, max and pick read',
      );
  }
  if (value.caseInsensitive !== undefined) {
    if (typeof value.caseInsensitive !== 'boolean')
      pushIssue(
        context,
        '$.caseInsensitive',
        'invalid_case_insensitive',
        'caseInsensitive must be a boolean',
      );
    else if (mode !== 'distinct')
      pushIssue(
        context,
        '$.caseInsensitive',
        'unexpected_case_insensitive',
        'caseInsensitive folds the strings distinct returns',
      );
  }
  return validationResult(context.errors);
};

/** One value source — `{ value } | { path } | { bind }` — checked as a rule's comparison value is. */
export const validateValueSource = (source: unknown): ValidationResult => {
  const context = newContext();
  if (isPlainObject(source)) validateSource(source, '$', context, 1);
  return validationResult(context.errors);
};

/** One date expression (`{ ago }`, `{ ahead }`, `{ this/last/next }`, `{ start/end }`) as a value. */
export const validateDateExprValue = (expr: unknown): ValidationResult => {
  const context = newContext();
  validateDateExpr(expr as DateExpr, undefined, '$', context, 1);
  const clockProblem = clockFloorProblem(expr);
  if (clockProblem) pushIssue(context, '$', 'clock_unit_below_floor', clockProblem);
  return validationResult(context.errors);
};

/** An offset on a value-expression source: a number or a rolling `{ ago }` / `{ ahead }`. */
export const validateValueOffset = (offset: unknown, baseValue?: unknown): ValidationResult => {
  const context = newContext();
  validateOffsetSource(offset, 'value', '$', context, 1);
  const clockProblem = clockFloorProblem(baseValue, writtenOffset(offset));
  if (clockProblem) pushIssue(context, '$', 'clock_unit_below_floor', clockProblem);
  return validationResult(context.errors);
};

const NOT_POSITIVE_SHAPES = ['if', 'array', 'aggregate'];

// A rule that names a missing value: `equals null`, or `in` with null among its values. It holds on
// every row without one, so it is not positive (Aron 2026-11-19: "If you have a null check,
// everything that matches that null check matches").
const namesMissingValue = (node: Record<string, unknown>): boolean => {
  const value =
    isPlainObject(node.value) && 'value' in (node.value as object)
      ? (node.value as { value: unknown }).value
      : node.value;
  if (!('value' in node)) return false;
  if (node.operator === 'equals') return value === null;
  if (node.operator === 'in') return Array.isArray(value) && value.includes(null);
  return false;
};

const fieldScopeRef = (field: string): ScopeRef =>
  parseScopeRef(field) ?? { depth: 1, path: field };

// The value a ref reads, keyed by `(depth, path)` as `check()` reads it: `$.a`, `a` and `["a"]`
// name one depth-1 value, while `$$.a` is a distinct depth-2 read.
const readKey = (ref: string): string => {
  const { depth, path } = fieldScopeRef(ref);
  return separatedKey(String(depth), ...pathSegments(path));
};

// The field a match compares with another read (a path or a bind): two missing values match, so
// it needs exists. A comparison with a literal already fails on a missing value.
const matchedField = (node: Record<string, unknown>): string | null => {
  if (typeof node.field !== 'string') return null;
  if (typeof node.operator === 'string' && NO_VALUE_OPERATORS.includes(node.operator as Operator))
    return null;
  const matchesARead =
    valueRefs(node).length > 0 ||
    leafSources(node).some(({ source }) => typeof source.bind === 'string');
  return matchesARead ? node.field : null;
};

// The key of the row a field is read on, in the same scope depth: `org.deletedAt` needs `org.id`
// (depth 1), `$$.org.deletedAt` needs `$$.org.id` (depth 2).
const rowKeyBeside = (field: string, rowKey: string): string => {
  const { depth, path } = fieldScopeRef(field);
  return separatedKey(String(depth), ...pathSegments(path).slice(0, -1), rowKey);
};

const formatPathSegments = (segments: readonly string[]): string =>
  segments
    .map((segment, index) => {
      if (/[.[\]"]/.test(segment)) return `[${JSON.stringify(segment)}]`;
      return index === 0 ? segment : `.${segment}`;
    })
    .join('');

const rowKeyFieldBeside = (field: string, rowKey: string): string => {
  const { depth, path } = fieldScopeRef(field);
  const prefix = depth > 1 ? `${'$'.repeat(depth)}.` : '';
  return `${prefix}${formatPathSegments([...pathSegments(path).slice(0, -1), rowKey])}`;
};

// The fields an `all` makes exist for everything under it: its `exists` conjuncts.
const existsInAll = (children: Condition[]): string[] =>
  conjuncts({ all: children }).flatMap((child) => {
    const node = isPlainObject(child) ? (child as Record<string, unknown>) : {};
    return node.operator === 'exists' && typeof node.field === 'string'
      ? [readKey(node.field)]
      : [];
  });

// why: an `all`'s `exists` holds for its siblings but an `any`'s does not, a scope visitCondition does not carry; complete because the positive gate refuses every other shape
const validateExistsWithMatches = (
  condition: unknown,
  at: string,
  exists: ReadonlySet<string>,
  context: ValidationContext,
): void => {
  if (!isPlainObject(condition)) return;
  const node = condition as Record<string, unknown>;
  if (Array.isArray(node.all)) {
    const inner = new Set([...exists, ...existsInAll(node.all as Condition[])]);
    node.all.forEach((child, i) => {
      validateExistsWithMatches(child, `${at}.all[${i}]`, inner, context);
    });
    return;
  }
  if (Array.isArray(node.any)) {
    node.any.forEach((child, i) => {
      validateExistsWithMatches(child, `${at}.any[${i}]`, exists, context);
    });
    return;
  }
  const shape = conditionShape(node);
  if (shape !== 'field' && shape !== 'date') return;
  const field = matchedField(node);
  if (field && !exists.has(readKey(field)))
    pushIssue(
      context,
      at,
      'matchWithoutExists',
      `\`${field}\` is matched against another read, and two missing values match: put { field: '${field}', operator: 'exists' } beside it in an all`,
    );
  if (
    context.rowKey &&
    shape === 'field' &&
    typeof node.field === 'string' &&
    namesMissingValue(node) &&
    !exists.has(rowKeyBeside(node.field, context.rowKey))
  )
    pushIssue(
      context,
      at,
      'nullCheckWithoutRowKey',
      `\`${node.field}\` is checked for null, which also holds where its row is missing: put { field: '${rowKeyFieldBeside(node.field, context.rowKey)}', operator: 'exists' } beside it in an all`,
    );
};

// Not the simplifier's `literalKindOf`: what a guarded exclusion may name must not grow with what
// the simplifier can fold.
const isScalarLiteral = (value: unknown): boolean =>
  typeof value === 'string' || typeof value === 'boolean' || Number.isFinite(value);

// A column of the row itself: no path into a relation, no bridge, no scope reference.
const isOwnField = (field: unknown): field is string =>
  typeof field === 'string' && !/[.:[\]]/.test(field);

const isPlainExists = (node: unknown): node is { field: string; operator: 'exists' } =>
  isPlainObject(node) &&
  node.operator === 'exists' &&
  isOwnField(node.field) &&
  Object.keys(node).length === 2;

const excludesLiterals = ({ operator, value }: ConditionNode): boolean => {
  if (!EXCLUSION_OPERATORS.includes(operator as string)) return false;
  const values = SET_OPERATORS.includes(operator as string) ? value : [value];
  return Array.isArray(values) && values.length > 0 && Array.from(values).every(isScalarLiteral);
};

// Each guarded exclusion read as `true`, since its `exists` already fails on a missing value; every
// other node keeps its index. Only the outer `all` counts: a caller checking literals against its
// schema reads the rule's own conjuncts, so an exclusion any deeper would pass it unread.
const withoutGuardedExclusions = (condition: Condition): Condition => {
  if (!isPlainGroup(condition, 'all')) return condition;
  const fieldsWithPlainExists = new Set(
    condition.all.filter(isPlainExists).map(({ field }) => field),
  );
  const isGuardedExclusion = (node: unknown): boolean =>
    isPlainObject(node) &&
    fieldsWithPlainExists.has(node.field as string) &&
    Object.keys(node).length === 3 &&
    excludesLiterals(node);
  return { all: condition.all.map((node) => (isGuardedExclusion(node) ? true : node)) };
};

const validatePositive = (condition: unknown, context: ValidationContext): void => {
  validateExistsWithMatches(condition, '$', new Set(), context);
  visitPositiveShapes(condition, context);
};

const visitPositiveShapes = (condition: unknown, context: ValidationContext): void =>
  visitCondition(condition as Condition, (node) => {
    const shape = conditionShape(node);
    const operator = node.operator ?? node.dateOperator;
    if (
      (shape && NOT_POSITIVE_SHAPES.includes(shape)) ||
      (typeof operator === 'string' && HOLDS_ON_ABSENT_OPERATORS.includes(operator))
    )
      pushIssue(
        context,
        '$',
        'notPositive',
        `${shape === 'field' || shape === 'date' ? operator : shape} can hold on a missing value`,
      );
    else if (
      !context.rowKey &&
      shape === 'field' &&
      namesMissingValue(node as Record<string, unknown>)
    )
      pushIssue(
        context,
        '$',
        'notPositive',
        `${operator} null holds on every row without a value: name the value that is there`,
      );
    return false;
  });

/** `validateRule`, throwing its issues; narrows the input to a `Condition`. */
export const assertValidRule = (
  condition: unknown,
  options: ValidateRuleOptions = {},
): asserts condition is Condition => {
  throwIfInvalid(validateRule(condition, options), 'validateRule');
};

const CONDITION_LABELS: Record<ConditionShape, string> = {
  all: 'an all group',
  any: 'an any group',
  if: 'an if rule',
  field: 'a field rule',
  aggregate: 'an aggregate rule',
  array: 'an array rule',
  date: 'a date rule',
};
const AGGREGATE_KEYS = ['mode', 'field'];
const FUZZY_KEYS = ['maxDistance', 'maxRatio'];

const conditionKeys = (shape: ConditionShape): string[] => {
  const { required, optional } = getConditionShapeKeys(shape);
  return [...required, ...optional];
};

const refuseUnknownKeys = (
  node: unknown,
  allowed: readonly string[],
  label: string,
  path: string,
  context: ValidationContext,
): void => {
  if (isPlainObject(node))
    context.errors.push(...unknownKeyIssues(node as Record<string, unknown>, allowed, label, path));
};

const validateCondition = (
  condition: unknown,
  path: string,
  context: ValidationContext,
  depth: number,
): void => {
  if (typeof condition === 'boolean') return;

  if (!isPlainObject(condition)) {
    pushIssue(context, path, 'invalid_condition', invalidCondition().message);
    return;
  }

  const shape = conditionShape(condition);
  if (!shape) {
    pushIssue(context, path, 'ambiguous_condition', ambiguousCondition().message);
    return;
  }
  refuseUnknownKeys(condition, conditionKeys(shape), CONDITION_LABELS[shape], path, context);

  switch (shape) {
    case 'all':
      validateLogicalArray(condition.all, `${path}.all`, context, depth);
      break;
    case 'any':
      validateLogicalArray(condition.any, `${path}.any`, context, depth);
      break;
    case 'if':
      validateCondition(condition.if, `${path}.if`, context, depth);
      validateCondition(condition.then, `${path}.then`, context, depth);
      if ('else' in condition && condition.else !== undefined) {
        validateCondition(condition.else, `${path}.else`, context, depth);
      }
      break;
    case 'field':
      refuseUnknownKeys(condition.fuzzy, FUZZY_KEYS, 'fuzzy', `${path}.fuzzy`, context);
      validateFieldRule(condition, path, context, depth);
      break;
    case 'aggregate':
      refuseUnknownKeys(condition.fuzzy, FUZZY_KEYS, 'fuzzy', `${path}.fuzzy`, context);
      validateAggregateRule(condition, path, context, depth);
      break;
    case 'array':
      validateArrayRule(condition, path, context, depth);
      break;
    case 'date':
      validateDateRule(condition, path, context, depth);
      break;
  }
};

const validateLogicalArray = (
  value: unknown,
  path: string,
  context: ValidationContext,
  depth: number,
): void => {
  if (!Array.isArray(value)) {
    pushIssue(
      context,
      path,
      'logical_array_required',
      'Logical operator requires an array of conditions',
    );
    return;
  }

  value.forEach((item, index) => {
    validateCondition(item, `${path}[${index}]`, context, depth);
  });
};

const validateField = (
  rule: Record<string, unknown>,
  path: string,
  context: ValidationContext,
  depth: number,
): void => {
  if (typeof rule.field === 'string')
    validateRef(rule.field, 'field', `${path}.field`, context, depth);
};

const validateRef = (
  ref: string,
  key: 'field' | 'path',
  issuePath: string,
  context: ValidationContext,
  depth: number,
  columnCompare = false,
): void => {
  // A bare value path reads the root row: the scope `depth` levels out.
  const parsed = parseScopeRef(ref) ?? (key === 'path' ? { depth, path: ref } : null);
  if (!parsed) return;
  const label = key === 'field' ? 'Field' : 'Path';
  if (parsed.depth > depth) {
    pushIssue(
      context,
      issuePath,
      'scope_out_of_bounds',
      scopeOutOfBounds(ref, parsed.depth, depth),
    );
  }
  // A field rule's comparison column is the Prisma rail's to judge (validateFieldRule).
  if (context.target === 'toPrisma' && !columnCompare) {
    pushIssue(
      context,
      issuePath,
      `unsupported_prisma_${key}`,
      key === 'path'
        ? `Path '${ref}' compares to a column, which isn't supported on the Prisma rail; use toSql() or check()`
        : `${label} '${ref}' is not supported by toPrisma()`,
    );
  } else if (context.target === 'toSql' && (key === 'field' || parsed.depth > 1)) {
    pushIssue(
      context,
      issuePath,
      `unsupported_sql_${key}`,
      `${label} '${ref}' is not supported by toSql()`,
    );
  }
};

type SourceForm = (typeof SOURCE_FORMS)[number];

// A relation node's condition / filter reads the relation's model one scope in.
const enterScope = (
  context: ValidationContext,
  depth: number,
  field: unknown,
  step = false,
): void => {
  context.stepScopes[depth] = step || context.stepScopes[depth - 1] === true;
  const outer = context.scopeModels[depth - 1];
  context.scopeModels[depth] =
    context.map && outer && typeof field === 'string'
      ? (relationTarget(field, context.map, outer) ?? undefined)
      : undefined;
};

// One value source — `{ value } | { path } | { bind }` — wherever it appears: a rule's comparison
// value, an offset, a unit amount. Exactly one form; `bindOptional` only beside `bind`; a path is
// gated like any ref. Returns the form, or null when it is malformed.
const validateSource = (
  source: Record<string, unknown>,
  at: string,
  context: ValidationContext,
  depth: number,
  columnCompare = false,
): SourceForm | null => {
  const forms = SOURCE_FORMS.filter((form) => source[form] !== undefined);
  if (forms.length > 1) {
    pushIssue(context, at, 'ambiguous_value_source', 'Takes one of value, path or bind');
    return null;
  }
  if (forms.length === 0) {
    pushIssue(context, at, 'missing_value_source', 'Requires value, path or bind');
    return null;
  }
  const [form] = forms;
  if (form !== 'value' && (typeof source[form] !== 'string' || source[form] === '')) {
    pushIssue(context, `${at}.${form}`, 'invalid_value_source', `${form} is a non-empty string`);
    return null;
  }
  if (
    source.bindOptional !== undefined &&
    (form !== 'bind' || typeof source.bindOptional !== 'boolean')
  )
    pushIssue(
      context,
      `${at}.bindOptional`,
      'invalid_value_source',
      'bindOptional is a boolean beside bind',
    );
  if (form === 'value' && holdsReservedKey(source.value)) {
    pushIssue(
      context,
      `${at}.value`,
      'reserved_key',
      "A value holding a '__'-prefixed key is reserved for internal plan references",
    );
  }
  if (form === 'path')
    validateRef(source.path as string, 'path', `${at}.path`, context, depth, columnCompare);
  return form;
};

const rawWhereTerminalFor = (
  rule: Record<string, unknown>,
  context: ValidationContext,
  depth: number,
): RawWhereTerminal | null =>
  context.target === 'toPrisma' && context.rawWhere && typeof rule.field === 'string'
    ? rawWhereTerminal(rule.field, context.map, context.scopeModels[depth - 1])
    : null;

const canRawWherePath = (
  ref: string,
  terminal: RawWhereTerminal | null,
  context: ValidationContext,
  depth: number,
  rejectTextLhs = false,
): boolean =>
  canRawWhereOffsetPath(
    ref,
    terminal,
    context.map,
    context.scopeModels[depth - 1],
    depth > 1,
    rejectTextLhs,
  );

// An offset moves the comparison value by what its own value source reads: a number on a field
const validateOffsetSource = (
  offset: unknown,
  kind: 'field' | 'date' | 'value',
  at: string,
  context: ValidationContext,
  depth: number,
  terminal: RawWhereTerminal | null = null,
): void => {
  if (!isPlainObject(offset)) {
    pushIssue(context, at, 'invalid_offset', 'An offset is one of { value }, { path } or { bind }');
    return;
  }
  refuseUnknownKeys(offset, SOURCE_KEYS, 'an offset', at, context);
  const allowPath =
    kind === 'field' &&
    typeof offset.path === 'string' &&
    canRawWherePath(offset.path, terminal, context, depth, true);
  const form = validateSource(offset, at, context, depth, allowPath);
  if (form === 'path') {
    const ref = offset.path as string;
    const scoped = rowRef(offset);
    if (kind === 'date' && scoped && scoped.depth <= 1 && context.target === 'toSql')
      pushIssue(
        context,
        `${at}.path`,
        'unsupported_sql_path',
        `A row path on a date offset ('${ref}') is not supported by toSql()`,
      );
    return;
  }
  if (form !== 'value') return;
  const value = offset.value;
  if (kind === 'field' || (kind === 'value' && typeof value === 'number')) {
    if (typeof value !== 'number' || !Number.isFinite(value))
      pushIssue(
        context,
        `${at}.value`,
        'invalid_offset',
        kind === 'field'
          ? 'A field offset value is a number'
          : 'A numeric offset value must be finite',
      );
    return;
  }
  const rolling =
    isPlainObject(value) && Object.keys(value).length === 1 && isDateExpr(value)
      ? rollingShift(value)
      : null;
  if (!rolling) {
    pushIssue(
      context,
      `${at}.value`,
      'invalid_offset',
      kind === 'date'
        ? 'A date offset value is { ago } or { ahead }'
        : 'An offset value is a finite number or { ago } / { ahead }',
    );
    return;
  }
  validateRelativeUnits(
    rolling[0],
    `${at}.value.${Object.keys(value as object)[0]}`,
    context,
    depth,
    terminal,
  );
};

// rule, a rolling `{ ago }` / `{ ahead }` on a date rule. A date offset read per row is check-only.
const validateOffset = (
  rule: Record<string, unknown>,
  kind: 'field' | 'date',
  operator: string,
  path: string,
  context: ValidationContext,
  depth: number,
  terminal: RawWhereTerminal | null = null,
): void => {
  const { offset } = rule;
  if (offset === undefined) return;
  const at = `${path}.offset`;
  if (!OFFSET_OPERATORS.includes(operator)) {
    pushIssue(
      context,
      at,
      'unsupported_offset_operator',
      `Operator '${operator}' has no comparison point to offset`,
    );
    return;
  }
  validateOffsetSource(offset, kind, at, context, depth, terminal);
};

// A range read from a row column is a scalar, not a pair: toSql has no form for it.
const rejectSqlRowRange = (
  rule: Record<string, unknown>,
  operator: string,
  path: string,
  context: ValidationContext,
): void => {
  if (context.target !== 'toSql' || !RANGE_OPERATORS.includes(operator)) return;
  if (!rowRef(rule)) return;
  pushIssue(
    context,
    `${path}.path`,
    'unsupported_sql_path',
    `A range read from the row ('${rule.path}') is not supported by toSql()`,
  );
};

const validateFieldRule = (
  rule: Record<string, unknown>,
  path: string,
  context: ValidationContext,
  depth: number,
): void => {
  if (typeof rule.field !== 'string') {
    pushIssue(context, `${path}.field`, 'field_required', 'Field rule requires a string field');
  }
  validateField(rule, path, context, depth);

  if (typeof rule.operator !== 'string' || !catalogEntry(rule.operator, 'field')) {
    pushIssue(
      context,
      `${path}.operator`,
      'invalid_operator',
      unknownOperator(rule.operator, 'field').message,
    );
    return;
  }

  const operator = rule.operator as Operator;
  const terminal = rawWhereTerminalFor(rule, context, depth);
  validateOffset(rule, 'field', operator, path, context, depth, terminal);

  const rawWhereFieldOpSupported =
    terminal !== null && isOperatorSupportedForTarget(operator, 'field', 'toSql');
  if (
    !isOperatorSupportedForTarget(operator, 'field', context.target) &&
    !rawWhereFieldOpSupported
  ) {
    pushIssue(
      context,
      `${path}.operator`,
      `unsupported_${targetSlug(context.target)}_operator`,
      `Operator '${operator}' is not supported by ${context.target}()`,
    );
  }

  validateCoerceTypeName(rule, path, context);

  const shape = getValueShape(operator, 'field');

  if (shape === 'none') {
    forbidValueAndPath(rule, path, context);
    return;
  }

  if (validateSource(rule, path, context, depth, true) === null) return;
  rejectSqlRowRange(rule, operator, path, context);
  if (context.target === 'toPrisma' && typeof rule.path === 'string') {
    const compare = columnCompare(
      rule as unknown as Rule,
      context.map,
      context.scopeModels[depth - 1],
      {
        nested: depth > 1,
        inStep: context.stepScopes[depth - 1] === true,
      },
    );
    if ('problem' in compare) {
      const rawWhereSupported = canRawWhereFieldColumnCompare(
        rule,
        terminal,
        context.map,
        context.scopeModels[depth - 1],
        depth > 1,
      );
      if (!rawWhereSupported) {
        pushIssue(
          context,
          `${path}.path`,
          'unsupported_prisma_path',
          columnCompareError(rule.path, compare.problem).message,
        );
      }
    }
  }
  if (context.target === 'toSql' && typeof rule.path === 'string' && context.map) {
    const model = context.scopeModels[depth - 1];
    const column = (parseScopeRef(rule.path) ?? { path: rule.path }).path;
    const problem = columnCompareProblem(
      fieldEntry(rule.field as string, context.map, model),
      fieldEntry(column, context.map, model),
      operator,
    );
    if (problem)
      pushIssue(context, `${path}.path`, 'unsupported_sql_path', `'${rule.path}': ${problem}`);
  }
  // A substring, pattern or set is bound when toSql compiles; against a column there is no SQL
  // form — save a list holding a column's value (membership).
  if (
    context.target === 'toSql' &&
    typeof rule.path === 'string' &&
    ['array', 'pattern', 'string'].includes(shape)
  ) {
    const field = context.map
      ? fieldEntry(rule.field as string, context.map, context.scopeModels[depth - 1])
      : undefined;
    if (!(field?.isList && CONTAINS_OPERATORS.includes(operator)))
      pushIssue(
        context,
        `${path}.path`,
        'unsupported_sql_path',
        `'${operator}' against the column '${rule.path}' has no SQL form`,
      );
  }
  if (typeof rule.path === 'string' || typeof rule.bind === 'string') return;
  validatePrismaLiteral(rule, operator, path, context, depth, terminal);

  validateValueShape(shape, rule.value, operator, `${path}.value`, context, terminal !== null);
};

// What toPrisma reads off a literal against the column it names, as its compile does: a list
// column's filters take no null element and no case-insensitive mode (a set of members excepted,
// which compiles to membership), and a case-insensitive comparison against Json has no exact form.
const validatePrismaLiteral = (
  rule: Record<string, unknown>,
  operator: Operator,
  path: string,
  context: ValidationContext,
  depth: number,
  terminal: RawWhereTerminal | null,
): void => {
  if (context.target !== 'toPrisma' || !context.map || typeof rule.field !== 'string') return;
  if (terminal !== null) {
    if (!canRawWhereLiteral(rule, terminal, context.map)) {
      pushIssue(
        context,
        `${path}.value`,
        'unsupported_prisma_operator',
        noCompiledForm(
          'toPrisma',
          `A case-insensitive comparison of '${rule.field}' with a list holding objects`,
        ).message,
      );
    }
    return;
  }
  const entry = fieldEntry(rule.field, context.map, context.scopeModels[depth - 1]);
  if (!entry) return;
  const value = rule.value;
  const insensitive = resolveCaseInsensitive(rule.caseInsensitive as boolean | undefined);
  const members = SET_OPERATORS.includes(operator) && Array.isArray(value);
  const refuse = (what: string) =>
    pushIssue(
      context,
      `${path}.value`,
      'unsupported_prisma_operator',
      noCompiledForm('toPrisma', what).message,
    );
  if (entry.isList && !members && Array.isArray(value) && value.includes(null))
    refuse(`A list holding null in '${rule.field}'`);
  else if (entry.isList && !members && insensitive && comparesText('text', value))
    refuse(`A case-insensitive comparison on the list '${rule.field}'`);
  else if (isJsonEntry(entry) && insensitive)
    refuse(`A case-insensitive comparison on the Json column '${rule.field}'`);
};

const validateValueShape = (
  shape: ValueShape,
  value: unknown,
  operator: string,
  path: string,
  context: ValidationContext,
  rawWhereEligible = false,
): void => {
  switch (shape) {
    case 'scalar':
    case 'string':
      if (shape === 'string' && typeof value !== 'string') {
        pushIssue(
          context,
          path,
          'invalid_string_value',
          `Operator '${operator}' requires a string value`,
        );
      }
      return;
    case 'ordered':
      if (!isOrderedValue(value)) {
        pushIssue(
          context,
          path,
          'invalid_ordered_value',
          `Operator '${operator}' requires a string, number, or Date value`,
        );
      }
      return;
    case 'array':
      if (!Array.isArray(value)) {
        pushIssue(
          context,
          path,
          'invalid_membership_value',
          `Operator '${operator}' requires an array value`,
        );
      }
      return;
    case 'pattern': {
      if (!(typeof value === 'string' || value instanceof RegExp)) {
        pushIssue(
          context,
          path,
          'invalid_pattern_value',
          `Operator '${operator}' requires a string or RegExp value`,
        );
        return;
      }
      const problem = patternProblem(
        value,
        context.target === 'toPrisma' && rawWhereEligible ? 'toSql' : context.target,
      );
      if (problem) pushIssue(context, path, 'unsupported_pattern', problem);
      return;
    }
    case 'range':
      try {
        readOrderedPair(value, operator);
      } catch (error) {
        pushIssue(context, path, 'invalid_range_value', (error as Error).message);
      }
      return;
  }
};

// A count or a relation aggregate compiles to a Prisma group step over the relation it names; the
// compiler's own path check says whether that relation can carry one (a list relation with its
// keys declared — not a Json list, nor an implicit many-to-many).
const validateGroupStep = (
  rule: Record<string, unknown>,
  path: string,
  context: ValidationContext,
  depth: number,
  kind: 'Count operators' | 'Aggregate rules',
): void => {
  const model = context.scopeModels[depth - 1];
  if (context.target !== 'toPrisma' || !context.map || !model || typeof rule.field !== 'string')
    return;
  // A mode with no compiled form is refused by its mode; it builds no step to check.
  const mode = (rule.aggregate as { mode?: unknown } | undefined)?.mode;
  if (kind === 'Aggregate rules' && !isCompiledAggregateMode(mode)) return;
  let target: string;
  try {
    target = groupPath(rule.field, context.map, model, kind).target;
  } catch (error) {
    pushIssue(context, `${path}.field`, 'unsupported_prisma_relation', (error as Error).message);
    return;
  }
  if (kind === 'Count operators') return;
  // An aggregate groups a numeric column of the related rows, as stored: Prisma can't cast it.
  const itemField = (rule.aggregate as { field?: unknown } | undefined)?.field;
  const problem =
    typeof itemField === 'string' && itemField !== ''
      ? aggregateItemProblem(context.map, target, itemField)
      : aggregateFieldRequired().message;
  if (problem)
    pushIssue(context, `${path}.aggregate.field`, 'unsupported_prisma_aggregate_field', problem);
};

// What an aggregate reads, whether a rule compares it or a value expression returns it: its list
// field, window, `aggregate.field` and condition. Returns the `aggregate` object, or null when it
// is malformed.
const validateAggregateReads = (
  rule: Record<string, unknown>,
  path: string,
  context: ValidationContext,
  depth: number,
): Record<string, unknown> | null => {
  validateGroupStep(rule, path, context, depth, 'Aggregate rules');
  validateWindow(rule, path, context, depth);

  if (typeof rule.field !== 'string') {
    pushIssue(context, `${path}.field`, 'field_required', 'Aggregate rule requires a string field');
  }
  validateField(rule, path, context, depth);

  if (!isPlainObject(rule.aggregate)) {
    pushIssue(context, `${path}.aggregate`, 'invalid_aggregate', 'aggregate must be an object');
    return null;
  }

  const agg = rule.aggregate as Record<string, unknown>;
  refuseUnknownKeys(agg, AGGREGATE_KEYS, 'aggregate', `${path}.aggregate`, context);
  if ('field' in agg && agg.field !== undefined && typeof agg.field !== 'string') {
    pushIssue(
      context,
      `${path}.aggregate.field`,
      'invalid_aggregate_field',
      'aggregate.field must be a string',
    );
  }

  if ('condition' in rule && rule.condition !== undefined) {
    if (context.target === 'toSql') {
      pushIssue(
        context,
        `${path}.condition`,
        'unsupported_sql_aggregate_condition',
        `Aggregate condition filtering is not supported by toSql(); use check() or toPrisma()`,
      );
    }
    enterScope(context, depth, rule.field, true);
    validateCondition(rule.condition, `${path}.condition`, context, depth + 1);
  }
  return agg;
};

// A numeric aggregate's column and coerceType (shared by aggregate rules and value expressions):
// sum / avg read numeric columns (and Json on check() / toSql()), or parse items through a numeric
// coerceType that can read what the map says they hold (`coerces`).
const validateAggregateKind = (
  rule: Record<string, unknown>,
  path: string,
  context: ValidationContext,
  depth: number,
  mode: unknown,
): void => {
  if (!isNumericAggregateMode(mode)) return;

  const { coerceType } = rule;
  const map = context.map;
  const rawField = typeof rule.field === 'string' ? rule.field : undefined;
  const scoped = rawField ? parseScopeRef(rawField) : null;
  const scopeModel =
    scoped !== null ? context.scopeModels[depth - scoped.depth] : context.scopeModels[depth - 1];
  const field = scoped !== null ? scoped.path : rawField;
  const target = map && scopeModel && field ? relationTarget(field, map, scopeModel) : undefined;

  // validateGroupStep already reported any non-numeric relation column on toPrisma.
  if (coerceType === undefined && context.target === 'toPrisma' && target) return;

  const itemField = (rule.aggregate as { field?: unknown } | undefined)?.field;
  let item: ReturnType<typeof fieldEntry>;
  if (map && scopeModel && field) {
    if (target) {
      item = typeof itemField === 'string' ? fieldEntry(itemField, map, target) : undefined;
    } else {
      item = fieldEntry(field, map, scopeModel);
    }
  }

  if (target && item && !isRelationEntry(item) && item.isList) {
    pushIssue(
      context,
      `${path}.aggregate.field`,
      'invalid_aggregate_field',
      `'${String(itemField)}' is not one value per row`,
    );
    return;
  }

  const storedKind = item && !isRelationEntry(item) ? (valueKind(item) ?? null) : null;
  const issue = numericAggregateKindIssue(
    mode,
    storedKind,
    coerceType,
    target ? `${path}.aggregate.field` : `${path}.field`,
    `${path}.coerceType`,
  );
  if (issue) context.errors.push(issue);
};

/** The issue with a `coerceType` that is not a field kind's name; null when it is one. */
export const coerceTypeNameIssue = (coerceType: unknown, path: string): ValidationIssue | null =>
  isFieldKind(coerceType)
    ? null
    : {
        path,
        code: 'invalid_coerce_type',
        message: `coerceType must be one of: ${Object.keys(FieldKind).join(', ')}`,
      };

// Whether a node's coerceType, when it names one, is a field kind.
const validateCoerceTypeName = (
  node: Record<string, unknown>,
  path: string,
  context: ValidationContext,
): boolean => {
  if (node.coerceType === undefined) return true;
  const issue = coerceTypeNameIssue(node.coerceType, `${path}.coerceType`);
  if (issue) context.errors.push(issue);
  return issue === null;
};

// A pick compares the picked value as a field holding it is compared: by the operator's own value
// shape, a null against equals / notEquals the is-null sentinel. A list pick's contains /
// notContains ask for a member, any one value.
const validatePickValue = (
  rule: Record<string, unknown>,
  path: string,
  context: ValidationContext,
  depth: number,
  list: boolean,
): void => {
  const operator = rule.operator as Operator;
  if (NO_VALUE_OPERATORS.includes(operator)) {
    forbidValueAndPath(rule, path, context);
    return;
  }
  if (validateSource(rule, path, context, depth, true) === null) return;
  if (typeof rule.path === 'string' || typeof rule.bind === 'string') return;
  if (list) {
    if (Array.isArray(rule.value))
      pushIssue(
        context,
        `${path}.value`,
        'invalid_aggregate_value',
        `'${operator}' asks whether the picked values hold one value, not a list`,
      );
    return;
  }
  validateValueShape(
    getValueShape(operator, 'field'),
    rule.value,
    operator,
    `${path}.value`,
    context,
  );
};

const validateAggregateRule = (
  rule: Record<string, unknown>,
  path: string,
  context: ValidationContext,
  depth: number,
): void => {
  const agg = validateAggregateReads(rule, path, context, depth);
  if (!agg) return;
  if (!AGGREGATE_MODES.includes(agg.mode as AggregateMode))
    pushIssue(
      context,
      `${path}.aggregate.mode`,
      'invalid_aggregate_mode',
      unknownAggregateMode(agg.mode).message,
    );
  else if (context.target !== 'check' && !isCompiledAggregateMode(agg.mode))
    pushIssue(
      context,
      `${path}.aggregate.mode`,
      `unsupported_${targetSlug(context.target)}_aggregate_mode`,
      aggregateModeNotCompiled(agg.mode, context.target).message,
    );

  const pick = agg.mode === 'pick';
  // A pick reads each picked value as its coerceType: any kind.
  if (pick) validateCoerceTypeName(rule, path, context);
  else validateAggregateKind(rule, path, context, depth, agg.mode);

  const list = pick && !picksOne(rule as WindowFields);
  const operators = getAggregateOperators(pick ? 'pick' : undefined, { list });
  if (!operators.includes(rule.operator as Operator)) {
    pushIssue(
      context,
      `${path}.operator`,
      'invalid_aggregate_operator',
      pick
        ? `A ${list ? 'list pick (any take but 1)' : 'pick'} only supports: ${operators.join(', ')}`
        : `Aggregate rules only support: ${operators.join(', ')}`,
    );
    return;
  }
  if (pick) {
    validatePickValue(rule, path, context, depth, list);
    return;
  }
  if (NO_VALUE_OPERATORS.includes(rule.operator as string)) {
    forbidValueAndPath(rule, path, context);
    return;
  }

  if (context.target === 'toPrisma' && typeof rule.path === 'string') {
    pushIssue(
      context,
      `${path}.path`,
      'unsupported_prisma_aggregate_path',
      aggregatePathUnsupported(rule.path).message,
    );
  }

  // The comparison column is judged above, as a field rule's is by validateFieldRule.
  if (validateSource(rule, path, context, depth, true) === null) return;
  if (typeof rule.path === 'string' || typeof rule.bind === 'string') return;

  const value = rule.value;
  if (RANGE_OPERATORS.includes(rule.operator as string)) {
    if (!isNumericRange(value)) {
      pushIssue(
        context,
        `${path}.value`,
        'invalid_range_value',
        `Operator '${rule.operator}' requires a two-item numeric range`,
      );
    }
  } else {
    // Against null, equals / notEquals ask whether the aggregate has a number, as on a field.
    const isNullSentinel = value === null && EQUALITY_OPERATORS.includes(rule.operator as Operator);
    if (typeof value !== 'number' && !isNullSentinel) {
      pushIssue(
        context,
        `${path}.value`,
        'invalid_aggregate_value',
        `Aggregate rule value must be a number`,
      );
    }
  }
};

const validateArrayRule = (
  rule: Record<string, unknown>,
  path: string,
  context: ValidationContext,
  depth: number,
): void => {
  if (typeof rule.field !== 'string') {
    if (context.target !== 'check') {
      pushIssue(
        context,
        `${path}.field`,
        'field_required',
        'Array rule requires a string field for this target',
      );
    }
  }
  validateField(rule, path, context, depth);

  validateWindow(rule, path, context, depth);

  if (typeof rule.arrayOperator !== 'string' || !catalogEntry(rule.arrayOperator, 'array')) {
    pushIssue(
      context,
      `${path}.arrayOperator`,
      'invalid_array_operator',
      unknownOperator(rule.arrayOperator, 'array').message,
    );
    return;
  }

  const operator = rule.arrayOperator as ArrayOperator;
  const inStep = arrayCountsInAStep(rule, context.target);
  if (inStep) validateGroupStep(rule, path, context, depth, 'Count operators');
  // An array a column holds (a scalar list, a Json array) has no Prisma filter over its elements:
  // only its unfiltered emptiness compiles.
  const held =
    context.target === 'toPrisma' && context.map && typeof rule.field === 'string'
      ? fieldEntry(rule.field, context.map, context.scopeModels[depth - 1])
      : undefined;
  if (
    held &&
    !isRelationEntry(held) &&
    ((operator !== 'empty' && operator !== 'notEmpty') || rule.filter !== undefined)
  )
    pushIssue(
      context,
      `${path}.arrayOperator`,
      'unsupported_prisma_array_operator',
      noCompiledForm('toPrisma', `'${operator}' over the array column '${rule.field}'`).message,
    );

  if (!isOperatorSupportedForTarget(operator, 'array', context.target)) {
    pushIssue(
      context,
      `${path}.arrayOperator`,
      `unsupported_${targetSlug(context.target)}_array_operator`,
      `Array operator '${operator}' is not supported by ${context.target}()`,
    );
  }

  // What the operator reads, as the catalog says: nothing, a predicate per element, or a count of
  // the elements that match.
  const shape = getValueShape(operator as ArrayOperator, 'array');
  const hasCondition = rule.condition !== undefined;
  const refuseCount = (): void => {
    if (rule.count !== undefined)
      pushIssue(
        context,
        `${path}.count`,
        'unexpected_count',
        `Array operator '${operator}' does not accept count`,
      );
  };
  if (shape === 'none') {
    if (hasCondition)
      pushIssue(
        context,
        `${path}.condition`,
        'unexpected_condition',
        `Array operator '${operator}' does not accept condition`,
      );
    refuseCount();
  } else if (shape === 'predicate') {
    if (hasCondition) {
      enterScope(context, depth, rule.field);
      validateCondition(rule.condition, `${path}.condition`, context, depth + 1);
    } else
      pushIssue(
        context,
        `${path}.condition`,
        'missing_condition',
        conditionRequired(operator).message,
      );
    refuseCount();
  } else if (shape === 'count') {
    // Every rail requires both (check, and toPrisma's count step; toSql refuses the operator).
    if (typeof rule.count !== 'number')
      pushIssue(context, `${path}.count`, 'missing_count', countRequired(operator).message);
    else if (
      rule.count !== undefined &&
      !(typeof rule.count === 'number' && Number.isInteger(rule.count) && rule.count >= 0)
    )
      pushIssue(
        context,
        `${path}.count`,
        'invalid_count',
        'count must be a non-negative whole number',
      );
    if (hasCondition) {
      enterScope(context, depth, rule.field, inStep);
      validateCondition(rule.condition, `${path}.condition`, context, depth + 1);
    } else
      pushIssue(
        context,
        `${path}.condition`,
        'missing_condition',
        conditionRequired(operator).message,
      );
  }
};

const validateDateRule = (
  rule: Record<string, unknown>,
  path: string,
  context: ValidationContext,
  depth: number,
): void => {
  if (typeof rule.field !== 'string') {
    pushIssue(context, `${path}.field`, 'field_required', 'Date rule requires a string field');
  }
  validateField(rule, path, context, depth);

  if (typeof rule.dateOperator !== 'string' || !catalogEntry(rule.dateOperator, 'date')) {
    pushIssue(
      context,
      `${path}.dateOperator`,
      'invalid_date_operator',
      unknownOperator(rule.dateOperator, 'date').message,
    );
    return;
  }

  const operator = rule.dateOperator as DateOperator;
  const terminal = rawWhereTerminalFor(rule, context, depth);
  const dateRawWhereTerminal = canRawWhereDateField(terminal, context.map) ? terminal : null;
  validateOffset(rule, 'date', operator, path, context, depth, dateRawWhereTerminal);
  const clockProblem = clockFloorProblem(rule.value, writtenOffset(rule.offset));
  if (clockProblem) pushIssue(context, path, 'clock_unit_below_floor', clockProblem);

  const rawWhereDateOpSupported =
    dateRawWhereTerminal !== null && isOperatorSupportedForTarget(operator, 'date', 'toSql');
  if (!isOperatorSupportedForTarget(operator, 'date', context.target) && !rawWhereDateOpSupported) {
    pushIssue(
      context,
      `${path}.dateOperator`,
      `unsupported_${targetSlug(context.target)}_date_operator`,
      `Date operator '${operator}' is not supported by ${context.target}()`,
    );
  }

  const shape = getValueShape(operator, 'date');

  if (shape === 'dayList') {
    if (validateSource(rule, path, context, depth) !== 'value') return;
    const days = rule.value;
    if (!Array.isArray(days) || !days.every((day) => typeof day === 'string' && isDayName(day)))
      pushIssue(
        context,
        `${path}.value`,
        'invalid_day_list',
        `Date operator '${operator}' requires an array of day names (${DAY_NAMES.join(', ')})`,
      );
    return;
  }

  const allowDateColumnCompare = comparatorOf(operator, 'date') !== undefined;
  if (validateSource(rule, path, context, depth, allowDateColumnCompare) === null) return;
  rejectSqlRowRange(rule, operator, path, context);
  if (context.target === 'toPrisma' && typeof rule.path === 'string' && allowDateColumnCompare) {
    const compare = dateColumnCompare(
      rule as unknown as DateRule,
      context.map,
      context.scopeModels[depth - 1],
      { nested: depth > 1, inStep: context.stepScopes[depth - 1] === true },
    );
    if ('problem' in compare) {
      const rawWhereSupported = canRawWhereDateColumnCompare(
        rule,
        dateRawWhereTerminal,
        context.map,
        context.scopeModels[depth - 1],
        depth > 1,
      );
      if (!rawWhereSupported) {
        pushIssue(
          context,
          `${path}.path`,
          'unsupported_prisma_path',
          columnCompareError(rule.path, compare.problem).message,
        );
      }
    }
  }
  if (typeof rule.path === 'string' || typeof rule.bind === 'string') return;

  // Structured date expressions: ago/ahead, this/last/next, start/end.
  if (isDateExpr(rule.value)) {
    validateDateExpr(rule.value, operator, `${path}.value`, context, depth, dateRawWhereTerminal);
    return;
  }

  if (WINDOW_OPERATORS.includes(operator)) {
    // The range operators only accept an expression range (period or rolling), not a literal pair.
    pushIssue(context, `${path}.value`, 'invalid_date_range', rangeExprRequired(operator).message);
    return;
  }

  if (shape === 'dateRange') {
    if (!isDateRangeOrExprPair(rule.value)) {
      pushIssue(
        context,
        `${path}.value`,
        'invalid_date_range',
        `Date operator '${operator}' requires a two-item date range`,
      );
      return;
    }
    (rule.value as unknown[]).forEach((item, i) => {
      if (isDateExpr(item)) {
        validateDateExpr(
          item,
          operator,
          `${path}.value[${i}]`,
          context,
          depth,
          dateRawWhereTerminal,
        );
      } else if (isOrderedValue(item) && !isValid(parseDateValue(item, DEFAULT_ZONE))) {
        pushIssue(
          context,
          `${path}.value[${i}]`,
          'invalid_date_value',
          `Date operator '${operator}' value '${String(item)}' does not parse as a date`,
        );
      }
    });
    return;
  }

  if (!isOrderedValue(rule.value)) {
    pushIssue(
      context,
      `${path}.value`,
      'invalid_date_value',
      `Date operator '${operator}' requires a date-like value`,
    );
    return;
  }

  // A date-like value must actually parse — a string that survives validation but
  // fails the compilers/check() would persist clean and then fail at evaluation.
  if (!isValid(parseDateValue(rule.value, DEFAULT_ZONE))) {
    pushIssue(
      context,
      `${path}.value`,
      'invalid_date_value',
      `Date operator '${operator}' value '${String(rule.value)}' does not parse as a date`,
    );
  }
};

// --- Date-expression validation ---
const validateRelativeUnits = (
  units: unknown,
  path: string,
  context: ValidationContext,
  depth: number,
  terminal: RawWhereTerminal | null = null,
): void => {
  if (!isPlainObject(units) || Object.keys(units).length === 0) {
    pushIssue(
      context,
      path,
      'invalid_relative_units',
      'Relative offset requires at least one unit',
    );
    return;
  }
  for (const [key, magnitude] of Object.entries(units)) {
    if (!isRelativeUnit(key)) {
      pushIssue(
        context,
        `${path}.${key}`,
        'invalid_relative_unit',
        `Unknown relative unit '${key}'`,
      );
      continue;
    }
    // An amount is a literal number or a value source; a `{ value }` is checked like a literal.
    refuseUnknownKeys(magnitude, SOURCE_KEYS, 'a unit amount', `${path}.${key}`, context);
    const allowPath =
      isPlainObject(magnitude) &&
      typeof (magnitude as Record<string, unknown>).path === 'string' &&
      canRawWherePath(
        (magnitude as Record<string, unknown>).path as string,
        terminal,
        context,
        depth,
        false,
      );
    const form = isPlainObject(magnitude)
      ? validateSource(magnitude, `${path}.${key}`, context, depth, allowPath)
      : 'literal';
    if (form === null || form === 'path' || form === 'bind') continue;
    const amount = form === 'value' ? (magnitude as Record<string, unknown>).value : magnitude;
    const problem = unitAmountProblem(amount, key);
    if (problem) pushIssue(context, `${path}.${key}`, 'invalid_relative_magnitude', problem);
  }
};

const validatePeriodUnit = (unit: unknown, path: string, context: ValidationContext): void => {
  if (typeof unit !== 'string' || !PERIOD_UNITS.includes(unit)) {
    pushIssue(context, path, 'invalid_period_unit', `Unknown period unit '${String(unit)}'`);
  }
};

const validateDateExpr = (
  expr: DateExpr,
  operator: DateOperator | undefined,
  path: string,
  context: ValidationContext,
  depth: number,
  terminal: RawWhereTerminal | null = null,
): void => {
  if (Object.keys(expr).length !== 1) {
    pushIssue(
      context,
      path,
      'invalid_date_expression',
      'A date expression takes one key (ago, ahead, this, last, next, start, or end)',
    );
    return;
  }
  const isRange = operator !== undefined && WINDOW_OPERATORS.includes(operator);

  const rolling = rollingShift(expr);
  if (rolling) {
    validateRelativeUnits(rolling[0], path, context, depth, terminal);
    return;
  }

  if (isPeriodExpr(expr)) {
    validatePeriodUnit(namedPeriod(expr), path, context);
    return;
  }

  if (isEdgeExpr(expr)) {
    if (isRange) {
      pushIssue(context, path, 'invalid_date_range', rangeExprRequired(operator).message);
      return;
    }
    const period = edgePeriod(expr);
    if (!isPlainObject(period) || !isPeriodExpr(period) || Object.keys(period).length !== 1) {
      pushIssue(context, path, 'invalid_period_unit', `start/end requires a this/last/next period`);
      return;
    }
    validatePeriodUnit(namedPeriod(period), path, context);
    return;
  }

  pushIssue(context, path, 'invalid_date_expression', 'Unrecognized date expression');
};

const forbidValueAndPath = (
  rule: Record<string, unknown>,
  path: string,
  context: ValidationContext,
): void => {
  if ('value' in rule && rule.value !== undefined) {
    pushIssue(context, `${path}.value`, 'unexpected_value', 'Rule does not accept value');
  }
  if ('path' in rule && rule.path !== undefined) {
    pushIssue(context, `${path}.path`, 'unexpected_path', 'Rule does not accept path');
  }
  if ('bind' in rule && rule.bind !== undefined) {
    pushIssue(context, `${path}.bind`, 'unexpected_bind', 'Rule does not accept bind');
  }
};

const targetSlug = (target: RuleTarget): string => {
  if (target === 'toPrisma') return 'prisma';
  if (target === 'toSql') return 'sql';
  return 'check';
};

const isPlainObject = (value: unknown): value is Record<string, unknown> =>
  isPlainObjectLodash(value);

const isNumericRange = (value: unknown): value is [number, number] =>
  Array.isArray(value) &&
  value.length === 2 &&
  typeof value[0] === 'number' &&
  typeof value[1] === 'number';

const isDateRangeOrExprPair = (value: unknown): boolean =>
  Array.isArray(value) &&
  value.length === 2 &&
  (isOrderedValue(value[0]) || isDateExpr(value[0])) &&
  (isOrderedValue(value[1]) || isDateExpr(value[1]));

const arrayCountsInAStep = (
  rule: Record<string, unknown>,
  target: ValidationContext['target'],
): boolean => {
  if (target === 'toPrisma' && hasWindow(rule as WindowFields)) {
    const rewritten = windowRewrite(rule as unknown as ArrayRule);
    if (conditionShape(rewritten) === 'array') {
      return countsInAStep(rewritten as ArrayRule);
    }
    if (rewritten !== null) return false;
  }
  return countsInAStep(rule);
};

const validateWindow = (
  rule: Record<string, unknown>,
  path: string,
  context: ValidationContext,
  depth: number,
): void => {
  const windowed = hasWindow(rule as WindowFields);

  if (windowed && context.target !== 'check') {
    // toPrisma compiles a filter-only window and the extremal (take:1, aligned) one.
    const eligible =
      context.target === 'toPrisma' && windowRewrite(rule as unknown as ArrayRule) !== null;
    if (!eligible) {
      pushIssue(
        context,
        path,
        `unsupported_${targetSlug(context.target)}_window`,
        windowUnsupported(context.target).message,
      );
    }
  }

  if ('filter' in rule && rule.filter !== undefined) {
    enterScope(
      context,
      depth,
      rule.field,
      'aggregate' in rule || arrayCountsInAStep(rule, context.target),
    );
    validateCondition(rule.filter, `${path}.filter`, context, depth + 1);
  }

  if ('orderBy' in rule && rule.orderBy !== undefined) {
    // An empty orderBy orders nothing: no window, as hasWindow reads it.
    context.errors.push(...orderByShapeIssues(rule.orderBy, `${path}.orderBy`));
  }

  for (const key of ['take', 'skip'] as const) {
    if (key in rule && rule[key] !== undefined) {
      const v = rule[key];
      if (typeof v !== 'number' || !Number.isInteger(v) || v < 0) {
        pushIssue(
          context,
          `${path}.${key}`,
          `invalid_window_${key}`,
          `${key} must be a non-negative integer`,
        );
      }
    }
  }
};

const pushIssue = (
  context: ValidationContext,
  path: string,
  code: string,
  message: string,
): void => {
  context.errors.push({ path, code, message });
};
