import type { ValidationIssue } from './validation';

/** An `unknown_key` issue for each key of `node` outside `allowed`. `label` names the node in the
 *  message ("a field rule"). A key set to `undefined` is absent, as JSON writes it. */
export const unknownKeyIssues = (
  node: Record<string, unknown>,
  allowed: readonly string[],
  label: string,
  path: string,
): ValidationIssue[] =>
  Object.keys(node)
    .filter((key) => node[key] !== undefined && !allowed.includes(key))
    .map((key) => ({
      path: `${path}.${key}`,
      code: 'unknown_key',
      message: `${label} takes ${allowed.join(', ')}, not '${key}'`,
    }));
