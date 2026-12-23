import { type ValidationIssue, type ValidationResult, validationResult } from '../../validation';
import { LensRefusal } from '../policy';
import type { LensNarrowing } from '../types.ts';
import { collectNarrowingIssues } from './collectNarrowingIssues.ts';

/** A narrowing layer checked against the layers above it: it names only what they still show —
 *  a relation it turns on or narrows included, unless it is the first narrowing over the base
 *  lens — and only narrows. `picks` names columns only. Each problem is an issue with a code
 *  (`not_in_lens`, `not_visible`, `conflicting_selection`, `wrong_kind`, `value_not_allowed`,
 *  `invalid_source`, `invalid_binding`, or the lens gate's for a `where`). */
export const validateNarrowing = (narrowing: LensNarrowing): ValidationResult => {
  const errors: ValidationIssue[] = [];
  try {
    collectNarrowingIssues(narrowing, errors);
  } catch (error) {
    // A clamp the runtime refuses (reported above, or by an ancestor's layer) ends the check.
    if (!(error instanceof LensRefusal)) throw error;
    if (!errors.some((issue) => issue.code === error.code))
      errors.push({ path: '', code: error.code, message: error.message });
  }
  return validationResult(errors);
};
