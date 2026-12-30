import { resolvePolicy, resolveSubLensAnchor } from './policy';
import type { Lens, LensNarrowing } from './types.ts';

/**
 * Re-anchor a lens at a shown relation path from its current anchor, returning a sub-lens that
 * exposes only the subtree at that visit (preserving every narrowing layer, clamp, omit, source,
 * and model-default tree above it without widening). Returns the same lens reference on `''`, and
 * `null` wherever the path is off, omitted, outside the default tree, missing, a scalar/list
 * column, or inside Json — matching `lensVisit`. Narrowings and further `subLens` calls may be
 * stacked below the returned sub-lens.
 */
export const subLens = (
  lensOrNarrowing: Lens | LensNarrowing,
  path: string,
): Lens | LensNarrowing | null => {
  if (path === '') return lensOrNarrowing;
  const resolved = resolveSubLensAnchor(resolvePolicy(lensOrNarrowing), path);
  if ('issue' in resolved) return null;
  return { parent: lensOrNarrowing, at: path };
};
