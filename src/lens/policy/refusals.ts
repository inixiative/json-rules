import type { MapVisit } from '../../fieldMap/walk.ts';
import type { ValidationIssue } from '../../validation';

/** A narrowing the lens refuses to apply: a clamp validateNarrowing reports, met at runtime. */
export class LensRefusal extends Error {
  override name = 'LensRefusal';
  constructor(
    message: string,
    readonly code: string,
  ) {
    super(message);
  }
}

export const emptySource = (): LensRefusal =>
  new LensRefusal(
    'sources: {} is not a Condition — use `true` for an unconstrained source',
    'invalid_source',
  );

/** A bare value `path` reads the root row: only a root clamp may compare with one. */
export const misanchoredPath = (ref: string): LensRefusal =>
  new LensRefusal(
    `a bare path ('${ref}') reads the root row, which a clamp at a relation visit or a model default doesn't stand on: use a literal, a bind, or a \`$\` scope ref`,
    'invalid_value_source',
  );

/** A scope ref in a clamp that climbs above the clamp's own row. */
export const escapingClampRef = (ref: string): LensRefusal =>
  new LensRefusal(
    `the scope ref '${ref}' climbs out of the clamp: a clamp reads its own row ('$.'), literals and binds`,
    'scope_out_of_bounds',
  );

/** A later layer's clamp reading what its parent doesn't show. */
export const unshownClamp = (issue: ValidationIssue): LensRefusal =>
  new LensRefusal(
    `a later layer's clamp reads what its parent does not show: '${issue.path}' ${issue.message}`,
    issue.code,
  );

/** An `orderBy` validateNarrowing reports, met at runtime. */
export const refusedOrderBy = (issue: ValidationIssue): LensRefusal =>
  new LensRefusal(`the lens refuses an orderBy: ${issue.message}`, issue.code);

/** A `from: 'mapDefaults'` path source whose model declares no source of its own. */
export const undeclaredModelSource = (
  path: string,
  { mapName, modelName }: Omit<MapVisit, 'relPath'>,
  field: string,
): LensRefusal =>
  new LensRefusal(
    `source '${field}' at '${path}' offers mapDefaults.${mapName}.models.${modelName}.sources.${field}, which no layer declares`,
    'invalid_source',
  );
