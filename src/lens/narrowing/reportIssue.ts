import type { PathlessIssue } from '../policy';
import type { CheckedLayer } from './types.ts';

/** Adds an issue at a path, if there is one. */
export const reportIssue = (
  { errors }: CheckedLayer,
  path: string,
  issue: PathlessIssue | null,
): void => {
  if (issue) errors.push({ path, code: issue.code, message: issue.message });
};
