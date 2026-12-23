import { modelOf, own, separatedKey } from '@inixiative/field-map';
import { declaredEnumValues, isRelationEntry } from '../../fieldMap/entry';
import type { LensFieldMap, LensModelEntry } from '../../fieldMap/types';
import type { Condition } from '../../types.ts';
import { orderByShapeIssues } from '../../window';
import { narrowAt } from '../narrowRule.ts';
import type { ModelDefaultNarrowing, ModelNarrowing } from '../types.ts';
import { accumulateInto } from './accumulateNode.ts';
import { clampRefs, laterClampIssues } from './clampRefs.ts';
import { accumulateEnumFields, intersectIntoMap, unionIntoMap } from './enumValues.ts';
import { layerNodes, visitTrail } from './layerNodes.ts';
import { idOf, idOrNone } from './objectId.ts';
import { orderByIssues } from './orderBy.ts';
import { escapingClampRef, misanchoredPath, refusedOrderBy, unshownClamp } from './refusals.ts';
import { turnedOnAt } from './turnedOnRelations.ts';
import type { ModelFields, Policy, VisitEffect } from './types.ts';
import { visitKey } from './visitKey.ts';

/** A relPath reached from no anchor — `resolveVisit` then applies the model's own defaults only:
 * the model-intrinsic visit a model default's clamp and source are checked at. */
export const OFF_PATH: readonly string[] = ['__offpath__'];

// What resolveVisit reads off a model on every visit: its relation fields, and the fields a set of
// values gates (options, an enum, or `values`).
const modelFields = (model: LensModelEntry): ModelFields => {
  const entries = Object.entries(model.fields);
  return {
    relations: new Set(entries.filter(([, entry]) => isRelationEntry(entry)).map(([f]) => f)),
    gated: entries.filter(
      ([, entry]) =>
        entry.options !== undefined || entry.kind === 'enum' || entry.values !== undefined,
    ),
  };
};

