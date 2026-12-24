import type {
  EnumNarrowing,
  LensNarrowing,
  ModelNarrowing,
  NarrowingDefaults,
  SourceSpec,
} from '../types.ts';

// Each object must name exactly its type's keys, so a key added to a type fails the build here.
const keysOf = <T>(keys: Record<keyof T, true>): readonly string[] => Object.keys(keys);

export const LAYER_KEYS = keysOf<LensNarrowing>({ parent: true, root: true, mapDefaults: true });

export const DEFAULTS_KEYS = keysOf<NarrowingDefaults>({ models: true, enums: true });

export const ENUM_KEYS = keysOf<EnumNarrowing>({ picks: true, omits: true });

export const SOURCE_SPEC_KEYS = keysOf<SourceSpec>({
  where: true,
  label: true,
  groupBy: true,
  from: true,
});

export const NODE_KEYS = keysOf<ModelNarrowing>({
  picks: true,
  omits: true,
  enumPicks: true,
  enumOmits: true,
  where: true,
  sources: true,
  relations: true,
  orderBy: true,
});
