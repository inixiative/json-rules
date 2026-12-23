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
import { fieldScopeRef } from '../scope';
import type { AggregateMode, WindowFields } from '../types';
import { numericAggregateKindIssue } from '../value/aggregateType';
import { picksOne } from '../window';
import { validateCoerceTypeName } from './coerceType';
import { validateCondition } from './condition';
import { enterScope, pushIssue, refuseUnknownKeys, targetSlug } from './context';
import { validateGroupStep } from './groupStep';
import { isPlainObject } from './plainObject';
import { validateFieldRef } from './ref';
import type { ValidationContext } from './types';
import { validateValueShape } from './valueShape';
import { refuseValueSource, validateSource } from './valueSource';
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

  validateFieldRef(rule, 'Aggregate rule requires a string field', path, context, depth);

  if (!isPlainObject(rule.aggregate)) {
    pushIssue(context, `${path}.aggregate`, 'invalid_aggregate', 'aggregate must be an object');
    return null;
  }

  const agg = rule.aggregate;
  refuseUnknownKeys(agg, AGGREGATE_KEYS, 'aggregate', `${path}.aggregate`, context);
  if (agg.field !== undefined && typeof agg.field !== 'string') {
    pushIssue(
      context,
      `${path}.aggregate.field`,
      'invalid_aggregate_field',
      'aggregate.field must be a string',
    );
  }

  if (rule.condition !== undefined) {
    if (context.target === 'toSql')
      pushIssue(
        context,
        `${path}.condition`,
        'unsupported_sql_aggregate_condition',
        'Aggregate condition filtering is not supported by toSql(); use check() or toPrisma()',
      );
    enterScope(context, depth, rule.field, true);
    validateCondition(rule.condition, `${path}.condition`, context, depth + 1);
  }
  return agg;
};

// A numeric aggregate's column and coerceType (shared by aggregate rules and value expressions):
// sum / avg read numeric columns (and Json on check() / toSql()), or parse items through a numeric
// coerceType that can read what the map says they hold (`coerces`).
export const validateNumericAggregateKind = (
  rule: Record<string, unknown>,
  path: string,
  context: ValidationContext,
  depth: number,
  mode: 'sum' | 'avg',
): void => {
  const { coerceType } = rule;
  const { map } = context;
  const ref = typeof rule.field === 'string' ? rule.field : '';
  const { depth: scope, path: field } = fieldScopeRef(ref);
  const model = context.scopeModels[depth - scope];
  const target = map && model ? relationTarget(field, map, model) : null;

  // validateGroupStep already reported any non-numeric relation column on toPrisma.
  if (coerceType === undefined && context.target === 'toPrisma' && target) return;

  const itemField = (rule.aggregate as { field?: unknown } | undefined)?.field;
  const itemRef = target ? itemField : field;
  const item = typeof itemRef === 'string' ? fieldEntry(itemRef, map, target ?? model) : undefined;

  if (target && item?.isList && !isRelationEntry(item)) {
    pushIssue(
      context,
      `${path}.aggregate.field`,
      'invalid_aggregate_field',
      `'${String(itemField)}' is not one value per row`,
    );
    return;
  }

  const issue = numericAggregateKindIssue(
    mode,
    (item && valueKind(item)) ?? null,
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
  value: unknown,
  operator: string,
  list: boolean,
  path: string,
  context: ValidationContext,
): void => {
  if (!list) {
    validateValueShape(getValueShape(operator, 'field'), value, operator, path, context);
    return;
  }
  if (Array.isArray(value))
    pushIssue(
      context,
      path,
      'invalid_aggregate_value',
      `'${operator}' asks whether the picked values hold one value, not a list`,
    );
};

// A sum or an average compares with a number, a range with two. Against null, equals / notEquals
// ask whether there is one, as on a field.
const validateNumberValue = (
  value: unknown,
  operator: string,
  path: string,
  context: ValidationContext,
): void => {
  if (RANGE_OPERATORS.includes(operator)) {
    if (!isNumericRange(value))
      pushIssue(
        context,
        path,
        'invalid_range_value',
        `Operator '${operator}' requires a two-item numeric range`,
      );
    return;
  }
  if (typeof value === 'number' || (value === null && EQUALITY_OPERATORS.includes(operator)))
    return;
  pushIssue(context, path, 'invalid_aggregate_value', 'Aggregate rule value must be a number');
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
  else if (isNumericAggregateMode(agg.mode))
    validateNumericAggregateKind(rule, path, context, depth, agg.mode);

  const operator = rule.operator as Operator;
  const list = pick && !picksOne(rule as WindowFields);
  const operators = getAggregateOperators(agg.mode as AggregateMode, { list });
  if (!operators.includes(operator)) {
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
  if (NO_VALUE_OPERATORS.includes(operator)) {
    refuseValueSource(rule, path, context);
    return;
  }
  // toPrisma refuses a pick by its mode.
  if (!pick && context.target === 'toPrisma' && typeof rule.path === 'string')
    pushIssue(
      context,
      `${path}.path`,
      'unsupported_prisma_aggregate_path',
      aggregatePathUnsupported(rule.path).message,
    );

  // The comparison column is judged above, as a field rule's is by validateFieldRule.
  if (validateSource(rule, path, context, depth, true) !== 'value') return;
  if (pick) validatePickValue(rule.value, operator, list, `${path}.value`, context);
  else validateNumberValue(rule.value, operator, `${path}.value`, context);
};

const isNumericRange = (value: unknown): boolean =>
  Array.isArray(value) &&
  value.length === 2 &&
  typeof value[0] === 'number' &&
  typeof value[1] === 'number';