export const resolveVisit = (
  policy: Policy,
  mapName: string,
  modelName: string,
  relPath: readonly string[],
): VisitEffect => {
  const key = policy.memo ? visitKey(policy, mapName, modelName, relPath) : null;
  const kept = key === null ? undefined : policy.memo?.effects.get(key);
  if (kept) {
    // Resolved unvetted earlier: vetted, its later clamps are checked now, as a fresh resolve would.
    if (!policy.unvetted && kept.unchecked) {
      for (const check of kept.unchecked) check();
      kept.unchecked = null;
    }
    return kept.effect;
  }
  const unchecked: (() => void)[] = [];
  const out: VisitEffect = {
    picks: null,
    omits: new Set(),
    enumValuesByField: new Map(),
    whereClauses: [],
    pathWheres: [],
    modelWheres: [],
    sources: new Map(),
    sourceWheres: new Map(),
    sourceLabels: new Map(),
    sourceGroupBys: new Map(),
    sourceDeclaredAt: new Map(),
    sourcesFromMapDefaults: new Map(),
    relations: new Set(),
    relationFields: new Set(),
    orderBy: null,
  };

  const fieldMap: LensFieldMap | undefined = own(policy.lens.maps, mapName);
  const model = modelOf(fieldMap, modelName);
  if (!model) return out;
  let fields = policy.memo?.models.get(model);
  if (!fields) {
    fields = modelFields(model);
    policy.memo?.models.set(model, fields);
  }
  out.relationFields = fields.relations;
  const at = { mapName, modelName, relPath };
  const origin = policy.origin ?? policy.chain[0];
  const placeKey = separatedKey(idOrNone(origin), mapName, modelName, ...relPath);
  let place = policy.memo?.places.get(placeKey);
  if (!place) {
    const trail = visitTrail(policy, at);
    place = { trail, turnedOn: origin ? turnedOnAt(policy, origin, at, trail) : [] };
    policy.memo?.places.set(placeKey, place);
  }
  const { trail } = place;

  const fieldEnumPicks = new Map<string, Set<string>>();
  const fieldEnumOmits = new Map<string, Set<string>>();
  const typeEnumPicks = new Map<string, Set<string>>();
  const typeEnumOmits = new Map<string, Set<string>>();

  // A layer's own conditions read through its parent: the relations they reach carry the
  // clamps of every layer above, as a user rule's do — a child can't see what its parent hides.
  let narrow = (condition: Condition): Condition => condition;
  let current = 0;
  let vet: (condition: Condition, source?: boolean) => void = () => {};
  let vetOrderBy: (orderBy: unknown) => boolean = () => true;
  let clamps = true;
  let hiding = true;
  const applyNode = (n: ModelDefaultNarrowing | ModelNarrowing, ownDefault = false): void => {
    accumulateInto(out, n, narrow, current, vet, vetOrderBy, clamps, hiding, ownDefault);
    accumulateEnumFields(fieldEnumPicks, fieldEnumOmits, n);
  };

  for (const [layer, narrowing] of policy.chain.entries()) {
    current = layer;
    // A later layer's clamps read through every layer above it, a pointer's included.
    const parent: Policy = {
      ...policy,
      clamp: false,
      skipClampsOf: undefined,
      skipHidingOf: undefined,
      chain: policy.chain.slice(0, layer),
    };
    // No row is read off the anchor's paths, so nothing is clamped or ordered there.
    clamps = narrowing !== policy.skipClampsOf && trail !== null;
    hiding = narrowing !== policy.skipHidingOf;
    narrow = (condition) =>
      layer === 0 ? condition : narrowAt(condition, parent, { mapName, modelName, relPath });
    for (const [enumName, enumN] of Object.entries(
      own(narrowing.mapDefaults, mapName)?.enums ?? {},
    )) {
      if (enumN.picks) intersectIntoMap(typeEnumPicks, enumName, enumN.picks);
      if (enumN.omits) unionIntoMap(typeEnumOmits, enumName, enumN.omits);
    }
    const nodes = layerNodes(narrowing, at, trail);
    // A clamp refused at construction (validateNarrowing) is refused here too, never applied.
    const clampParent: Policy | null = layer === 0 ? null : parent;
    const vetClamp =
      (rootClamp: boolean) =>
      (condition: Condition, source = false): void => {
        let refs = policy.memo?.refs.get(condition);
        if (!refs) {
          refs = clampRefs(condition);
          policy.memo?.refs.set(condition, refs);
        }
        // Only the root `where` stands on the root row; a source's eligibility reads option rows.
        if (refs.bare !== null && !(rootClamp && !source)) throw misanchoredPath(refs.bare);
        if (refs.escaping !== null) throw escapingClampRef(refs.escaping);
        if (!clampParent) return;
        const check = (): void => {
          const key =
            typeof condition === 'object' && condition !== null
              ? separatedKey(
                  String(idOf(condition)),
                  visitKey(clampParent, mapName, modelName, relPath),
                )
              : null;
          if (key !== null && clampParent.memo?.vetted.has(key)) return;
          const [issue] = laterClampIssues(condition, clampParent, at);
          if (issue) throw unshownClamp(issue);
          if (key !== null) clampParent.memo?.vetted.add(key);
        };
        if (policy.unvetted) unchecked.push(check);
        else check();
      };
    vet = vetClamp(false);
    // An orderBy refused at construction is refused here too: whether it is well formed (only that
    // one is ever applied), and — vetted — the rest of validateNarrowing's check.
    vetOrderBy = (orderBy) => {
      if (trail === null) return false;
      const check = (): void => {
        const [issue] = orderByIssues(orderBy, parent, at, 'orderBy');
        if (issue) throw refusedOrderBy(issue);
      };
      if (policy.unvetted) unchecked.push(check);
      else check();
      return orderByShapeIssues(orderBy, 'orderBy').length === 0;
    };
    for (const node of nodes.passed) applyNode(node);
    if (nodes.own) applyNode(nodes.own, true);
    if (nodes.path) {
      vet = vetClamp(relPath.length === 0 && trail !== null);
      applyNode(nodes.path);
    }
  }
  // The first narrowing over the base lens turns relations on — the base is the menu — along its
  // spelled paths and the model-default tree below each; a later layer only narrows what it
  // inherits. exposedₖ = exposedₖ₋₁ ∧ ¬hideₖ.
  if (origin && policy.chain.includes(origin))
    for (const relation of place.turnedOn)
      if (out.relationFields.has(relation) && !out.omits.has(relation)) out.relations.add(relation);

  for (const [fieldName, entry] of fields.gated) {
    const isEnum = entry.kind === 'enum';
    // Enums draw from the registry; any other kind (scalar, Json) is gated by an explicit
    // `values` set. A hydrated source's folded `options` gate too and win when present — a
    // consumer re-feeds an exposed surface here, so this is load-bearing (see
    // test/lens.sourceOptionsGating.test.ts).
    const optionValues = entry.options?.map((o) => o.value);
    const baseValues =
      optionValues ?? (isEnum ? declaredEnumValues(entry, fieldMap?.enums) : entry.values);
    if (!baseValues) continue;
    let vals: readonly string[] = baseValues;
    if (isEnum) {
      const typePicks = typeEnumPicks.get(entry.type);
      const typeOmits = typeEnumOmits.get(entry.type);
      if (typePicks) vals = vals.filter((v) => typePicks.has(v));
      if (typeOmits) vals = vals.filter((v) => !typeOmits.has(v));
    }
    const fp = fieldEnumPicks.get(fieldName);
    const fo = fieldEnumOmits.get(fieldName);
    if (fp) vals = vals.filter((v) => fp.has(v));
    if (fo) vals = vals.filter((v) => !fo.has(v));
    out.enumValuesByField.set(fieldName, vals);
  }

  if (key !== null)
    policy.memo?.effects.set(key, { effect: out, unchecked: unchecked.length ? unchecked : null });
  return out;
};
