import { fieldOf, modelOf, own } from '@inixiative/field-map';
import { endpointKey } from '../fieldMap/endpointKey.ts';
import type {
  Bridge,
  FieldMapEntry,
  FieldMapSet,
  LensModelEntry,
  SourceOption,
} from '../fieldMap/types';
import { offeredOptions } from './offeredOptions.ts';
import { optionKey } from './optionSet.ts';
import { LensRefusal, type Policy, resolvedVisits, resolvePolicy } from './policy';
import {
  fetchedSourceValuesAt,
  type ProjectLensOptions,
  projectFields,
  sourceValuesByPathField,
} from './projectPaths.ts';
import type { Lens, LensNarrowing } from './types.ts';

const modelKey = (mapName: string, modelName: string): string => `${mapName}::${modelName}`;

type SurfaceModel = { mapName: string; modelName: string; fields: Map<string, FieldMapEntry> };

const unionFieldInto = (
  fields: Map<string, FieldMapEntry>,
  name: string,
  entry: FieldMapEntry,
): void => {
  const existing = fields.get(name);
  if (!existing) {
    fields.set(name, entry.values ? { ...entry, values: [...entry.values] } : entry);
    return;
  }
  let next = existing;
  if (entry.values && existing.values) {
    const merged = new Set([...existing.values, ...entry.values]);
    next = { ...next, values: [...merged] };
  } else if (!entry.values && existing.values) {
    next = { ...next, values: undefined };
  }
  // A later visit may carry the partition axes an earlier visit lacked; divergence was
  // already rejected before this merge.
  if (entry.groupBy !== undefined && next.groupBy === undefined) {
    next = { ...next, groupBy: entry.groupBy };
  }
  if (next !== existing) fields.set(name, next);
};

// Leak-safe total exposed surface of a narrowed lens, as a Lens. See docs/LENS.md.
export const projectModels = (
  lensOrNarrowing: Lens | LensNarrowing,
  opts: ProjectLensOptions = {},
): Lens => projectModelsWith(resolvePolicy(lensOrNarrowing), opts);

export const projectModelsWith = (policy: Policy, opts: ProjectLensOptions = {}): Lens => {
  const { lens } = policy;

  // Per-model union of fetched options (the flattened surface collapses paths):
  // dedup by (group, value) across paths — the same key the materializers use —
  // so a grouped field's partition survives the union; a later occurrence wins. Each path adds
  // only what it offers, or options one hides would come back on another's field.
  const fetchedByPathField = sourceValuesByPathField(opts);
  const offeredByModelField = new Map<string, Map<string, SourceOption>>();

  const surface = new Map<string, SurfaceModel>();
  for (const { at, effect } of resolvedVisits(policy)) {
    const { mapName, modelName } = at;
    const model = modelOf(own(lens.maps, mapName), modelName);
    if (!model) continue;
    const key = modelKey(mapName, modelName);
    let acc = surface.get(key);
    if (!acc) {
      acc = { mapName, modelName, fields: new Map() };
      surface.set(key, acc);
    }

    const fields = projectFields(policy, effect, at, model, (field) => {
      const fetched = fetchedSourceValuesAt(policy, at, field, fetchedByPathField);
      return fetched && offeredOptions(policy, at, effect.sources.get(field), fetched);
    });
    for (const [fieldName, nextEntry] of Object.entries(fields)) {
      // The surface flattens per model: two paths grouping one field by DIFFERENT axes would
      // union two incompatible partition namespaces — fail loud instead of merging them.
      const axes = nextEntry.groupBy;
      const existing = acc.fields.get(fieldName)?.groupBy;
      if (
        axes !== undefined &&
        existing !== undefined &&
        JSON.stringify(existing) !== JSON.stringify(axes)
      )
        throw new LensRefusal(
          `projectLens: '${modelName}.${fieldName}' is grouped by different axes on different paths ([${existing}] vs [${axes}]) — one surface field cannot carry two partition namespaces`,
          'invalid_source',
        );
      unionFieldInto(acc.fields, fieldName, nextEntry);
      if (!fetchedSourceValuesAt(policy, at, fieldName, fetchedByPathField)) continue;
      const byKey =
        offeredByModelField.get(`${key}::${fieldName}`) ?? new Map<string, SourceOption>();
      for (const o of nextEntry.options ?? []) byKey.set(optionKey(o.groups, o.value), o);
      offeredByModelField.set(`${key}::${fieldName}`, byKey);
    }
  }

  // Built in place: models and enums are written, entries are copied in as they are.
  const maps: Record<
    string,
    { models: Record<string, LensModelEntry>; enums?: Record<string, readonly string[]> }
  > = {};
  for (const { mapName, modelName, fields } of surface.values()) {
    let surfaceMap = own(maps, mapName);
    if (!surfaceMap) {
      surfaceMap = { models: {} };
      maps[mapName] = surfaceMap;
    }
    const fieldRecord: Record<string, FieldMapEntry> = {};
    const enumValuesByType = new Map<string, Set<string>>();
    for (const [name, entry] of fields) {
      // Fetched options win; otherwise a value-gated field surfaces its (unioned) allowed-set as
      // options, so every selectable field exposes `options` uniformly. `values` stays as the
      // validation input.
      const offered = offeredByModelField.get(`${modelKey(mapName, modelName)}::${name}`);
      const options = offered
        ? [...offered.values()]
        : (entry.options ?? entry.values?.map((v) => ({ value: v, label: v })));
      fieldRecord[name] = options ? { ...entry, options } : entry;
      if (entry.kind === 'enum' && entry.values) {
        const set = enumValuesByType.get(entry.type) ?? new Set<string>();
        for (const v of entry.values) set.add(v);
        enumValuesByType.set(entry.type, set);
      }
    }
    surfaceMap.models[modelName] = {
      ...modelOf(own(lens.maps, mapName), modelName),
      fields: fieldRecord,
    };

    for (const [enumType, values] of enumValuesByType) {
      surfaceMap.enums ??= {};
      surfaceMap.enums[enumType] = [...values];
    }
  }

  // Keep a bridge only if one of its injected bridge-fields survived (else it
  // touches unexposed surface and its `on` keys would leak).
  const bridges: Bridge[] | undefined = lens.bridges?.filter((b) => {
    const [a, bb] = b.endpoints;
    const aMap = own(maps, a.fieldMap);
    if (!('model' in a))
      return Object.keys(aMap?.models ?? {}).some(
        (model) => fieldOf(aMap, model, endpointKey(bb)) !== undefined,
      );
    const aExposesB = fieldOf(aMap, a.model, endpointKey(bb));
    const bExposesA = fieldOf(own(maps, bb.fieldMap), bb.model, endpointKey(a));
    return aExposesB !== undefined || bExposesA !== undefined;
  });

  const result: FieldMapSet = { maps };
  if (bridges && bridges.length > 0) result.bridges = bridges;

  return { ...result, mapName: policy.anchor.mapName, model: policy.anchor.modelName };
};
