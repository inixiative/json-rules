import type { MapVisit } from '../../fieldMap/walk.ts';
import { resolveVisit } from './resolveVisit.ts';
import type { Policy, VisitEffect } from './types.ts';
import { visitPath } from './visitPath.ts';
import { visitsOnSurface } from './visitsOnSurface.ts';

/** A visit the lens shows, its path and its effect. */
export type ResolvedVisit = { path: string; at: MapVisit; effect: VisitEffect };

/** Every visit the lens shows, resolved. */
export const resolvedVisits = (policy: Policy): ResolvedVisit[] =>
  visitsOnSurface(policy).map((at) => ({
    path: visitPath(policy.lens, at.relPath),
    at,
    effect: resolveVisit(policy, at),
  }));
