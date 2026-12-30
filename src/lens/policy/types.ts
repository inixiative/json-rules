import type { MapVisit } from '../../fieldMap/walk.ts';
import type { Condition, OrderBy } from '../../types.ts';
import type { ValidationIssue } from '../../validation';
import type { Lens, LensNarrowing } from '../types.ts';

/** An issue before the path it is reported at is known. */
export type PathlessIssue = Omit<ValidationIssue, 'path'>;

/** What a reader sees through a lens, down to one of its layers. The menu, the base lens every
 *  chain starts from, is no layer: it shows every column and relation its maps declare. */
export type Policy = {
  lens: Lens;
  /** The visit this policy is anchored at: `anchorVisit(lens)` by default, or the visit reached by
   *  any `subLens` (`at`) layer(s) in the chain. */
  anchor: MapVisit;
  layer: PolicyLayer | null;
  /** What each visit read so far shows, and its effect. A policy lasts one call, so an edited lens
   *  reads fresh. */
  surfaces: Map<string, VisitSurface>;
  effects: Map<string, VisitEffect>;
};

export type PolicyLayer = {
  narrowing: LensNarrowing;
  /** What its parent shows: all it may read, and all it may narrow. */
  above: Policy;
  /** Its position in the chain, from 0 (messages and docs/LENS.md count from 1). */
  index: number;
  /** The first narrowing's default trees, by the path of the spelled node each grows under. */
  trees: Map<string, DefaultTree>;
};

/** The relations model defaults turn on below one spelled node, grown breadth-first as far as a
 *  visit has asked: a lens over a large schema is read one value at a time. */
export type DefaultTree = {
  /** The relations each visit of the tree crosses, by its relation path. */
  edges: Map<string, string[]>;
  /** The models on the spelled path or in the tree: each is entered once. */
  entered: Set<string>;
  queue: MapVisit[];
};

/** What a visit shows. */
export type VisitSurface = {
  /** Every relation its model declares: `picks` never governs one. */
  declaredRelations: ReadonlySet<string>;
  /** Those turned on here and not omitted: the only ones a reader may cross. */
  shownRelations: ReadonlySet<string>;
  hiding: readonly Hiding[];
  /** The values each value-gated column may take. */
  allowedValues: ReadonlyMap<string, readonly string[]>;
};

/** Which of a visit's rows are in scope, the options their columns offer, and their order. */
export type VisitDataNarrowing = {
  clamps: readonly VisitClamp[];
  sources: ReadonlyMap<string, VisitSource>;
  /** The order its rows come back in, where it is read as many: the last one declared. */
  orderBy: OrderBy | null;
};

export type VisitEffect = VisitSurface & VisitDataNarrowing;

/** One node's picks and omits. */
type Hiding = { picks?: readonly string[]; omits?: readonly string[]; layerIndex: number };

/** A `where` as its layer wrote it, and as it reads: every relation it crosses carrying the clamps
 *  of the layers above. */
export type LayeredWhere = { where: Condition; narrowed: Condition; layerIndex: number };

/** A `where` on a visit's rows; `isModelDefault`: its model's own default, not the path's. */
export type VisitClamp = LayeredWhere & { isModelDefault: boolean };

/** A column's declared source, composed across the layers. */
export type VisitSource = {
  wheres: readonly Pick<LayeredWhere, 'where' | 'narrowed'>[];
  label?: string;
  /** Every label ever declared on this source while its field was shown, across layers: a later
   *  layer hiding the field, shutting the source or relabelling it never reopens an earlier label
   *  for rule comparisons. */
  blockedLabels: readonly string[];
  groupBy?: string[];
  /** The first layer that points it at its model's own source (`from: 'mapDefaults'`). */
  pointerLayerIndex?: number;
};
