import { fieldOf, own } from '@inixiative/field-map';
import type { MapVisit } from '../../fieldMap/walk.ts';
import type { Lens, LensNarrowing } from '../types.ts';
import type { LayerNode } from './layerNodes.ts';

/** What a layer leaves of each value-gated column's values at a visit: its narrowing of the enum,
 *  then each node's of the column. */
export const layerValues = (
  lens: Lens,
  narrowing: LensNarrowing,
  at: MapVisit,
  nodes: readonly LayerNode[],
  above: ReadonlyMap<string, readonly string[]>,
): ReadonlyMap<string, readonly string[]> => {
  const enums = own(narrowing.mapDefaults, at.mapName)?.enums;
  const left = new Map<string, readonly string[]>();
  for (const [field, values] of above) {
    const entry = fieldOf(own(lens.maps, at.mapName), at.modelName, field);
    const type = entry?.kind === 'enum' ? own(enums, entry.type) : undefined;
    const picks = nodes.flatMap(({ node }) =>
      // why: a pick that holds no list allows nothing, so a malformed layer never widens
      node.enumPicks && Object.hasOwn(node.enumPicks, field)
        ? [own(node.enumPicks, field) ?? []]
        : [],
    );
    const omits = nodes.flatMap(({ node }) => own(node.enumOmits, field) ?? []);
    const allows = (value: string): boolean =>
      [...(type?.picks ? [type.picks] : []), ...picks].every((list) => list.includes(value)) &&
      ![...(type?.omits ?? []), ...omits].includes(value);
    left.set(field, values.filter(allows));
  }
  return left;
};
