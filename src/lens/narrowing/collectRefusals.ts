import { LensRefusal } from '../policy';
import type { CheckedLayer } from './types.ts';

/** Runs one part of the check. What the runtime refuses ends that part only: the rest runs. */
export const collectRefusals = ({ refusals }: CheckedLayer, part: () => void): void => {
  try {
    part();
  } catch (error) {
    if (!(error instanceof LensRefusal)) throw error;
    refusals.push(error);
  }
};
