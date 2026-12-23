import { isRelationEntry } from '../fieldMap/entry';
import { valueKind } from '../fieldMap/shape';
import type { FieldMapEntry } from '../fieldMap/types';
import { fieldEntry, relationTarget } from '../fieldMap/walk';
import { fieldScopeRef } from '../scope';
import { numericAggregateKindIssue } from '../value/aggregateType';
import { pushIssue } from './context';
import type { ValidationContext } from './types';

// A sum or an average adds numbers: `aggregate.field` on each related row, or each item of a list
// column. Its `coerceType` may read them from another kind.
export const validateNumericAggregateKind = (
  rule: Record<string, unknown>,
  mode: 'sum' | 'avg',
  path: string,
  context: ValidationContext,
  depth: number,
): void => {
  const { map, target } = context;
  const { field, coerceType } = rule;
  const list = fieldScopeRef(typeof field === 'string' ? field : '');
  const model = context.scopeModels[depth - list.depth];
  const relatedModel = map && model ? relationTarget(list.path, map, model) : null;

  const requireNumbers = (column: FieldMapEntry | undefined, at: string): void => {
    const storedKind = (column && valueKind(column)) ?? null;
    const issue = numericAggregateKindIssue(mode, storedKind, coerceType, at, `${path}.coerceType`);
    if (issue) context.errors.push(issue);
  };

  if (!relatedModel) {
    requireNumbers(fieldEntry(list.path, map, model), `${path}.field`);
    return;
  }

  // validateAggregateStep reports the related column on toPrisma, which reads it as stored.
  if (target === 'toPrisma' && coerceType === undefined) return;

  const at = `${path}.aggregate.field`;
  const { field: rowField } = rule.aggregate as { field?: unknown };
  const column = typeof rowField === 'string' ? fieldEntry(rowField, map, relatedModel) : undefined;
  if (column?.isList && !isRelationEntry(column)) {
    pushIssue(context, at, 'invalid_aggregate_field', `'${rowField}' is not one value per row`);
    return;
  }
  requireNumbers(column, at);
};
