import type { MapVisit } from '../../fieldMap/walk.ts';
import { offPathVisit } from './offPath.ts';
import { resolveVisit } from './resolveVisit.ts';
import type { Policy } from './types.ts';
import { visitPath } from './visitPath.ts';

/** Why a path source can't offer its model's own (`from: 'mapDefaults'`): no layer declares one.
 *  It offers the model's rows whether or not the path reaches them, so the model's clamps are read
 *  off every path: one that reads a relation shown only along a path is refused. */
export const modelSourceIssue = (
  policy: Policy,
  at: MapVisit,
  field: string,
): { code: string; message: string } | null => {
  if (resolveVisit(policy, offPathVisit(at)).sources.has(field)) return null;
  return {
    code: 'invalid_source',
    message: `source '${field}' at '${visitPath(policy.lens, at.relPath)}' offers mapDefaults.${at.mapName}.models.${at.modelName}.sources.${field}, which no layer declares`,
  };
};
