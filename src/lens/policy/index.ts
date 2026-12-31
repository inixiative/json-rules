export { clampIssue, clampRefs } from './clampRefs.ts';
export {
  hiddenRelationPrefix,
  type LensPathEnd,
  type LensPathHop,
  type LensPathResolution,
  lensPathEnd,
  readLensPath,
  resolvePolicyPath,
} from './lensPath.ts';
export { LensRefusal } from './lensRefusal.ts';
export { modelSourceIssue } from './modelSource.ts';
export { offeredSource } from './offeredSource.ts';
export { offPathVisit } from './offPath.ts';
export { orderByIssues } from './orderBy.ts';
export { anchorVisit, type RelationHop, relationHops, visitsOnPath } from './relationHops.ts';
export { resolvedVisits } from './resolvedVisits.ts';
export { policyAbove, policyBelow, resolvePolicy } from './resolvePolicy.ts';
export { resolveVisit } from './resolveVisit.ts';
export { shownLabelOrGroupBy } from './shownLabelOrGroupBy.ts';
export { sourceLabelComparisonIssue } from './sourceLabelComparisonIssue.ts';
export {
  isSourceSpec,
  labelColumn,
  normalizeGroupBy,
  normalizeSource,
  SOURCE_SPEC_KEYS,
  sourceEntryIssue,
} from './sourceSpec.ts';
export {
  assertNotSubLens,
  isRelPathAtOrBelow,
  isSubLens,
  localRelPath,
  resolveSubLensAnchor,
  resolveSubLensLayer,
} from './subLensAnchor.ts';
export type { PathlessIssue, Policy, VisitClamp, VisitEffect, VisitSource } from './types.ts';
export { clampConditions, isFieldShown, keeps } from './visitEffect.ts';
export { visitPath } from './visitPath.ts';
export { anchorScope, itemFieldIssue, stepIntoField, type VisitScope } from './visitScope.ts';
export { visitSurface } from './visitSurface.ts';
export { visitsOnSurface } from './visitsOnSurface.ts';
