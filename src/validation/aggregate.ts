import {
  aggregateModeNotCompiled,
  aggregatePathUnsupported,
  unknownAggregateMode,
} from '../errors';
import { isRelationEntry } from '../fieldMap/entry';
import { valueKind } from '../fieldMap/shape';
import { fieldEntry, relationTarget } from '../fieldMap/walk';
import type { Operator } from '../operator';
import {
  AGGREGATE_MODES,
  EQUALITY_OPERATORS,
  getAggregateOperators,
  getValueShape,
  isCompiledAggregateMode,
  isNumericAggregateMode,
  NO_VALUE_OPERATORS,
  RANGE_OPERATORS,
} from '../operatorCatalog';
import { parseScopeRef } from '../scope';
import type { AggregateMode, WindowFields } from '../types';
import { numericAggregateKindIssue } from '../value/aggregateType';
import { picksOne } from '../window';
import { validateCoerceTypeName } from './coerceType';
import { validateCondition } from './condition';
import { enterScope, pushIssue, refuseUnknownKeys, targetSlug } from './context';
import { validateGroupStep } from './groupStep';
import { isPlainObject } from './plainObject';
import type { ValidationContext } from './types';
import { validateValueShape } from './valueShape';
import { forbidValueAndPath, validateField, validateSource } from './valueSource';
import { validateWindow } from './window';

const AGGREGATE_KEYS = ['mode', 'field'];

// What an aggregate reads, whether a rule compares it or a value expression returns it: its list
// field, window, `aggregate.field` and condition. Returns the `aggregate` object, or null when it
// is malformed.
export const validateAggregateReads = (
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
export const validateAggregateKind = (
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

export const validateAggregateRule = (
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

const isNumericRange = (value: unknown): value is [number, number] =>
  Array.isArray(value) &&
  value.length === 2 &&
  typeof value[0] === 'number' &&
  typeof value[1] === 'number';
