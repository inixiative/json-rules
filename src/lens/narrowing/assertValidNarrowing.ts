import { throwIfInvalid } from '../../validation';
import type { LensNarrowing } from '../types.ts';
import { validateNarrowing } from './validateNarrowing.ts';

/** `validateNarrowing`, throwing its issues. */
export const assertValidNarrowing = (narrowing: LensNarrowing): void =>
  throwIfInvalid(validateNarrowing(narrowing), 'validateNarrowing');
