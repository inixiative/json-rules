import { separatedKey } from '@inixiative/field-map';
import type { MapVisit } from '../../fieldMap/walk.ts';
import type { Policy } from './types.ts';

/** What a policy keeps for a visit, made the first time it is asked for. The menu shows a model
 *  alike wherever it is reached. */
export const keptForVisit = <T>(
  { layer }: Policy,
  kept: Map<string, T>,
  at: MapVisit,
  make: () => T,
): T => {
  // why: the length tells the off-path visit's one name from two that join to it
  const path = layer ? [String(at.relPath.length), ...at.relPath] : [];
  const key = separatedKey(at.mapName, at.modelName, ...path);
  const found = kept.get(key);
  if (found) return found;
  const made = make();
  kept.set(key, made);
  return made;
};
