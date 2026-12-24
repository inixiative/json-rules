import { own } from '@inixiative/field-map';
import { keeps, type PathlessIssue, visitSurface } from '../policy';
import { reportIssue } from './reportIssue.ts';
import type { CheckedLayer, CheckedNode } from './types.ts';

/** A node's `picks` and `omits`: each names a field still shown, `picks` a column. */
export const validateSelection = (layer: CheckedLayer, checkedNode: CheckedNode): void => {
  const { node, path } = checkedNode;
  const { declaredRelations } = visitSurface(checkedNode.inherited, checkedNode);
  // Picks already leave out every other column: beside them, omits may name relations only.
  const omitsColumn = node.omits?.some((field) => !declaredRelations.has(field));
  if (node.picks && omitsColumn)
    reportIssue(layer, path, {
      code: 'conflicting_selection',
      message: 'cannot specify both picks and omits of a column',
    });
  for (const kind of ['picks', 'omits'] as const)
    for (const field of node[kind] ?? [])
      reportIssue(layer, `${path}.${kind}`, namedFieldIssue(layer, checkedNode, kind, field));
};

const namedFieldIssue = (
  { ancestors }: CheckedLayer,
  checkedNode: CheckedNode,
  kind: 'picks' | 'omits',
  field: string,
): PathlessIssue | null => {
  if (!own(checkedNode.fields, field))
    return { code: 'not_in_lens', message: `field '${field}' not on model` };
  const { declaredRelations, hiding } = visitSurface(checkedNode.inherited, checkedNode);
  const isRelation = declaredRelations.has(field);
  if (isRelation && kind === 'picks')
    return {
      code: 'wrong_kind',
      message: `'${field}' is a relation: picks names columns; turn a relation on with \`relations\``,
    };
  // Picks never govern a relation.
  const hiddenBy = hiding.find(
    ({ picks, omits }) => !keeps(isRelation ? { omits } : { picks, omits }, field),
  );
  if (!hiddenBy) return null;
  const isOmitted = hiddenBy.omits?.includes(field);
  const byAncestor = isOmitted ? 'was omitted by ancestor' : "not in ancestor's picks";
  const byDefaults = isOmitted ? 'already excluded by defaults' : 'not visible from defaults.picks';
  const why = hiddenBy.layerIndex < ancestors.length ? byAncestor : byDefaults;
  return { code: 'not_visible', message: `'${field}' ${why}` };
};
