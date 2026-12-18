import type { BuilderState } from './types';

export type StateSnapshot = {
  paramsLength: number;
  paramIndex: number;
  joinsLength: number;
  joinCounter: number;
  joinRegistrySize: number;
};

export const snapshotState = (state: BuilderState): StateSnapshot => ({
  paramsLength: state.params.length,
  paramIndex: state.paramIndex,
  joinsLength: state.joins?.length ?? 0,
  joinCounter: state.joinCounter?.n ?? 0,
  joinRegistrySize: state.joinRegistry?.size ?? 0,
});

export const restoreState = (state: BuilderState, snapshot: StateSnapshot): void => {
  state.params.length = snapshot.paramsLength;
  state.paramIndex = snapshot.paramIndex;
  if (state.joins) state.joins.length = snapshot.joinsLength;
  if (state.joinCounter) state.joinCounter.n = snapshot.joinCounter;
  if (state.joinRegistry && state.joinRegistry.size > snapshot.joinRegistrySize) {
    let index = 0;
    for (const key of state.joinRegistry.keys()) {
      if (index >= snapshot.joinRegistrySize) state.joinRegistry.delete(key);
      index += 1;
    }
  }
};
