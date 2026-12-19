import type { LensFieldMap } from '../fieldMap/types';
import {
  type MapWalkResult,
  walkFieldCached,
  walkFieldUnwrappingForwardFk as walkFieldUnwrappingForwardFkInMap,
} from '../fieldMap/walk';
import type { ToPrismaOptions } from './types';

type CachedWalks = {
  map: unknown;
  walks: Map<string, MapWalkResult | undefined>;
};

const WALK_CACHES = new WeakMap<object, CachedWalks>();

/**
 * Walk `field` through `options.map` at `options.model`, memoized per `options` object.
 * `normalizeOptions` and `childOptionsFor` allocate fresh option objects per compile/model,
 * and swapping `options.map` on a reused object resets its cache automatically.
 */
export const walkField = (field: string, options?: ToPrismaOptions): MapWalkResult | undefined => {
  if (!options?.map || !options?.model) return undefined;
  let entry = WALK_CACHES.get(options);
  if (!entry || entry.map !== options.map) {
    entry = { map: options.map, walks: new Map() };
    WALK_CACHES.set(options, entry);
  }
  return walkFieldCached(entry.walks, field, options.map as LensFieldMap, options.model);
};

/** Memoized `walkField` unwrapped across any chain of single-column forward FKs. */
export const walkFieldUnwrappingForwardFk = (
  field: string,
  options?: ToPrismaOptions,
): { path: string; walk: MapWalkResult | undefined } =>
  walkFieldUnwrappingForwardFkInMap(
    field,
    options?.map as LensFieldMap | undefined,
    options?.model,
    (path) => walkField(path, options),
  );
