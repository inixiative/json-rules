import { isOrderedValue, readOrderedPair } from '../number';
import type { ValueShape } from '../operatorCatalog';
import { patternProblem } from '../pattern';
import { pushIssue } from './context';
import type { ValidationContext } from './types';

export const validateValueShape = (
  shape: ValueShape,
  value: unknown,
  operator: string,
  path: string,
  context: ValidationContext,
  rawWhereEligible = false,
): void => {
  switch (shape) {
    case 'scalar':
    case 'string':
      if (shape === 'string' && typeof value !== 'string') {
        pushIssue(
          context,
          path,
          'invalid_string_value',
          `Operator '${operator}' requires a string value`,
        );
      }
      return;
    case 'ordered':
      if (!isOrderedValue(value)) {
        pushIssue(
          context,
          path,
          'invalid_ordered_value',
          `Operator '${operator}' requires a string, number, or Date value`,
        );
      }
      return;
    case 'array':
      if (!Array.isArray(value)) {
        pushIssue(
          context,
          path,
          'invalid_membership_value',
          `Operator '${operator}' requires an array value`,
        );
      }
      return;
    case 'pattern': {
      if (!(typeof value === 'string' || value instanceof RegExp)) {
        pushIssue(
          context,
          path,
          'invalid_pattern_value',
          `Operator '${operator}' requires a string or RegExp value`,
        );
        return;
      }
      const problem = patternProblem(
        value,
        context.target === 'toPrisma' && rawWhereEligible ? 'toSql' : context.target,
      );
      if (problem) pushIssue(context, path, 'unsupported_pattern', problem);
      return;
    }
    case 'range':
      try {
        readOrderedPair(value, operator);
      } catch (error) {
        pushIssue(context, path, 'invalid_range_value', (error as Error).message);
      }
      return;
  }
};
