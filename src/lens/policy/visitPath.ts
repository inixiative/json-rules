import { formatPathSegments } from '../../scope';
import { localRelPath } from './subLensAnchor.ts';
import type { Policy } from './types.ts';

/** A visit's path as the projections, sources and messages name it: the anchor model, a dot, then the
 *  relation path from the anchor as a rule spells it — a name with a dot in brackets, so no two
 *  visits share one. */
export const visitPath = ({ anchor }: Policy, relPath: readonly string[]): string => {
  const local = localRelPath(anchor.relPath, relPath);
  return local.length ? `${anchor.modelName}.${formatPathSegments(local)}` : anchor.modelName;
};
