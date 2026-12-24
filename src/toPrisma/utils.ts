import { fieldSegments } from '../scope';

/**
 * A leaf nested under a path, each segment wrapping the next.
 *
 * @example
 * nestUnderPath('user.profile.bio', { contains: 'hello' })
 * // → { user: { profile: { bio: { contains: 'hello' } } } }
 */
export const nestUnderPath = (
  path: string | readonly string[],
  leaf: unknown,
): Record<string, unknown> =>
  (typeof path === 'string' ? fieldSegments(path) : path).reduceRight<unknown>(
    (inner, segment) => ({ [segment]: inner }),
    leaf,
  ) as Record<string, unknown>;
