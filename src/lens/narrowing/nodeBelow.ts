import { modelOf, own } from '@inixiative/field-map';
import { compact } from 'es-toolkit';
import { isRelationEntry } from '../../fieldMap/entry';
import { type MapVisit, visitBelow } from '../../fieldMap/walk.ts';
import { type PathlessIssue, type Policy, visitSurface } from '../policy';
import type { ModelNarrowing } from '../types.ts';
import type { CheckedLayer, CheckedNode } from './types.ts';

/**
 * A relation object under a node, as a node of its own, or why the layer can't write it there. The
 * base lens is the menu: the first narrowing may turn any relation on. A later layer narrows only
 * what its parent shows: a path's relation at its visit, a model default's at one or more of the
 * model's visits (where the tree doesn't cross it, restating it narrows nothing).
 */
export const nodeBelow = (
  { above, composed }: CheckedLayer,
  checkedNode: CheckedNode,
  relation: string,
  node: ModelNarrowing,
): { checkedNode: CheckedNode } | { issue: PathlessIssue } => {
  const { isDefault, modelName } = checkedNode;
  const refuse = (code: string, message: string) => ({ issue: { code, message } });
  const entry = own(checkedNode.fields, relation);
  if (!entry) return refuse('not_in_lens', `'${relation}' not on model`);
  if (!isRelationEntry(entry))
    return refuse('wrong_kind', `'${relation}' is not a relation (kind=${entry.kind})`);

  const target = visitBelow(checkedNode, relation, entry);
  const model = target && modelOf(own(above.lens.maps, target.mapName), target.modelName);
  if (!target || !model)
    return refuse('not_in_lens', `the model '${relation}' leads to is not in the lens`);

  const visitsAcross = (policy: Policy, visits: readonly MapVisit[]): MapVisit[] =>
    compact(
      visits
        .filter((at) => visitSurface(policy, at).shownRelations.has(relation))
        .map((at) => visitBelow(at, relation, entry)),
    );
  const parentVisits = visitsAcross(above, checkedNode.parentVisits);
  if (parentVisits.length === 0)
    return refuse(
      'not_visible',
      `'${relation}' is not shown by the parent${isDefault ? ` wherever ${modelName} is visited` : ''}: only the first narrowing over the base lens turns a relation on`,
    );

  return {
    checkedNode: {
      ...target,
      node,
      path: `${checkedNode.path}.relations.${relation}`,
      inherited: checkedNode.inherited,
      fields: model.fields,
      isDefault,
      isToOne: !entry.isList,
      parentVisits,
      composedVisits: visitsAcross(composed, checkedNode.composedVisits),
    },
  };
};
