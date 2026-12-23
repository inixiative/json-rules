import type { MapVisit } from '../../fieldMap/walk.ts';
import type { Condition, OrderBy } from '../../types.ts';
import type { Lens, LensNarrowing } from '../types.ts';

/** What a reader sees through one layer of a lens: a narrowing read over the policy above it. The
 *  menu, the base lens every chain starts from, is no layer: it shows all its maps declare. */
export type Policy = {
  lens: Lens;
  layer: PolicyLayer | null;
  /** Read for what it shows alone, the clamps, sources and orders of every layer left unread:
   *  validateNarrowing finds where a layer applies before it checks them. */
  shapeOnly: boolean;
  /** Each visit resolved so far. A policy lasts one call, so an edited lens reads fresh. */
  visits: Map<string, VisitEffect>;
};

export type PolicyLayer = {
  narrowing: LensNarrowing;
  above: Policy;
  /** Its place in the chain, from 0. */
  index: number;
  /** The first narrowing's default trees, by the path of the spelled node each grows under. */
  trees: Map<string, DefaultTree>;
};

/** The relations model defaults turn on below one spelled node, grown breadth-first as far as a
 *  visit has asked. */
export type DefaultTree = {
  /** The relations each visit of the tree crosses, by its relation path. */
  edges: Map<string, string[]>;
  /** The models on the spelled path or in the tree: each is entered once. */
  entered: Set<string>;
  queue: MapVisit[];
};

/** What a visit shows, and what its rows carry. */
export type VisitEffect = {
  /** Every relation its model declares: `picks` never governs one. */
  relationFields: ReadonlySet<string>;
  /** The relations turned on here and not omitted: the only ones a reader may cross. */
  relations: ReadonlySet<string>;
  hiding: readonly Hiding[];
  /** The values each value-gated column may take. */
  values: ReadonlyMap<string, readonly string[]>;
  clamps: readonly VisitClamp[];
  sources: ReadonlyMap<string, VisitSource>;
  /** The order its rows come back in, where it is read as many: the last one declared. */
  orderBy: OrderBy | null;
};

/** One node's picks and omits, and the layer that wrote them. */
export type Hiding = { picks?: readonly string[]; omits?: readonly string[]; layer: number };

/** A `where` as its layer wrote it, and as it reads: every relation it crosses carrying the clamps
 *  of the layers above. */
export type LayeredWhere = { where: Condition; narrowed: Condition; layer: number };

/** A `where` on a visit's rows; `isDefault`: its model's own default, not the path's. */
export type VisitClamp = LayeredWhere & { isDefault: boolean };

/** A column's declared source, composed across the layers. */
export type VisitSource = {
  wheres: readonly LayeredWhere[];
  label?: InForce<string>;
  groupBy?: InForce<string[]>;
  /** The first layer that points it at its model's own source (`from: 'mapDefaults'`). */
  pointsFrom?: number;
};

/** The value the layers settle on, and the layer that set it: restating it doesn't move it. */
export type InForce<T> = { value: T; layer: number };
