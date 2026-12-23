import { formatPathSegments } from '../../scope';
import type { Lens } from '../types.ts';

/** A visit's path as the projections, sources and messages name it: the anchor model, a dot, then the
 *  relation path as a rule spells it — a name with a dot in brackets, so no two visits share one. */
export const visitPath = ({ model }: Lens, relPath: readonly string[]): string =>
  relPath.length ? `${model}.${formatPathSegments(relPath)}` : model;
