import { isOrderedValue, readOrderedPair } from '../number';
import type { RuleTarget, ValueShape } from '../operatorCatalog';
import { patternProblem } from '../pattern';
import { pushIssue } from './context';
import type { ValidationContext } from './types';

// `target` is the engine that runs the operator: toSql for a toPrisma rule in a rawWhere leaf.
export const validateValueShape = (
  shape: ValueShape,
  value: unknown,
  operator: string,
  path: string,
  context: ValidationContext,
  target: RuleTarget = context.target,
): void => {
  const refuse = (code: string, needs: string): void =>
    pushIssue(context, path, code, `Operator '${operator}' requires ${needs}`);
  switch (shape) {
    case 'string':
      if (typeof value !== 'string') refuse('invalid_string_value', 'a string value');
      return;
    case 'ordered':
      if (!isOrderedValue(value))
        refuse('invalid_ordered_value', 'a string, number, or Date value');
      return;
    case 'array':
      if (!Array.isArray(value)) refuse('invalid_membership_value', 'an array value');
      return;
    case 'pattern': {
      if (typeof value !== 'string' && !(value instanceof RegExp)) {
        refuse('invalid_pattern_value', 'a string or RegExp value');
        return;
      }
      const problem = patternProblem(value, target);
      if (problem) pushIssue(context, path, 'unsupported_pattern', problem);
      return;
    }
    case 'range':
      try {
        readOrderedPair(value, operator);
      } catch (error) {
        pushIssue(context, path, 'invalid_range_value', (error as Error).message);
      }
  }
};
