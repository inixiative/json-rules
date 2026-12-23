import { fieldOf, own } from '@inixiative/field-map';
import type { MapVisit } from '../../fieldMap/walk.ts';
import type { EnumNarrowing, Lens, LensNarrowing, ModelNarrowing } from '../types.ts';
import type { LayerNode } from './layerNodes.ts';
import { keeps } from './visitEffect.ts';

/** What a node picks and omits of one column's values. */
export const columnNarrowing = (
  { enumPicks, enumOmits }: ModelNarrowing,
  field: string,
): EnumNarrowing => ({
  // why: a pick that holds no list allows nothing, so a malformed layer never widens
  picks: enumPicks && Object.hasOwn(enumPicks, field) ? (enumPicks[field] ?? []) : undefined,
  omits: enumOmits ? own(enumOmits, field) : undefined,
});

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
    const ofEnum = enums && entry?.kind === 'enum' ? own(enums, entry.type) : undefined;
    const ofColumn = nodes.map(({ node }) => columnNarrowing(node, field));
    const narrowings = [ofEnum ?? {}, ...ofColumn];
    allowedValues.set(
      field,
      values.filter((value) => narrowings.every((narrowing) => keeps(narrowing, value))),
    );
  }
  return allowedValues;
};
