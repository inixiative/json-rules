import { fieldOf, modelOf, own } from '@inixiative/field-map';
import { type MapVisit, relationTargetOf } from '../../fieldMap/walk.ts';
import { resolveVisit } from './resolveVisit.ts';
import type { Policy, VisitEffect } from './types.ts';

/** A visit the lens shows: its dotted path from the anchor model, and its effect. */
export type ShownVisit = { path: string; at: MapVisit; effect: VisitEffect };

/**
 * Every visit the lens shows, from its anchor, along the relations turned on: the spelled paths
 * and the model-default tree under each — at most spelled nodes × models visits.
 */
export const shownVisits = (policy: Policy): ShownVisit[] => {
  const out: ShownVisit[] = [];
  const visit = (at: MapVisit, path: string): void => {
    const fieldMap = own(policy.lens.maps, at.mapName);
    if (!modelOf(fieldMap, at.modelName)) return;
    const effect = resolveVisit(policy, at.mapName, at.modelName, at.relPath);
    out.push({ path, at, effect });
    for (const relation of effect.relations) {
      const entry = fieldOf(fieldMap, at.modelName, relation);
      const target = entry && relationTargetOf(entry, at.mapName);
      if (target) visit({ ...target, relPath: [...at.relPath, relation] }, `${path}.${relation}`);
    }
  };
  visit(
    { mapName: policy.lens.mapName, modelName: policy.lens.model, relPath: [] },
    policy.lens.model,
  );
  return out;
};
