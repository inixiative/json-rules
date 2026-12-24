import { isJSONValue } from 'es-toolkit';
import { columnCompareProblem } from '../columnCompare';
import { resolveCaseInsensitive } from '../engineGlobals';
import { noCompiledForm, unknownOperator } from '../errors';
import { isJsonEntry, jsonTagOfEntry } from '../fieldMap/entry';
import { comparesText, fieldShape, isJsonShape, valueKind } from '../fieldMap/shape';
import { fieldEntry, type MapWalkResult, walkWith } from '../fieldMap/walk';
import { fitsItem } from '../lens/fieldFit';
import {
  CONTAINS_OPERATORS,
  catalogEntry,
  getValueShape,
  type RuleTarget,
  SET_OPERATORS,
} from '../operatorCatalog';
import { fieldScopeRef } from '../scope';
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
import { operatorCompiles, rawWhereTerminalFor } from './rawWhere';
import { validateFieldRef } from './ref';
import type { ValidationContext } from './types';
import { validateValueShape } from './valueShape';
import { refuseSqlRowRange, refuseValueSource, validateSource } from './valueSource';

export const validateFieldRule = (
  rule: Record<string, unknown>,
  path: string,
  context: ValidationContext,
  depth: number,
): void => {
  validateFieldRef(rule, 'Field rule requires a string field', path, context, depth);

  if (typeof rule.operator !== 'string' || !catalogEntry(rule.operator, 'field')) {
    pushIssue(
      context,
      `${path}.operator`,
      'invalid_operator',
      unknownOperator(rule.operator, 'field').message,
    );
    return;
  }

  const operator = rule.operator;
  const terminal = rawWhereTerminalFor(rule, context, depth);
  validateOffset(rule, 'field', operator, path, context, depth, terminal);

  if (!operatorCompiles(operator, 'field', terminal, context))
    pushIssue(
      context,
      `${path}.operator`,
      `unsupported_${targetSlug(context.target)}_operator`,
      `Operator '${operator}' is not supported by ${context.target}()`,
    );

  validateCoerceTypeName(rule, path, context);

  const shape = getValueShape(operator, 'field');

  if (shape === 'none') {
    refuseValueSource(rule, path, context);
    return;
  }

  const form = validateSource(rule, path, context, depth, true);
  if (form === null) return;
  refuseSqlRowRange(rule, operator, path, context);
  const model = context.scopeModels[depth - 1];
  const hasField = typeof rule.field === 'string';
  if (context.target === 'toPrisma' && hasField && typeof rule.path === 'string') {
    const nested = depth > 1;
    const compare = columnCompare(rule as unknown as Rule, context.map, model, {
      nested,
      inStep: context.stepScopes[depth - 1],
    });
    if (
      'problem' in compare &&
      !canRawWhereFieldColumnCompare(rule, terminal, context.map, model, nested)
    )
      pushIssue(
        context,
        `${path}.path`,
        'unsupported_prisma_path',
        columnCompareError(rule.path, compare.problem).message,
      );
  }
  if (context.target === 'toSql' && hasField && typeof rule.path === 'string') {
    const field = fieldEntry(rule.field as string, context.map, model);
    const column = fieldScopeRef(rule.path).path;
    const problem = columnCompareProblem(field, fieldEntry(column, context.map, model), operator);
    if (problem)
      pushIssue(context, `${path}.path`, 'unsupported_sql_path', `'${rule.path}': ${problem}`);
    // A substring, pattern or set is bound when toSql compiles; against a column there is no SQL
    // form — save a list holding a column's value (membership).
    if (
      ['array', 'pattern', 'string'].includes(shape) &&
      !(field?.isList && CONTAINS_OPERATORS.includes(operator))
    )
      pushIssue(
        context,
        `${path}.path`,
        'unsupported_sql_path',
        `'${operator}' against the column '${rule.path}' has no SQL form`,
      );
  }
  if (form !== 'value') return;
  validatePrismaLiteral(rule, operator, path, context, depth, terminal);

  // A rawWhere leaf compiles as SQL.
  const target = terminal ? 'toSql' : context.target;
  if (
    CONTAINS_OPERATORS.includes(operator) &&
    hasField &&
    takesItem(walkWith(rule.field as string, context.map, model), rule.value, target)
  )
    return;
  validateValueShape(shape, rule.value, operator, `${path}.value`, context, target);
};

/** Whether `contains` may look for `value` as a list's item: one that fits the items the map declares,
 *  any JSON value in Json of no known type, and a null in an undeclared field, which only check() finds. */
const takesItem = (
  walk: MapWalkResult | undefined,
  value: unknown,
  target: RuleTarget,
): boolean => {
  const shape = fieldShape(walk);
  if (shape === 'unknown') return value === null && target === 'check';
  if (!isJsonShape(shape) && shape !== 'list') return false;
  const entry = walk?.kind === 'direct' ? walk.entry : undefined;
  const tag = jsonTagOfEntry(entry);
  const kind = tag && 'type' in tag ? tag.type : entry && shape === 'list' && valueKind(entry);
  return kind ? fitsItem(value, kind) : isJSONValue(value);
};

// What toPrisma reads off a literal against the column it names, as its compile does: a list
// column's filters take no null element and no case-insensitive mode (a set of members excepted,
// which compiles to membership), and a case-insensitive comparison against Json has no exact form.
const validatePrismaLiteral = (
  rule: Record<string, unknown>,
  operator: string,
  path: string,
  context: ValidationContext,
  depth: number,
  terminal: RawWhereTerminal | null,
): void => {
  if (context.target !== 'toPrisma' || typeof rule.field !== 'string') return;
  const refuse = (what: string): void =>
    pushIssue(
      context,
      `${path}.value`,
      'unsupported_prisma_operator',
      noCompiledForm('toPrisma', what).message,
    );
  if (terminal) {
    if (!canRawWhereLiteral(rule, terminal, context.map))
      refuse(`A case-insensitive comparison of '${rule.field}' with a list holding objects`);
    return;
  }
  const entry = fieldEntry(rule.field, context.map, context.scopeModels[depth - 1]);
  if (!entry) return;
  const { value } = rule;
  const insensitive = resolveCaseInsensitive(rule.caseInsensitive as boolean | undefined);
  const comparesList = entry.isList && !(SET_OPERATORS.includes(operator) && Array.isArray(value));
  const looksForNull = value === null && CONTAINS_OPERATORS.includes(operator);
  if (comparesList && (looksForNull || (Array.isArray(value) && value.includes(null))))
    refuse(`A list holding null in '${rule.field}'`);
  else if (comparesList && insensitive && comparesText('text', value))
    refuse(`A case-insensitive comparison on the list '${rule.field}'`);
  else if (isJsonEntry(entry) && insensitive)
    refuse(`A case-insensitive comparison on the Json column '${rule.field}'`);
};
