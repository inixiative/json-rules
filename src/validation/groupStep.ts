import { isCompiledAggregateMode } from '../operatorCatalog';
import { aggregateFieldRequired, aggregateItemProblem } from '../toPrisma/aggregate';
import { groupPath } from '../toPrisma/groupStep';
import { pushIssue } from './context';
import type { ValidationContext } from './types';

// A count or a relation aggregate compiles to a Prisma group step over the relation it names; the
// compiler's own path check says whether that relation can carry one (a list relation with its
// keys declared — not a Json list, nor an implicit many-to-many).
export const validateGroupStep = (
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
