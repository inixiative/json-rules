import { isPlainObject } from 'es-toolkit';
import { noCompiledForm } from '../errors';
import { holdsList, isRelationEntry } from '../fieldMap/entry';
import { validateCondition } from './condition';
import { enterScope, pushIssue, refuseUnknownKeys } from './context';
import { validateAggregateStep } from './groupStep';
import { ruleFieldEntry, validateFieldRef } from './ref';
import type { ValidationContext } from './types';
import { validateWindow } from './window';

// What an aggregate reads, whether a rule compares it or a value expression returns it: its list,
// window, `aggregate.field` and condition. Returns the `aggregate` object, or null when it is
// malformed.
export const validateAggregateReads = (
  rule: Record<string, unknown>,
  path: string,
  context: ValidationContext,
  depth: number,
): Record<string, unknown> | null => {
  validateAggregateStep(rule, path, context, depth);
  validateWindow(rule, path, context, depth);
  validateFieldRef(rule, 'Aggregate rule requires a string field', path, context, depth);

  const entry = ruleFieldEntry(rule, context, depth);
  if (context.target === 'toSql' && entry && !isRelationEntry(entry) && !holdsList(entry))
    pushIssue(
      context,
      `${path}.field`,
      'unsupported_sql_aggregate_field',
      noCompiledForm('toSql', `An aggregate over '${rule.field}'`, 'it is not a list').message,
    );

  const { aggregate, condition } = rule;
  const at = `${path}.aggregate`;
  if (!isPlainObject(aggregate)) {
    pushIssue(context, at, 'invalid_aggregate', 'aggregate must be an object');
    return null;
  }
  refuseUnknownKeys(aggregate, ['mode', 'field'], 'aggregate', at, context);
  if (aggregate.field !== undefined && typeof aggregate.field !== 'string')
    pushIssue(
      context,
      `${at}.field`,
      'invalid_aggregate_field',
      'aggregate.field must be a string',
    );

  if (condition === undefined) return aggregate;
  if (context.target === 'toSql')
    pushIssue(
      context,
      `${path}.condition`,
      'unsupported_sql_aggregate_condition',
      'Aggregate condition filtering is not supported by toSql(); use check() or toPrisma()',
    );
  enterScope(context, depth, rule.field, true);
  validateCondition(condition, `${path}.condition`, context, depth + 1);
  return aggregate;
};
