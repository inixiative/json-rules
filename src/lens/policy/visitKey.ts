import { separatedKey } from '@inixiative/field-map';
import { idOf, idOrNone } from './objectId.ts';
import type { Policy } from './types.ts';

// A visit's key in a call's resolved visits: the visit, and every part of the policy its effect
// reads — the layers (by identity), the first of them, and the layers it skips. Vetting is not a
// part: an unvetted resolve keeps the checks it skipped, for a vetted one to make.
export const visitKey = (
  policy: Policy,
  mapName: string,
  modelName: string,
  relPath: readonly string[],
): string => {
  let layers = LAYERS_KEY.get(policy);
  if (layers === undefined) {
    layers = separatedKey(
      idOrNone(policy.origin),
      idOrNone(policy.skipClampsOf),
      idOrNone(policy.skipHidingOf),
      policy.chain.map((layer) => String(idOf(layer))).join(','),
    );
    LAYERS_KEY.set(policy, layers);
  }
  return separatedKey(layers, mapName, modelName, ...relPath);
};
// A policy's layers part of its visit keys, per policy object (one is never edited once built).
const LAYERS_KEY = new WeakMap<Policy, string>();
