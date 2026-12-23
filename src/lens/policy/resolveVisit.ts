import { modelOf, own, separatedKey } from '@inixiative/field-map';
import { declaredEnumValues, isRelationEntry } from '../../fieldMap/entry';
import type { MapVisit } from '../../fieldMap/walk.ts';
import type { Lens } from '../types.ts';
import { layeredSource } from './layeredSource.ts';
import { type LayerNode, layerNodes, OFF_PATH } from './layerNodes.ts';
import { layerValues } from './layerValues.ts';
import { readOrderBy } from './orderBy.ts';
import { readClamp } from './readClamp.ts';
import { turnedOnRelations } from './turnedOnRelations.ts';
import type { Policy, PolicyLayer, VisitEffect } from './types.ts';

/** What a policy shows of a visit, and what its rows carry there. A clamp or an order
 *  validateNarrowing refuses is refused here too, never applied. */
export const resolveVisit = (policy: Policy, at: MapVisit): VisitEffect => {
  const { lens, layer, visits } = policy;
  // The menu shows a model alike wherever it is reached.
  const key = separatedKey(at.mapName, at.modelName, ...(layer ? at.relPath : []));
  const kept = visits.get(key);
  if (kept) return kept;
  const effect = layer ? layerVisit(lens, layer, at) : menuVisit(lens, at);
  visits.set(key, effect);
  return effect;
};

// Every column and relation the maps declare. A column is held to a set of values by the options
// fetched for it (a surface fed back in as a lens carries them), its enum, or its own `values`.
const menuVisit = (lens: Lens, { mapName, modelName }: MapVisit): VisitEffect => {
  const map = own(lens.maps, mapName);
  const relations = new Set<string>();
  const values = new Map<string, readonly string[]>();
  for (const [field, entry] of Object.entries(modelOf(map, modelName)?.fields ?? {})) {
    if (isRelationEntry(entry)) relations.add(field);
    const declared = entry.kind === 'enum' ? declaredEnumValues(entry, map?.enums) : entry.values;
    const held = entry.options?.map((option) => option.value) ?? declared;
    if (held) values.set(field, held);
  }
  return {
    relationFields: relations,
    relations,
    hiding: [],
    values,
    clamps: [],
    sources: new Map(),
    orderBy: null,
  };
};

// What the policy above shows, less what the layer's nodes there hide. The first narrowing turns
// relations on; a later one keeps those it inherits.
const layerVisit = (lens: Lens, layer: PolicyLayer, at: MapVisit): VisitEffect => {
  const above = resolveVisit(layer.above, at);
  const nodes = layerNodes(lens, layer.narrowing, at);
  const omitted = new Set(nodes.flatMap(({ node }) => node.omits ?? []));
  const turnedOn = layer.index === 0 ? turnedOnRelations(lens, layer, at) : [...above.relations];
  const shape: VisitEffect = {
    ...above,
    relations: new Set(turnedOn.filter((name) => above.relations.has(name) && !omitted.has(name))),
    hiding: [
      ...above.hiding,
      ...nodes.map(({ node: { picks, omits } }) => ({ picks, omits, layer: layer.index })),
    ],
    values: layerValues(lens, layer.narrowing, at, nodes, above.values),
  };
  const readsRows = !layer.shapeOnly && at.relPath !== OFF_PATH;
  return readsRows ? { ...shape, ...layerRows(layer, at, nodes, above) } : shape;
};

// What the rows of a visit carry once the layer's nodes there are read, each through the layers
// above.
const layerRows = (
  layer: PolicyLayer,
  at: MapVisit,
  nodes: readonly LayerNode[],
  above: VisitEffect,
): Pick<VisitEffect, 'clamps' | 'sources' | 'orderBy'> => {
  const clamps = [...above.clamps];
  const sources = new Map(above.sources);
  let { orderBy } = above;
  for (const { node, place } of nodes) {
    orderBy = readOrderBy(node.orderBy, layer, at) ?? orderBy;
    if (node.where !== undefined) {
      const onRootRow = place === 'path' && at.relPath.length === 0;
      const clamp = readClamp(node.where, layer, at, onRootRow);
      clamps.push({ ...clamp, isDefault: place === 'default' });
    }
    for (const [field, entry] of Object.entries(node.sources ?? {}))
      sources.set(field, layeredSource(sources.get(field), entry, layer, at));
  }
  return { clamps, sources, orderBy };
};
