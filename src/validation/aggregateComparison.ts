import { aggregatePathUnsupported } from '../errors';
import type { Operator } from '../operator';
import {
  EQUALITY_OPERATORS,
  getAggregateOperators,
  getValueShape,
  NO_VALUE_OPERATORS,
  RANGE_OPERATORS,
} from '../operatorCatalog';
import type { AggregateMode, WindowFields } from '../types';
import { picksOne } from '../window';
import { pushIssue } from './context';
import type { ValidationContext } from './types';
import { validateValueShape } from './valueShape';
import { refuseValueSource, validateSource } from './valueSource';

// What an aggregate rule compares its value with. A sum or an average compares as a number, a pick
// of one as a field holding that value, and a pick of many as a list.
export const validateAggregateComparison = (
  rule: Record<string, unknown>,
  mode: AggregateMode,
  path: string,
  context: ValidationContext,
  depth: number,
): void => {
  const pick = mode === 'pick';
  const listPick = pick && !picksOne(rule as WindowFields);
  const operator = rule.operator as Operator;

  const operators = getAggregateOperators(mode, { list: listPick });
  if (!operators.includes(operator)) {
    let subject = 'Aggregate rules only support';
    if (pick) subject = 'A pick only supports';
    if (listPick) subject = 'A list pick (any take but 1) only supports';
    pushIssue(
      context,
      `${path}.operator`,
      'invalid_aggregate_operator',
      `${subject}: ${operators.join(', ')}`,
    );
    return;
  }
  if (NO_VALUE_OPERATORS.includes(operator)) {
    refuseValueSource(rule, path, context);
    return;
  }

  // toPrisma compares an aggregate with a value, never a column. It refuses a pick by its mode.
  if (context.target === 'toPrisma' && !pick && typeof rule.path === 'string')
    pushIssue(
      context,
      `${path}.path`,
      'unsupported_prisma_aggregate_path',
      aggregatePathUnsupported(rule.path).message,
    );
  if (validateSource(rule, path, context, depth, true) !== 'value') return;

  const { value } = rule;
  const at = `${path}.value`;
  if (listPick) validateMember(value, operator, at, context);
  else if (pick) validateValueShape(getValueShape(operator, 'field'), value, operator, at, context);
  else validateNumber(value, operator, at, context);
};

// `contains` / `notContains` ask a list for one member.
const validateMember = (
  value: unknown,
  operator: string,
  path: string,
  context: ValidationContext,
): void => {
  if (Array.isArray(value))
    pushIssue(
      context,
      path,
      'invalid_aggregate_value',
      `'${operator}' asks whether the picked values hold one value, not a list`,
    );
};

// A range takes two numbers; `equals` / `notEquals` take null too, as on a field.
const validateNumber = (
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
  if (typeof value === 'number') return;
  if (value === null && EQUALITY_OPERATORS.includes(operator)) return;
  pushIssue(context, path, 'invalid_aggregate_value', 'Aggregate rule value must be a number');
};

const isNumericRange = (value: unknown): boolean =>
  Array.isArray(value) &&
  value.length === 2 &&
  typeof value[0] === 'number' &&
  typeof value[1] === 'number';
