import { fieldOf, own } from '@inixiative/field-map';
import type { MapVisit } from '../../fieldMap/walk.ts';
import type { Lens, LensNarrowing } from '../types.ts';
import type { LayerNode } from './layerNodes.ts';

/** What a layer leaves of each value-gated column's allowed values at a visit: its narrowing of the
 *  enum, then each node's of the column. */
export const layerValues = (
  lens: Lens,
  narrowing: LensNarrowing,
  at: MapVisit,
  nodes: readonly LayerNode[],
  above: ReadonlyMap<string, readonly string[]>,
): ReadonlyMap<string, readonly string[]> => {
  const enums = own(narrowing.mapDefaults, at.mapName)?.enums;
  const allowedValues = new Map<string, readonly string[]>();
  for (const [field, values] of above) {
    const entry = fieldOf(own(lens.maps, at.mapName), at.modelName, field);
    const type = enums && entry?.kind === 'enum' ? own(enums, entry.type) : undefined;
    const picks = nodes.flatMap(({ node }) =>
      // why: a pick that holds no list allows nothing, so a malformed layer never widens
      node.enumPicks && Object.hasOwn(node.enumPicks, field)
        ? [own(node.enumPicks, field) ?? []]
        : [],
    );
    const nodeOmits = nodes.map(({ node }) => node.enumOmits && own(node.enumOmits, field));
    const omits = [type?.omits, ...nodeOmits].flatMap((values) => values || []);
    const allows = (value: string): boolean =>
      [type?.picks, ...picks].every((list) => !list || list.includes(value)) &&
      !omits.includes(value);
    allowedValues.set(field, values.filter(allows));
  }
  return allowedValues;
};
