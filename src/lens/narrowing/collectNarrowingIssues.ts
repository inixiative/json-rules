import { fieldOf, modelOf, own, separatedKey } from '@inixiative/field-map';
import type { MapVisit } from '../../fieldMap/walk.ts';
import { formatPathSegments } from '../../scope';
import type { Condition } from '../../types.ts';
import type { ValidationIssue } from '../../validation';
import { validateBindNames } from '../bindings.ts';
import { collectChain, getLensRoot } from '../chain.ts';
import { toLensSelectWith } from '../lensRows.ts';
import { narrowAt } from '../narrowRule.ts';
import {
  anchorVisit,
  LensRefusal,
  modelDefault,
  policyAbove,
  policyBelow,
  resolvedVisits,
  visitsOnSurface,
} from '../policy';
import { projectModelsWith } from '../projectModels.ts';
import { lensVisitWith } from '../projectPaths.ts';
import { type SourcePlan, sourcePlansWith } from '../sourceOptions.ts';
import type { LensNarrowing, ModelDefaultNarrowing, ModelNarrowing } from '../types.ts';
import type { CheckedLayer } from './types.ts';
import { validateDefaultsEnums } from './validateDefaultsEnums.ts';
import { validateNode } from './validateNode.ts';

export const collectNarrowingIssues = (
  narrowing: LensNarrowing,
  errors: ValidationIssue[],
): void => {
  const set = getLensRoot(narrowing);
  const ancestors = collectChain(narrowing.parent);
  const above = policyAbove(narrowing);
  const composed = policyBelow(above, narrowing);
  const layer: CheckedLayer = { current: narrowing, above, composed };
  // The menu has no visits of its own: it shows a model alike everywhere.
  const parentVisits = above.layer ? resolvedVisits(above).map(({ at }) => at) : [];
  // A clamp the runtime refuses stops only the part of the check that applies it; the rest runs.
  const refusals: LensRefusal[] = [];
  const guarded = (part: () => void): void => {
    try {
      part();
    } catch (error) {
      if (!(error instanceof LensRefusal)) throw error;
      refusals.push(error);
    }
  };
  // The visits this layer's model defaults apply at on the lens it composes.
  const composedVisits = visitsOnSurface(composed);

  for (const [mapName, defaults] of Object.entries(narrowing.mapDefaults ?? {})) {
    const fieldMap = own(set.maps, mapName);
    if (!fieldMap) {
      errors.push({ path: `mapDefaults.${mapName}`, code: 'not_in_lens', message: `not in lens` });
      continue;
    }

    const ancestorDefaultsEnums = ancestors
      .map((anc) => own(anc.mapDefaults, mapName)?.enums)
      .filter((x): x is NonNullable<typeof x> => x !== undefined);

    for (const [modelName, dflt] of Object.entries(defaults.models ?? {})) {
      const model = modelOf(fieldMap, modelName);
      if (!model) {
        errors.push({
          path: `mapDefaults.${mapName}.models.${modelName}`,
          code: 'not_in_lens',
          message: `not in fieldMap`,
        });
        continue;
      }
      const ancestorDefaultsForModel = ancestors
        .map((anc) => modelDefault(anc, { mapName, modelName }))
        .filter((x): x is ModelDefaultNarrowing => x !== undefined);
      // A model default applies at every visit of the model.
      const of = (visits: readonly MapVisit[]) =>
        visits.filter((at) => at.mapName === mapName && at.modelName === modelName);
      guarded(() =>
        validateNode(
          dflt,
          ancestorDefaultsForModel,
          layer,
          ancestors,
          set.maps,
          mapName,
          modelName,
          `mapDefaults.${mapName}.models.${modelName}`,
          errors,
          { parent: of(parentVisits), composed: of(composedVisits), isDefault: true },
        ),
      );
    }

    if (defaults.enums) {
      validateDefaultsEnums(mapName, defaults.enums, fieldMap.enums, ancestorDefaultsEnums, errors);
    }
  }

  if (narrowing.root) {
    const lensMapName = set.mapName;
    const lensModel = set.model;
    const fieldMap = own(set.maps, lensMapName);
    if (!fieldMap) {
      errors.push({
        path: `root`,
        code: 'not_in_lens',
        message: `lens map '${lensMapName}' not in lens`,
      });
    } else if (!modelOf(fieldMap, lensModel)) {
      errors.push({
        path: `root`,
        code: 'not_in_lens',
        message: `lens model '${lensModel}' not in fieldMap`,
      });
    } else {
      const ancestorChainForRoot = ancestors
        .map((anc) => anc.root)
        .filter((x): x is ModelNarrowing => x !== undefined);
      const anchor = anchorVisit(set);
      guarded(() =>
        validateNode(
          narrowing.root as ModelNarrowing,
          ancestorChainForRoot,
          layer,
          ancestors,
          set.maps,
          lensMapName,
          lensModel,
          'root',
          errors,
          { parent: [anchor], composed: [anchor], isDefault: false },
        ),
      );
    }
  }

  for (const message of validateBindNames(narrowing))
    errors.push({ path: 'bindings', code: 'invalid_binding', message });
  // The postures, run as the runtime runs them, their refusals collected: the projection by path
  // and by model, a visit at each shown path, the source plans, the fetch select, and a rule
  // reaching each shown visit narrowed. Nothing compiles, so no binding, clock or literal is read.
  let plans: SourcePlan[] = [];
  guarded(() => {
    plans = sourcePlansWith(composed);
  });
  guarded(() => projectModelsWith(composed));
  // Planned once: the fetch select reads what the plans read.
  guarded(() => toLensSelectWith(composed, () => undefined, plans));
  guarded(() => {
    const shown = new Map<string, MapVisit>();
    for (const at of composedVisits) {
      shown.set(separatedKey(...at.relPath), at);
      guarded(() => lensVisitWith(composed, formatPathSegments(at.relPath)));
      // A rule reaching the visit from the one above: its clamps injected as a rule's are — re-rooted
      // across a to-one relation, into the array condition across a to-many one.
      const relation = at.relPath.at(-1);
      const from = shown.get(separatedKey(...at.relPath.slice(0, -1)));
      if (relation === undefined || !from) continue;
      const entry = fieldOf(own(set.maps, from.mapName), from.modelName, relation);
      const field = formatPathSegments([relation]);
      const reach: Condition = entry?.isList
        ? ({ field, arrayOperator: 'any', condition: true } as Condition)
        : { field, operator: 'exists' };
      guarded(() => narrowAt(reach, composed, from));
    }
  });
  for (const refusal of refusals)
    if (!errors.some((issue) => refusal.message.includes(issue.message)))
      errors.push({ path: '', code: refusal.code, message: refusal.message });
};
