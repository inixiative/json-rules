import { typeJsonRules } from '../lens/typeJsonRules';
import type { Condition } from '../types';
import { validateCondition } from './condition';
import { newContext } from './context';
import { withoutGuardedExclusions } from './guardedExclusions';
import { validatePositive } from './positive';
import { throwIfInvalid, validationResult } from './result';
import type { ValidateRuleOptions, ValidationIssue, ValidationResult } from './types';

export { coerceTypeNameIssue } from './coerceType';
export { refuseUnknownKeys } from './context';
export { throwIfInvalid, validationResult } from './result';
export type { ValidateRuleOptions, ValidationIssue, ValidationResult } from './types';
export {
  validateAggregateValue,
  validateDateExprValue,
  validateValueOffset,
  validateValueSource,
} from './valueExpression';

/** A rule's shape checked without data: every node well formed, and runnable on `target`
 *  (operators, windows, scope refs, patterns). */
export const validateRule = (
  condition: unknown,
  options: ValidateRuleOptions = {},
): ValidationResult => {
  const context = newContext(options);
  validateCondition(condition, '$', context, 1);
  if (options.positive)
    validatePositive(
      options.positive === 'guardedExclusions'
        ? withoutGuardedExclusions(condition as Condition)
        : condition,
      context,
    );
  const { target, map } = context;
  if (target !== 'check' && map && options.model && context.errors.length === 0) {
    const from = { mapName: '', modelName: options.model, relPath: [] };
    const { issues } = typeJsonRules(condition as Condition, { '': map }, from, target);
    context.errors.push(...issues);
  }
  return validationResult(context.errors);
};

// A key that nothing reads, left from an edit or an editor's own, doesn't stop a rule from running.
const isUnreadKey = ({ code }: ValidationIssue): boolean =>
  code === 'unknown_key' || code.startsWith('unexpected_');

/** Whether a rule can run, its values already checked against their fields by a lens. */
export const validateShape = (condition: unknown): ValidationResult => {
  const context = { ...newContext(), valuesChecked: true };
  validateCondition(condition, '$', context, 1);
  return validationResult(context.errors.filter((issue) => !isUnreadKey(issue)));
};

/** `validateRule`, throwing its issues; narrows the input to a `Condition`. */
export const assertValidRule = (
  condition: unknown,
  options: ValidateRuleOptions = {},
): asserts condition is Condition => {
  throwIfInvalid(validateRule(condition, options), 'validateRule');
};
