import type { MapVisit } from '../../fieldMap/walk.ts';
import type { Policy } from '../policy';
import type { LensNarrowing } from '../types.ts';

/** The layer being checked, what it reads (`above`, what its parent shows) and what a reader of it
 *  sees (`composed`). */
export type CheckedLayer = { current: LensNarrowing; above: Policy; composed: Policy };

// Where a node applies: the parent's visits it narrows (a relation it names must be shown there), the
// composed lens's visits (where its labels, its axes and a later layer's `where` are read), and
// whether it is a model default.
export type NodeVisits = { parent: MapVisit[]; composed: MapVisit[]; isDefault: boolean };
