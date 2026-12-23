import { modelOf, own } from '@inixiative/field-map';
import { isRelationEntry } from '../../fieldMap/entry';
import type { LensFieldMap } from '../../fieldMap/types';
import { type MapVisit, relationTargetOf } from '../../fieldMap/walk.ts';
import type { ValidationIssue } from '../../validation';
import {
  isSourceSpec,
  modelDefault,
  modelSourceIssue,
  offPathVisit,
  policyBelow,
  visitSurface,
} from '../policy';
import type { LensNarrowing, ModelDefaultNarrowing, ModelNarrowing } from '../types.ts';
import type { CheckedLayer, NodeVisits } from './types.ts';
import { validateEnumInheritance } from './validateEnumInheritance.ts';
import { validateModelNode } from './validateModelNode.ts';
import { validateSourceTargetVisibility } from './validateSourceTargetVisibility.ts';

const across = (visits: readonly MapVisit[], relation: string, target: string, map: string) =>
  visits.map((v) => ({ mapName: map, modelName: target, relPath: [...v.relPath, relation] }));

export const validateNode = (
  narrowing: ModelNarrowing,
  ancestorChain: ModelNarrowing[],
  layer: CheckedLayer,
  chain: LensNarrowing[],
  maps: Record<string, LensFieldMap>,
  mapName: string,
  modelName: string,
  position: string,
  errors: ValidationIssue[],
  visits: NodeVisits,
  ownDefaults: ModelNarrowing[] = [],
): void => {
  const { current, above, composed } = layer;
  const fieldMap = own(maps, mapName);
  const model = modelOf(fieldMap, modelName);
  if (!model) return;
  const isFirst = chain.length === 0;

  const sameLayerDefaults = visits.isDefault
    ? []
    : [...ownDefaults, modelDefault(current, { mapName, modelName }) ?? []].flat();
  const ancestorDefaultsForModel = chain
    .map((a) => modelDefault(a, { mapName, modelName }))
    .filter((x): x is ModelDefaultNarrowing => x !== undefined);
  const synthAncestors = [...ancestorDefaultsForModel, ...ancestorChain];
  const intrinsic = offPathVisit({ mapName, modelName });

  validateModelNode(
    narrowing,
    synthAncestors,
    sameLayerDefaults,
    maps,
    mapName,
    model.fields,
    modelName,
    fieldMap?.enums,
    position,
    errors,
    above,
    // The first narrowing's clamps read the menu, which shows a model alike at every visit; a later
    // layer's are checked where they apply: the visits the lens it composes shows.
    isFirst ? [intrinsic] : visits.composed,
    visits.parent,
    visits.isDefault,
  );

  validateEnumInheritance(
    narrowing,
    visits.isDefault
      ? above
      : policyBelow(above, { parent: current.parent, mapDefaults: current.mapDefaults }),
    visits.isDefault ? intrinsic : (visits.parent[0] ?? intrinsic),
    synthAncestors,
    model.fields,
    fieldMap?.enums,
    position,
    errors,
  );

  validateSourceTargetVisibility(narrowing, composed, visits.composed, position, errors);

  // A path source that offers its model's own source needs one declared in some layer.
  if (!visits.isDefault)
    for (const [field, entry] of Object.entries(narrowing.sources ?? {})) {
      if (!isSourceSpec(entry) || entry.from !== 'mapDefaults') continue;
      const issue = modelSourceIssue(composed, visits.parent[0], field);
      if (issue) errors.push({ path: `${position}.sources.${field}`, ...issue });
    }

  for (const [relField, sub] of Object.entries(narrowing.relations ?? {})) {
    const entry = own(model.fields, relField);
    if (!entry) {
      errors.push({
        path: `${position}.relations`,
        code: 'not_in_lens',
        message: `'${relField}' not on model`,
      });
      continue;
    }
    if (!isRelationEntry(entry)) {
      errors.push({
        path: `${position}.relations`,
        code: 'wrong_kind',
        message: `'${relField}' is not a relation (kind=${entry.kind})`,
      });
      continue;
    }
    // The base lens is the menu: the first narrowing may turn any relation on. A later layer
    // narrows only what its parent shows — on a model default, wherever the parent visits it.
    // A path node's relation must be shown at its visit; a model default's at one or more of the
    // model's visits (where the tree doesn't cross it, restating it narrows nothing).
    const shown = (at: MapVisit) => visitSurface(above, at).shownRelations.has(relField);
    const shownComposed = (at: MapVisit) => visitSurface(composed, at).shownRelations.has(relField);
    if (!isFirst && !(visits.isDefault ? visits.parent.some(shown) : visits.parent.every(shown))) {
      errors.push({
        path: `${position}.relations`,
        code: 'not_visible',
        message: `'${relField}' is not shown by the parent${visits.isDefault ? ` wherever ${modelName} is visited` : ''}: only the first narrowing over the base lens turns a relation on`,
      });
      continue;
    }
    if (sub.orderBy !== undefined && !entry.isList)
      errors.push({
        path: `${position}.relations.${relField}.orderBy`,
        code: 'wrong_kind',
        message: `'${relField}' is a to-one relation: it has no rows to order`,
      });
    const target = relationTargetOf(entry, mapName);
    if (!target) continue;
    if (!modelOf(own(maps, target.mapName), target.modelName)) {
      errors.push({
        path: `${position}.relations.${relField}`,
        code: 'not_in_lens',
        message: `target model not found in lens`,
      });
      continue;
    }
    // Every node that narrows this place reaches the relation, a model default's too.
    const under = (nodes: ModelNarrowing[]) =>
      nodes.flatMap(({ relations }) => own(relations, relField) ?? []);
    validateNode(
      sub,
      under(synthAncestors),
      layer,
      chain,
      maps,
      target.mapName,
      target.modelName,
      `${position}.relations.${relField}`,
      errors,
      {
        parent: across(
          visits.isDefault ? visits.parent.filter(shown) : visits.parent,
          relField,
          target.modelName,
          target.mapName,
        ),
        composed: across(
          visits.composed.filter(shownComposed),
          relField,
          target.modelName,
          target.mapName,
        ),
        isDefault: visits.isDefault,
      },
      under(sameLayerDefaults),
    );
  }
};
