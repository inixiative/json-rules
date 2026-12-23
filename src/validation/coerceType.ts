import { FieldKind, isFieldKind, isListKind } from '../operatorCatalog';
import type { ValidationContext, ValidationIssue } from './types';

/** The issue with a `coerceType` that is not a field kind's name; null when it is one. */
export const coerceTypeNameIssue = (coerceType: unknown, path: string): ValidationIssue | null =>
  isFieldKind(coerceType)
    ? null
    : {
        path,
        code: 'invalid_coerce_type',
        message: `coerceType must be one of: ${Object.keys(FieldKind).join(', ')}`,
      };

// Whether a node's coerceType, when it names one, is a field kind (or, where `lists`, a list).
export const validateCoerceTypeName = (
  node: Record<string, unknown>,
  path: string,
  context: ValidationContext,
  { lists = false }: { lists?: boolean } = {},
): boolean => {
  if (node.coerceType === undefined) return true;
  if (lists && isListKind(node.coerceType)) return true;
  const issue = coerceTypeNameIssue(node.coerceType, `${path}.coerceType`);
  if (issue) context.errors.push(issue);
  return issue === null;
};
