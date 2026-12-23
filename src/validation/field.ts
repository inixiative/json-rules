import { columnCompareProblem } from '../columnCompare';
import { resolveCaseInsensitive } from '../engineGlobals';
import { noCompiledForm, unknownOperator } from '../errors';
import { isJsonEntry } from '../fieldMap/entry';
import { comparesText } from '../fieldMap/shape';
import { fieldEntry } from '../fieldMap/walk';
import type { Operator } from '../operator';
import {
  CONTAINS_OPERATORS,
  catalogEntry,
  getValueShape,
  isOperatorSupportedForTarget,
  SET_OPERATORS,
} from '../operatorCatalog';
import { parseScopeRef } from '../scope';
import { columnCompare, columnCompareError } from '../toPrisma/columnRef';
import {
  canRawWhereFieldColumnCompare,
  canRawWhereLiteral,
} from '../toPrisma/rawWhere/capabilities';
import type { RawWhereTerminal } from '../toPrisma/rawWhere/terminal';
import type { Rule } from '../types';
import { validateCoerceTypeName } from './coerceType';
import { pushIssue, targetSlug } from './context';
import { validateOffset } from './offset';
import { rawWhereTerminalFor } from './rawWhere';
import type { ValidationContext } from './types';
import { validateValueShape } from './valueShape';
import {
  forbidValueAndPath,
  rejectSqlRowRange,
  validateField,
  validateSource,
} from './valueSource';

export const validateFieldRule = (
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
