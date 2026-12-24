import type { FieldMapEntry } from '../../fieldMap/types';
import type { MapVisit } from '../../fieldMap/walk.ts';
import type { ValidationIssue } from '../../validation';
import type { LensRefusal, Policy } from '../policy';
import type { LensNarrowing, ModelNarrowing } from '../types.ts';

/** The layer being checked, and what is wrong with it so far. */
export type CheckedLayer = {
  narrowing: LensNarrowing;
  /** The layers above it, outermost first; none for the first narrowing over the base lens. */
  ancestors: readonly LensNarrowing[];
  isFirst: boolean;
  /** What its parent shows: all it may name. */
  above: Policy;
  /** What a reader of it sees. */
  composed: Policy;
  /** One found at several visits is here once for each. */
  errors: ValidationIssue[];
  /** What the runtime refused while the check ran it. */
  refusals: LensRefusal[];
};

/** One node of the layer: a model default, a path's, or a relation object under either. As a visit
 *  it is one of `inherited`, where a model default starts at its own model; the visits it applies
 *  to are `parentVisits` and `composedVisits`. */
export type CheckedNode = MapVisit & {
  node: ModelNarrowing;
  path: string;
  /** What is left where it stands: for a path's node, by its parent and its own layer's model
   *  defaults; for a model default, on its model, by the defaults above. */
  inherited: Policy;
  fields: Readonly<Record<string, FieldMapEntry>>;
  /** Written under `mapDefaults`: a model default, or a relation object under one. */
  isDefault: boolean;
  /** Reached through a to-one relation: one row, with nothing to order. */
  isToOne: boolean;
  /** Its visits on the parent, where a relation it names must be shown and its axes are held to
   *  those in force. */
  parentVisits: readonly MapVisit[];
  /** Its visits on the composed lens, where its labels, its axes and a later layer's clamps and
   *  order are read. */
  composedVisits: readonly MapVisit[];
};
