import { type MapWalkResult, walkFieldCached } from '../fieldMap/walk';
import type { BuilderState } from './types';

/** Walk `field` through `state.map` at `state.currentModel`, memoized for one `toSql` compile. */
export const walkField = (field: string, state: BuilderState): MapWalkResult | undefined => {
  if (!state.map || !state.currentModel) return undefined;
  state.walkCache ??= new Map();
  return walkFieldCached(state.walkCache, field, state.map, state.currentModel);
};
