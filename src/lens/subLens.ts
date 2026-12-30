import { resolvePolicy, resolveSubLensAnchor } from './policy';
import type { Lens, LensNarrowing } from './types.ts';

/**
 * Re-anchor a lens at a shown relation path from its current anchor, returning a sub-lens layer
 * `{ parent, at }` that keeps the exact visit exposure, visit-and-below clamps, source label
 * restrictions, and model-default tree without widening. Returns the same lens reference on `''`,
 * and `null` wherever the path is off, omitted, outside the default tree, missing, a scalar/list
 * column, or inside Json — matching `lensVisit`.
 *
 * Further narrowings (`root`, `mapDefaults`) and deeper `subLens` calls may be stacked below the
 * returned sub-lens. Ancestor clamps *above* the new anchor cannot be evaluated on standalone
 * element rows: `narrowRule` and `readLensValue` assume elements already admitted through the
 * parent lens, while compile, fetch, and source-materialization postures refuse a sub-lens.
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
