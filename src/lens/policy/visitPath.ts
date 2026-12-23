import type { Lens } from '../types.ts';

/** A visit's path as the projections, sources and messages name it: the anchor model, then the
 *  relations. */
export const visitPath = (lens: Lens, relPath: readonly string[]): string =>
  [lens.model, ...relPath].join('.');
