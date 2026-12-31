import { modelOf, own } from '@inixiative/field-map';
import { declaredEnumValues, isRelationEntry } from '../../fieldMap/entry';
import type { MapVisit } from '../../fieldMap/walk.ts';
import type { Lens } from '../types.ts';
import { keptForVisit } from './keptForVisit.ts';
import { layerNodes } from './layerNodes.ts';
import { layerValues } from './layerValues.ts';
import { turnedOnRelations } from './turnedOnRelations.ts';
import type { Policy, PolicyLayer, VisitSurface } from './types.ts';

/** What a policy shows of a visit, and nothing of its rows: it reads no clamp, source or order, so
 *  it refuses nothing. validateNarrowing finds where a layer applies with it, then checks the
 *  layer. */
export const visitSurface = (policy: Policy, at: MapVisit): VisitSurface => {
  const { lens, layer } = policy;
  return keptForVisit(policy, policy.surfaces, at, () =>
    layer ? layerSurface(lens, layer, at) : menuSurface(lens, at),
  );
};

// Every column and relation the maps declare. A column is held to a set of values by the options
// fetched for it (a surface fed back in as a lens carries them), its enum, or its own `values`.
const menuSurface = (lens: Lens, { mapName, modelName }: MapVisit): VisitSurface => {
  const map = own(lens.maps, mapName);
  const relations = new Set<string>();
  const allowedValues = new Map<string, readonly string[]>();
  for (const [field, entry] of Object.entries(modelOf(map, modelName)?.fields ?? {})) {
    if (isRelationEntry(entry)) relations.add(field);
    const declared = entry.kind === 'enum' ? declaredEnumValues(entry, map?.enums) : entry.values;
    const allowed = entry.options?.map((option) => option.value) ?? declared;
    if (allowed) allowedValues.set(field, allowed);
  }
  return { declaredRelations: relations, shownRelations: relations, hiding: [], allowedValues };
};

// What the policy above shows, less what the layer's nodes there hide. The first narrowing turns
// relations on; a later one keeps those it inherits.
const layerSurface = (lens: Lens, layer: PolicyLayer, at: MapVisit): VisitSurface => {
  const above = visitSurface(layer.above, at);
  if (layer.narrowing.at !== undefined) return above;
  const nodes = layerNodes(lens, layer.narrowing, at, layer.above.anchor.relPath);
  const omitted = new Set(nodes.flatMap(({ node }) => node.omits ?? []));
  const turnedOn =
    layer.index === 0 ? turnedOnRelations(lens, layer, at) : [...above.shownRelations];
  const isShown = (relation: string): boolean =>
    above.shownRelations.has(relation) && !omitted.has(relation);
  const hiding = nodes.map(({ node: { picks, omits } }) => ({
    picks,
    omits,
    layerIndex: layer.index,
  }));
  return {
    declaredRelations: above.declaredRelations,
    shownRelations: new Set(turnedOn.filter(isShown)),
    hiding: [...above.hiding, ...hiding],
    allowedValues: layerValues(lens, layer.narrowing, at, nodes, above.allowedValues),
  };
};
