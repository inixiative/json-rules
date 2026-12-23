import type { FieldMapEntry, LensModelEntry } from '../../fieldMap/types';
import type { MapVisit } from '../../fieldMap/walk.ts';
import type { Condition, OrderBy } from '../../types.ts';
import type { Lens, LensNarrowing } from '../types.ts';

/** A `where` as its layer wrote it, and that layer's index in the chain. */
export type LayeredWhere = { where: Condition; layer: number };

export type VisitEffect = {
  picks: Set<string> | null;
  omits: Set<string>;
  enumValuesByField: Map<string, readonly string[]>;
  whereClauses: Condition[];
  /** The visit's `where`s as each layer wrote them, unnarrowed, with the chain index of that
   *  layer — a narrowed clause carries the parent's clamps on the hops it crosses, which a mirror
   *  of the lens reports at their own path, and a `where` reads through the layers above its own
   *  only. `pathWheres` are the path's (`root`, a relation object, every layer); `modelWheres` the
   *  visited model's own default's (`mapDefaults[map].models[model].where`, every layer). */
  pathWheres: LayeredWhere[];
  modelWheres: LayeredWhere[];
  sources: Map<string, Condition[]>;
  /** Per-field source eligibility wheres as each layer wrote them, unnarrowed: what a source plan
   *  narrows under the whole lens, as a rule is. */
  sourceWheres: Map<string, Condition[]>;
  /** Per-field display label (from a SourceSpec's `label`): a sibling column or a dotted
   * to-one path; a later layer wins. */
  sourceLabels: Map<string, string>;
  /** Per-field option-partition axes (from a SourceSpec's `groupBy`, normalized); a later layer wins. */
  sourceGroupBys: Map<string, string[]>;
  /** The chain index of the earliest layer that declared each source's label / axes (keyed by
   *  `declaredKey`): every layer after it that hides one of those columns drops it. */
  sourceDeclaredAt: Map<string, number>;
  /** Fields whose path source points at the model's own source (`from: 'mapDefaults'`), with
   *  the chain index of the earliest layer that points: the layers above it still carry. */
  sourcesFromMapDefaults: Map<string, number>;
  /** The relations turned on at this visit and not omitted: the only ones a rule, a source
   *  label or axis, a read or a fetch may cross from here. */
  relations: Set<string>;
  /** Every relation field of the visit's model: what `picks` never governs. */
  relationFields: Set<string>;
  /** The order this visit's rows come back in when it is a to-many relation: the last `orderBy`
   *  declared (a later layer over an earlier, the path over the model default), or null. */
  orderBy: OrderBy | null;
};

export type Policy = {
  lens: Lens;
  chain: LensNarrowing[];
  /** The first narrowing over the base lens — the one layer that turns relations on. A policy
   *  whose chain a caller filters keeps it, so a dropped layer never makes another one first. */
  origin?: LensNarrowing;
  /** A read off the menu: any relation not omitted, turned on or not. The first narrowing's
   *  clamps read the schema this way; column visibility still applies. */
  clamp?: boolean;
  /** What this call has worked out, shared by the policies it derives. */
  memo?: CallMemo;
  /** A layer whose own clamps are dropped (a source pointer's), keeping the chain's indices — so
   *  later layers' clamps still read through it. */
  skipClampsOf?: LensNarrowing;
  /** Skip the runtime vetting of later layers' clamps: validateNarrowing enumerating the visits
   *  they apply at before it checks them. */
  unvetted?: boolean;
  /** A layer whose own picks and omits are not applied, keeping the chain's indices: a source's
   *  label or axes read what every layer but the one declaring them shows. */
  skipHidingOf?: LensNarrowing;
  /** validateNarrowing running the postures: each runs as at runtime and refuses what it refuses,
   *  but compiles nothing, so no value — a binding, the clock, a literal — is read. */
  inspect?: boolean;
};

/** One call's work, kept for that call alone — never past it, so a narrowing edited in place reads
 *  fresh next time (the default trees excepted, kept on the first narrowing by fingerprint). */
export type CallMemo = {
  /** The model-default trees, by spelled node. */
  trees: Map<string, DefaultTree>;
  /** The later clamps already checked at a visit, keyed by clamp, visit and the layers it reads
   *  through. */
  vetted: Set<string>;
  /** The visits resolved, keyed by visit and the policy's layers. */
  effects: Map<string, ResolvedVisit>;
  /** Where each visit stands: its trail and the relations the first narrowing turns on there,
   *  keyed by visit and that narrowing. */
  places: Map<string, Place>;
  /** Each model's fields as read. */
  models: Map<LensModelEntry, ModelFields>;
  /** Each clamp's first bare value ref and first ref climbing out of it. */
  refs: Map<Condition, { bare: string | null; escaping: string | null }>;
  /** Why toPrisma can't compile a condition at a model (null: it can), by map and model. */
  compiles: Map<Condition, Map<string, string | null>>;
};

export type Place = { trail: MapVisit[] | null; turnedOn: string[] };
export type ModelFields = { relations: Set<string>; gated: [string, FieldMapEntry][] };

/** A resolved visit, and — resolved unvetted — the checks of its later clamps not yet made. */
export type ResolvedVisit = { effect: VisitEffect; unchecked: (() => void)[] | null };

// The relations the model defaults turn on below one spelled node (the anchor, or a path spelled
// under `root`): for each node of the tree, keyed by its relation path below the spelled node,
// the relations it crosses.
export type DefaultTree = Map<string, string[]>;
