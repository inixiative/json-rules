import { fieldOf, modelOf, own } from '@inixiative/field-map';
import { type MapVisit, visitBelow } from '../../fieldMap/walk.ts';
import { anchorVisit } from './relationHops.ts';
import { resolveVisit } from './resolveVisit.ts';
import type { Policy, VisitEffect } from './types.ts';
import { visitPath } from './visitPath.ts';
import { visitSurface } from './visitSurface.ts';

/**
 * Every visit on a policy's surface, from its anchor along the relations turned on: the spelled
 * paths and the model-default tree under each — at most spelled nodes × models visits.
 */
export const surfaceVisits = (policy: Policy): MapVisit[] => {
  const { lens } = policy;
  const visits: MapVisit[] = [];
  const visit = (at: MapVisit): void => {
    const fieldMap = own(lens.maps, at.mapName);
    if (!modelOf(fieldMap, at.modelName)) return;
    visits.push(at);
    for (const relation of visitSurface(policy, at).shownRelations) {
      const entry = fieldOf(fieldMap, at.modelName, relation);
      const next = entry && visitBelow(at, relation, entry);
      if (next) visit(next);
    }
  };
  visit(anchorVisit(lens));
  return visits;
};

/** A visit the lens shows, its path and its effect. */
export type ShownVisit = { path: string; at: MapVisit; effect: VisitEffect };

/** Every visit the lens shows, resolved. */
export const shownVisits = (policy: Policy): ShownVisit[] =>
  surfaceVisits(policy).map((at) => ({
    path: visitPath(policy.lens, at.relPath),
    at,
    effect: resolveVisit(policy, at),
  }));
