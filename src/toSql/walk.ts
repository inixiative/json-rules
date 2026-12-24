import {
  type MapWalkResult,
  walkFieldCached,
  walkFieldUnwrappingForwardFk as walkFieldUnwrappingForwardFkInMap,
} from '../fieldMap/walk';
import { ITEM } from '../scope';
import type { BuilderState } from './types';

/** Walk `field` through `state.map` at `state.currentModel`, memoized for one `toSql` compile. */
export const walkField = (field: string, state: BuilderState): MapWalkResult | undefined => {
  if (field === ITEM && state.item) return state.item.walk;
  if (!state.map || !state.currentModel) return undefined;
  state.walkCache ??= new Map();
  return walkFieldCached(state.walkCache, field, state.map, state.currentModel);
};

/** Memoized `walkField` unwrapped across any chain of single-column forward FKs. */
export const walkFieldUnwrappingForwardFk = (
  field: string,
  state: BuilderState,
): { path: string; walk: MapWalkResult | undefined } =>
  walkFieldUnwrappingForwardFkInMap(field, state.map, state.currentModel, (path) =>
    walkField(path, state),
  );
