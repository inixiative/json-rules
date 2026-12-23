import { isCompiledAggregateMode } from '../operatorCatalog';
import { aggregateFieldRequired, aggregateItemProblem } from '../toPrisma/aggregate';
import { groupPath } from '../toPrisma/groupStep';
import { pushIssue } from './context';
import type { ValidationContext } from './types';

// A count or a relation aggregate compiles to a Prisma group step over the rows it reads. Returns
// their model, or null when there is no step or its relation can't carry one, which the compiler's
// own path check reports (a Json list, an implicit many-to-many).
export const validateGroupStep = (
  rule: Record<string, unknown>,
  label: 'Count operators' | 'Aggregate rules',
  path: string,
  context: ValidationContext,
  depth: number,
): string | null => {
  const { map, target } = context;
  const model = context.scopeModels[depth - 1];
  if (target !== 'toPrisma' || !map || !model || typeof rule.field !== 'string') return null;
  try {
    return groupPath(rule.field, map, model, label).target;
  } catch (error) {
    pushIssue(context, `${path}.field`, 'unsupported_prisma_relation', (error as Error).message);
    return null;
  }
};

// An aggregate's step adds a numeric column of those rows, as stored: Prisma can't cast it.
export const validateAggregateStep = (
  rule: Record<string, unknown>,
  path: string,
  context: ValidationContext,
  depth: number,
): void => {
  const aggregate = rule.aggregate as { mode?: unknown; field?: unknown } | undefined;
  // A mode with no compiled form builds no step; validateAggregateRule refuses it.
  if (!isCompiledAggregateMode(aggregate?.mode)) return;
  const relatedModel = validateGroupStep(rule, 'Aggregate rules', path, context, depth);
  if (!relatedModel || !context.map) return;

  const rowField = aggregate?.field;
  const problem =
    typeof rowField === 'string' && rowField !== ''
      ? aggregateItemProblem(context.map, relatedModel, rowField)
      : aggregateFieldRequired().message;
  if (problem)
    pushIssue(context, `${path}.aggregate.field`, 'unsupported_prisma_aggregate_field', problem);
};
