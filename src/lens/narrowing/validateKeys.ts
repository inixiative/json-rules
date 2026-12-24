import { isPlainObject } from 'es-toolkit';
import { unknownKeyIssues } from '../../unknownKeys';
import type { CheckedLayer } from './types.ts';

/** The keys of one part of a layer: a misspelled one would narrow nothing. */
export const validateKeys = (
  { errors }: CheckedLayer,
  part: object,
  allowed: readonly string[],
  label: string,
  path: string,
): void => {
  if (isPlainObject(part)) errors.push(...unknownKeyIssues(part, allowed, label, path));
};
