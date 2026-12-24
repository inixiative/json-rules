import { reportIssue } from './reportIssue.ts';
import type { CheckedLayer } from './types.ts';

/** The values a pick or an omit names: each one the enum declares, and one still allowed. */
export const validateEnumValues = (
  layer: CheckedLayer,
  path: string,
  values: readonly string[],
  declared: readonly string[],
  allowed: readonly string[],
): void => {
  for (const value of values) {
    if (!declared.includes(value))
      reportIssue(layer, path, {
        code: 'value_not_allowed',
        message: `'${value}' is not a known value of the enum`,
      });
    else if (!allowed.includes(value))
      reportIssue(layer, path, {
        code: 'not_visible',
        message: `'${value}' is not visible (not allowed by the inherited enum narrowing)`,
      });
  }
};
