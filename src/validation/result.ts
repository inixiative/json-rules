import type { ValidationIssue, ValidationResult } from './types';

/** Every validator's result: ok when it found nothing. */
export const validationResult = (errors: ValidationIssue[]): ValidationResult => ({
  ok: errors.length === 0,
  errors,
});

/** Every validator's assert form: throws the issues, one per line, under `label`. */
export const throwIfInvalid = (result: ValidationResult, label: string): void => {
  if (result.ok) return;
  throw new Error(`${label}:\n${result.errors.map((e) => `${e.path}: ${e.message}`).join('\n')}`);
};
