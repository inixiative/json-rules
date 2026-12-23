import { fieldOf, modelOf, own } from '@inixiative/field-map';
import { declaredEnumValues, isRelationEntry } from '../fieldMap/entry';
import type { FieldMapEntry, LensFieldMap } from '../fieldMap/types';
import { type MapVisit, relationTargetOf } from '../fieldMap/walk.ts';
import { formatPathSegments } from '../scope';
import type { Condition } from '../types.ts';
import {
  throwIfInvalid,
  type ValidationIssue,
  type ValidationResult,
  validateRule,
  validationResult,
} from '../validation';
import { validateBindNames } from './bindings.ts';
import { collectChain, getLensRoot } from './chain.ts';
import { toLensSelectWith } from './lensRows.ts';
import { narrowAt } from './narrowRule.ts';
import {
  anchorVisit,
  clampRefusal,
  declaresModelSource,
  hiddenHop,
  isSourceSpec,
  LensRefusal,
  layerOver,
  modelDefault,
  normalizeGroupBy,
  normalizeSource,
  OFF_PATH,
  orderByIssues,
  type Policy,
  policyAbove,
  resolveVisit,
  type ShownVisit,
  shownSourceRead,
  shownVisits,
  undeclaredModelSource,
} from './policy';
import { projectModelsWith } from './projectModels.ts';
import { lensVisitWith } from './projectPaths.ts';
import { type SourcePlan, sourcePlansWith, toOnePathError } from './sourceOptions.ts';
import type {
  EnumNarrowing,
  LensNarrowing,
  ModelDefaultNarrowing,
  ModelNarrowing,
  SourceSpec,
} from './types.ts';
import { checkConditionAtVisit } from './validateRuleInLens.ts';

/** The layer being checked, what it reads (`above`, what its parent shows) and what a reader of it
 *  sees (`composed`); the shapes are the same for what they show alone, no clamp read. */
type LayerCheck = {
  current: LensNarrowing;
  above: Policy;
  composed: Policy;
  aboveShape: Policy;
  composedShape: Policy;
};

// A where filters incoming rows, so its refs must resolve on the parent surface at the visit it
// is anchored to — never against this layer's own picks/omits, and never against a re-anchored
// lens: the policy keeps its real root so a bare `path` ref (the root row) is gated at
// the lens anchor while `field` and `$.` refs are gated at the visit. In the first narrowing it
// may cross any relation; in a later layer only what the parent exposes.
const validateWhere = (
  condition: Condition | undefined,
  above: Policy,
  visits: readonly MapVisit[],
  position: string,
  errors: ValidationIssue[],
): void => {
  if (condition === undefined) return;
  for (const { path, code, message } of validateRule(condition).errors)
    if (code === 'unknown_key')
      errors.push({ path: position, code, message: `'${path}' ${message}` });
  // Only the root's own where stands on the root row.
  const refusal = clampRefusal(condition, position === 'root.where');
  if (refusal) {
    errors.push({ path: position, code: refusal.code, message: refusal.message });
    return;
  }
  const seen = new Set<string>();
  for (const at of visits) {
    for (const v of checkConditionAtVisit(condition, above, at)) {
      // The gate's own code carries through: what is wrong, not only that something is.
      const message = v.message.startsWith(`'${v.path}'`) ? v.message : `'${v.path}' ${v.message}`;
      if (seen.has(message)) continue;
      seen.add(message);
      errors.push({ path: position, code: v.code, message });
    }
  }
};

// A label or axis is client-visible option data: at every visit the node applies to, it may cross
// only relations the lens shows there, and read only what every layer but the one that set it shows
// (`shownSourceRead`, the rule projectLens enforces). That layer stays free to source a column it
// hides — visibility ≠ materialization within one layer.
const validateSourceTargetVisibility = (
  narrowing: ModelNarrowing | ModelDefaultNarrowing,
  policy: Policy,
  visits: readonly MapVisit[],
  position: string,
  errors: ValidationIssue[],
): void => {
  const reported = new Set<string>();
  for (const at of visits) {
    const effect = resolveVisit(policy, at);
    for (const [field, entry] of Object.entries(narrowing.sources ?? {})) {
      const spec = normalizeSource(entry);
      for (const kind of ['label', 'groupBy'] as const) {
        if (spec[kind] === undefined || reported.has(`${field}|${kind}`)) continue;
        // The value in force is what's checked; only the node that set it is at fault.
        const declared = kind === 'label' ? spec.label : normalizeGroupBy(spec.groupBy);
        const inForce = effect.sources.get(field)?.[kind];
        if (JSON.stringify(declared) !== JSON.stringify(inForce?.value)) continue;
        const paths = [declared ?? []].flat();
        const off = paths.map((path) => hiddenHop(policy, at, path)).find((hop) => hop !== null);
        if (off) {
          reported.add(`${field}|${kind}`);
          errors.push({
            path: `${position}.sources.${field}`,
            code: 'invalid_source',
            message: `${kind} '${String(spec[kind])}' crosses '${off}', a relation the lens does not show there (not turned on, or omitted)`,
          });
          continue;
        }
        if (shownSourceRead<string | string[]>(policy, at, inForce) !== undefined) continue;
        reported.add(`${field}|${kind}`);
        errors.push({
          path: `${position}.sources.${field}`,
          code: 'invalid_source',
          message: `${kind} '${String(spec[kind])}' reads a column hidden by another layer`,
        });
      }
    }
  }
};

// Why a field a layer names is already hidden: an ancestor's picks leave a column out or its omits
// drop the field, or a path node's own-layer defaults do. Picks never govern a relation.
const hiddenBy = (
  field: string,
  isRelation: boolean,
  ancestors: readonly ModelNarrowing[],
  defaults: ModelDefaultNarrowing | undefined,
): string | null => {
  for (const anc of ancestors) {
    if (!isRelation && anc.picks && !anc.picks.includes(field)) return "not in ancestor's picks";
    if (anc.omits?.includes(field)) return 'was omitted by ancestor';
  }
  if (!isRelation && defaults?.picks && !defaults.picks.includes(field))
    return 'not visible from defaults.picks';
  if (defaults?.omits?.includes(field)) return 'already excluded by defaults';
  return null;
};

// A relation's row order, checked at every visit the node applies to on the parent's surface (a
// `where`'s rule: never this layer's own picks / omits).
const validateOrderBy = (
  orderBy: unknown,
  above: Policy,
  visits: readonly MapVisit[],
  position: string,
  errors: ValidationIssue[],
): void => {
  if (orderBy === undefined) return;
  const seen = new Set<string>();
  for (const visit of visits)
    for (const issue of orderByIssues(orderBy, above, visit, `${position}.orderBy`)) {
      const key = `${issue.path}|${issue.code}`;
      if (seen.has(key)) continue;
      seen.add(key);
      errors.push(issue);
    }
};

const validateModelNode = (
  narrowing: ModelNarrowing | ModelDefaultNarrowing,
  ancestorChain: ModelNarrowing[],
  sameLayerDefaults: ModelDefaultNarrowing | undefined,
  maps: Record<string, LensFieldMap>,
  mapName: string,
  modelFields: Record<string, FieldMapEntry>,
  modelName: string,
  enumRegistry: Record<string, readonly string[]> | undefined,
  position: string,
  errors: ValidationIssue[],
  above: Policy,
  whereVisits: readonly MapVisit[],
  isDefault = false,
): void => {
  // Picks name columns and omits may always name relations: only omitting a column beside picks
  // conflicts.
  const omitsColumn = narrowing.omits?.some((f) => {
    const entry = own(modelFields, f);
    return entry === undefined || !isRelationEntry(entry);
  });
  if (narrowing.picks && omitsColumn) {
    errors.push({
      path: `${position}`,
      code: 'conflicting_selection',
      message: `cannot specify both picks and omits of a column`,
    });
  }

  for (const kind of ['picks', 'omits'] as const)
    for (const f of narrowing[kind] ?? []) {
      const named = own(modelFields, f);
      if (!named) {
        errors.push({
          path: `${position}.${kind}`,
          code: 'not_in_lens',
          message: `field '${f}' not on model`,
        });
        continue;
      }
      const isRelation = isRelationEntry(named);
      if (isRelation && kind === 'picks') {
        errors.push({
          path: `${position}.picks`,
          code: 'wrong_kind',
          message: `'${f}' is a relation: picks names columns; turn a relation on with \`relations\``,
        });
        continue;
      }
      const hidden = hiddenBy(f, isRelation, ancestorChain, sameLayerDefaults);
      if (hidden)
        errors.push({
          path: `${position}.${kind}`,
          code: 'not_visible',
          message: `'${f}' ${hidden}`,
        });
    }

  const validateEnumOp = (
    op: 'enumPicks' | 'enumOmits',
    fieldName: string,
    values: readonly string[],
  ): void => {
    const fieldEntry = own(modelFields, fieldName);
    if (!fieldEntry) {
      errors.push({
        path: `${position}.${op}`,
        code: 'not_in_lens',
        message: `field '${fieldName}' not on model`,
      });
      return;
    }
    if (fieldEntry.kind !== 'enum') {
      errors.push({
        path: `${position}.${op}`,
        code: 'wrong_kind',
        message: `field '${fieldName}' is not an enum field`,
      });
      return;
    }
    const registry = declaredEnumValues(fieldEntry, enumRegistry);
    for (const v of values) {
      if (registry && !registry.includes(v)) {
        errors.push({
          path: `${position}.${op}.${fieldName}`,
          code: 'value_not_allowed',
          message: `'${v}' is not a known value of enum '${fieldEntry.type}'`,
        });
      }
    }
  };
  for (const [field, vals] of Object.entries(narrowing.enumPicks ?? {})) {
    validateEnumOp('enumPicks', field, vals);
  }
  for (const [field, vals] of Object.entries(narrowing.enumOmits ?? {})) {
    validateEnumOp('enumOmits', field, vals);
  }

  validateWhere(narrowing.where, above, whereVisits, `${position}.where`, errors);
  validateOrderBy(narrowing.orderBy, above, whereVisits, position, errors);

  for (const [field, entry] of Object.entries(narrowing.sources ?? {})) {
    const sourced = own(modelFields, field);
    if (!sourced) {
      errors.push({
        path: `${position}.sources`,
        code: 'not_in_lens',
        message: `field '${field}' not on model`,
      });
      continue;
    }
    if (isRelationEntry(sourced)) {
      errors.push({
        path: `${position}.sources.${field}`,
        code: 'wrong_kind',
        message: `'${field}' is a relation: a source offers a column's values`,
      });
      continue;
    }
    let spec: SourceSpec;
    try {
      spec = normalizeSource(entry);
    } catch (error) {
      if (!(error instanceof LensRefusal)) throw error;
      errors.push({
        path: `${position}.sources.${field}`,
        code: error.code,
        message: error.message,
      });
      continue;
    }
    // Read as stored data: `from` may hold anything.
    const from = (spec as { from?: unknown }).from;
    if (from !== undefined) {
      // A pointer offers the model's own source: it lives on a path, names mapDefaults, and
      // takes that source's label and axes.
      const problem =
        from !== 'mapDefaults'
          ? `from takes 'mapDefaults', not '${String(from)}'`
          : isDefault
            ? `a mapDefaults source is what a path source's from: 'mapDefaults' points at; it can't point itself`
            : (spec as { label?: unknown }).label !== undefined ||
                (spec as { groupBy?: unknown }).groupBy !== undefined
              ? `a from: 'mapDefaults' source takes the model source's label and groupBy`
              : null;
      if (problem)
        errors.push({
          path: `${position}.sources.${field}`,
          code: 'invalid_source',
          message: problem,
        });
    }
    const dottedLabel = spec.label?.includes('.') ? spec.label : undefined;
    if (spec.label !== undefined) {
      if (dottedLabel) {
        const err = toOnePathError(dottedLabel, maps, { mapName, modelName }, 'label');
        if (err)
          errors.push({
            path: `${position}.sources.${field}`,
            code: 'invalid_source',
            message: `${err}`,
          });
      } else {
        const labelEntry = own(modelFields, spec.label);
        if (!labelEntry)
          errors.push({
            path: `${position}.sources.${field}`,
            code: 'not_in_lens',
            message: `label column '${spec.label}' not on model`,
          });
        else if (isRelationEntry(labelEntry))
          errors.push({
            path: `${position}.sources.${field}`,
            code: 'wrong_kind',
            message: `label '${spec.label}' is a relation, not a column`,
          });
      }
    }
    const axes = normalizeGroupBy(spec.groupBy);
    // The sql compile aliases each axis column '__group_i' and a dotted label '__label' —
    // a source selecting a real column of that shape would clobber it in flat rows.
    if (axes !== undefined || dottedLabel !== undefined) {
      const reserved = /^__(group(_\d+)?|label)$/;
      if (reserved.test(field) || (spec.label !== undefined && reserved.test(spec.label))) {
        errors.push({
          path: `${position}.sources.${field}`,
          code: 'invalid_source',
          message: `'__group*' / '__label' names are reserved on grouped or path-labeled sources (sql column aliases)`,
        });
      }
    }
    if (axes !== undefined) {
      for (const axis of axes) {
        const err = toOnePathError(axis, maps, { mapName, modelName }, 'groupBy');
        if (err)
          errors.push({
            path: `${position}.sources.${field}`,
            code: 'invalid_source',
            message: `${err}`,
          });
      }
      // where/sources compose AND-only across layers; divergent axes would
      // silently re-partition an ancestor's option namespace — fail loud instead.
      const axesKey = JSON.stringify(axes);
      for (const anc of ancestorChain) {
        const ancEntry = own(anc.sources, field);
        if (ancEntry === undefined) continue;
        const ancAxes = normalizeGroupBy(normalizeSource(ancEntry).groupBy);
        if (ancAxes !== undefined && JSON.stringify(ancAxes) !== axesKey) {
          errors.push({
            path: `${position}.sources.${field}`,
            code: 'not_visible',
            message: `groupBy [${axes}] conflicts with an ancestor layer's groupBy [${ancAxes}]`,
          });
        }
      }
    }
    validateWhere(spec.where, above, whereVisits, `${position}.sources.${field}`, errors);
  }
};

const validateDefaultsEnums = (
  mapName: string,
  defaultsEnums: Record<string, EnumNarrowing>,
  enumRegistry: Record<string, readonly string[]> | undefined,
  ancestorEnumNarrowings: Array<Record<string, EnumNarrowing>>,
  errors: ValidationIssue[],
): void => {
  for (const [enumName, enumN] of Object.entries(defaultsEnums)) {
    const registryVals = own(enumRegistry, enumName);
    if (!registryVals) {
      errors.push({
        path: `mapDefaults.${mapName}.enums.${enumName}`,
        code: 'not_in_lens',
        message: `enum not in registry`,
      });
      continue;
    }
    const isInheritedVisible = (v: string): boolean =>
      ancestorEnumNarrowings.every((ancestor) => {
        const { picks, omits } = ancestor[enumName] ?? {};
        return (!picks || picks.includes(v)) && !omits?.includes(v);
      });
    for (const v of enumN.picks ?? []) {
      if (!registryVals.includes(v)) {
        errors.push({
          path: `mapDefaults.${mapName}.enums.${enumName}.picks`,
          code: 'value_not_allowed',
          message: `'${v}' not a known value`,
        });
      } else if (!isInheritedVisible(v)) {
        errors.push({
          path: `mapDefaults.${mapName}.enums.${enumName}.picks`,
          code: 'not_visible',
          message: `'${v}' not visible from ancestors`,
        });
      }
    }
    for (const v of enumN.omits ?? []) {
      if (!registryVals.includes(v)) {
        errors.push({
          path: `mapDefaults.${mapName}.enums.${enumName}.omits`,
          code: 'value_not_allowed',
          message: `'${v}' not a known value`,
        });
      } else if (!isInheritedVisible(v)) {
        errors.push({
          path: `mapDefaults.${mapName}.enums.${enumName}.omits`,
          code: 'not_visible',
          message: `'${v}' already excluded by ancestors`,
        });
      }
    }
  }
};

// A layer's enumPicks / enumOmits name only values its inheritance still shows — the allowed
// set resolveVisit folds at the visit from `inherited` (the layers above, and for a path node this
// layer's own defaults). A value the enum doesn't declare is validateEnumOp's to report.
const validateEnumInheritance = (
  narrowing: ModelDefaultNarrowing | ModelNarrowing,
  inherited: Policy,
  at: MapVisit,
  modelFields: Record<string, FieldMapEntry>,
  enumRegistry: Record<string, readonly string[]> | undefined,
  position: string,
  errors: ValidationIssue[],
): void => {
  const { values } = resolveVisit(inherited, at);
  for (const op of ['enumPicks', 'enumOmits'] as const)
    for (const [field, named] of Object.entries(narrowing[op] ?? {})) {
      const entry = own(modelFields, field);
      if (entry?.kind !== 'enum') continue;
      const declared = declaredEnumValues(entry, enumRegistry) ?? [];
      const allowed = values.get(field) ?? declared;
      for (const v of named)
        if (declared.includes(v) && !allowed.includes(v))
          errors.push({
            path: `${position}.${op}.${field}`,
            code: 'not_visible',
            message: `'${v}' is not visible (not allowed by the inherited enum narrowing)`,
          });
    }
};

// Where a node applies: the parent's visits it narrows (its `where` resolves there, and a relation it
// names must be shown there), the composed lens's visits (where its labels and axes are shown), and
// whether it is a model default (its `where` resolves at the model-intrinsic visit too).
type NodeVisits = { parent: MapVisit[]; composed: MapVisit[]; isDefault: boolean };

const across = (visits: readonly MapVisit[], relation: string, target: string, map: string) =>
  visits.map((v) => ({ mapName: map, modelName: target, relPath: [...v.relPath, relation] }));

const validateNode = (
  narrowing: ModelNarrowing,
  ancestorChain: ModelNarrowing[],
  check: LayerCheck,
  chain: LensNarrowing[],
  maps: Record<string, LensFieldMap>,
  mapName: string,
  modelName: string,
  position: string,
  errors: ValidationIssue[],
  visits: NodeVisits,
): void => {
  const { current, above, composed, aboveShape, composedShape } = check;
  const fieldMap = own(maps, mapName);
  const model = modelOf(fieldMap, modelName);
  if (!model) return;
  const isFirst = chain.length === 0;

  const sameLayerDefaultsForModel = visits.isDefault
    ? undefined
    : modelDefault(current, { mapName, modelName });
  const ancestorDefaultsForModel = chain
    .map((a) => modelDefault(a, { mapName, modelName }))
    .filter((x): x is ModelDefaultNarrowing => x !== undefined);
  const synthAncestors = [...ancestorDefaultsForModel, ...ancestorChain];
  const intrinsic = { mapName, modelName, relPath: OFF_PATH };

  validateModelNode(
    narrowing,
    synthAncestors,
    sameLayerDefaultsForModel,
    maps,
    mapName,
    model.fields,
    modelName,
    fieldMap?.enums,
    position,
    errors,
    above,
    // The first narrowing's clamps read the menu, which shows a model alike at every visit; a later
    // layer's are checked where they apply: the visits the lens it composes shows.
    isFirst ? [intrinsic] : visits.composed,
    visits.isDefault,
  );

  validateEnumInheritance(
    narrowing,
    visits.isDefault
      ? aboveShape
      : layerOver(aboveShape, { parent: current.parent, mapDefaults: current.mapDefaults }),
    visits.isDefault ? intrinsic : (visits.parent[0] ?? intrinsic),
    model.fields,
    fieldMap?.enums,
    position,
    errors,
  );

  validateSourceTargetVisibility(narrowing, composed, visits.composed, position, errors);

  // A path source that offers its model's own source needs one declared in some layer.
  if (!visits.isDefault)
    for (const [field, entry] of Object.entries(narrowing.sources ?? {})) {
      if (!isSourceSpec(entry) || entry.from !== 'mapDefaults') continue;
      if (!declaresModelSource(composed, { mapName, modelName }, field))
        errors.push({
          path: `${position}.sources.${field}`,
          code: 'invalid_source',
          message: undeclaredModelSource(
            [above.lens.model, ...(visits.parent[0]?.relPath ?? [])].join('.'),
            { mapName, modelName },
            field,
          ).message,
        });
    }

  for (const [relField, sub] of Object.entries(narrowing.relations ?? {})) {
    const entry = own(model.fields, relField);
    if (!entry) {
      errors.push({
        path: `${position}.relations`,
        code: 'not_in_lens',
        message: `'${relField}' not on model`,
      });
      continue;
    }
    if (!isRelationEntry(entry)) {
      errors.push({
        path: `${position}.relations`,
        code: 'wrong_kind',
        message: `'${relField}' is not a relation (kind=${entry.kind})`,
      });
      continue;
    }
    // The base lens is the menu: the first narrowing may turn any relation on. A later layer
    // narrows only what its parent shows — on a model default, wherever the parent visits it.
    // A path node's relation must be shown at its visit; a model default's at one or more of the
    // model's visits (where the tree doesn't cross it, restating it narrows nothing).
    const shown = (at: MapVisit) => resolveVisit(above, at).relations.has(relField);
    const shownComposed = (at: MapVisit) => resolveVisit(composedShape, at).relations.has(relField);
    if (!isFirst && !(visits.isDefault ? visits.parent.some(shown) : visits.parent.every(shown))) {
      errors.push({
        path: `${position}.relations`,
        code: 'not_visible',
        message: `'${relField}' is not shown by the parent${visits.isDefault ? ` wherever ${modelName} is visited` : ''}: only the first narrowing over the base lens turns a relation on`,
      });
      continue;
    }
    if (sub.orderBy !== undefined && !entry.isList)
      errors.push({
        path: `${position}.relations.${relField}.orderBy`,
        code: 'wrong_kind',
        message: `'${relField}' is a to-one relation: it has no rows to order`,
      });
    const target = relationTargetOf(entry, mapName);
    if (!target) continue;
    if (!modelOf(own(maps, target.mapName), target.modelName)) {
      errors.push({
        path: `${position}.relations.${relField}`,
        code: 'not_in_lens',
        message: `target model not found in lens`,
      });
      continue;
    }
    const childAncestorChain = ancestorChain
      .map((anc) => own(anc.relations, relField))
      .filter((x): x is ModelNarrowing => x !== undefined);
    validateNode(
      sub,
      childAncestorChain,
      check,
      chain,
      maps,
      target.mapName,
      target.modelName,
      `${position}.relations.${relField}`,
      errors,
      {
        parent: across(
          visits.isDefault ? visits.parent.filter(shown) : visits.parent,
          relField,
          target.modelName,
          target.mapName,
        ),
        composed: across(
          visits.composed.filter(shownComposed),
          relField,
          target.modelName,
          target.mapName,
        ),
        isDefault: visits.isDefault,
      },
    );
  }
};

/** A narrowing layer checked against the layers above it: it names only what they still show —
 *  a relation it turns on or narrows included, unless it is the first narrowing over the base
 *  lens — and only narrows. `picks` names columns only. Each problem is an issue with a code
 *  (`not_in_lens`, `not_visible`, `conflicting_selection`, `wrong_kind`, `value_not_allowed`,
 *  `invalid_source`, `invalid_binding`, or the lens gate's for a `where`). */
export const validateNarrowing = (narrowing: LensNarrowing): ValidationResult => {
  const errors: ValidationIssue[] = [];
  try {
    collectNarrowingIssues(narrowing, errors);
  } catch (error) {
    // A clamp the runtime refuses (reported above, or by an ancestor's layer) ends the check.
    if (!(error instanceof LensRefusal)) throw error;
    if (!errors.some((issue) => issue.code === error.code))
      errors.push({ path: '', code: error.code, message: error.message });
  }
  return validationResult(errors);
};

const collectNarrowingIssues = (narrowing: LensNarrowing, errors: ValidationIssue[]): void => {
  const set = getLensRoot(narrowing);
  const ancestors = collectChain(narrowing.parent);
  const above = policyAbove(narrowing);
  const composed = layerOver(above, narrowing);
  const aboveShape = policyAbove(narrowing, { shapeOnly: true });
  const composedShape = layerOver(aboveShape, narrowing);
  const check: LayerCheck = { current: narrowing, above, composed, aboveShape, composedShape };
  // The menu has no visits of its own: it shows a model alike everywhere.
  const parentVisits = above.layer ? shownVisits(above) : [];
  // A clamp the runtime refuses stops only the part of the check that applies it; the rest runs.
  const refusals: LensRefusal[] = [];
  const guarded = (check: () => void): void => {
    try {
      check();
    } catch (error) {
      if (!(error instanceof LensRefusal)) throw error;
      refusals.push(error);
    }
  };
  // The visits this layer's model defaults apply at on the lens it composes.
  const composedVisits = shownVisits(composedShape);

  for (const [mapName, defaults] of Object.entries(narrowing.mapDefaults ?? {})) {
    const fieldMap = own(set.maps, mapName);
    if (!fieldMap) {
      errors.push({ path: `mapDefaults.${mapName}`, code: 'not_in_lens', message: `not in lens` });
      continue;
    }

    const ancestorDefaultsEnums = ancestors
      .map((anc) => own(anc.mapDefaults, mapName)?.enums)
      .filter((x): x is NonNullable<typeof x> => x !== undefined);

    for (const [modelName, dflt] of Object.entries(defaults.models ?? {})) {
      const model = modelOf(fieldMap, modelName);
      if (!model) {
        errors.push({
          path: `mapDefaults.${mapName}.models.${modelName}`,
          code: 'not_in_lens',
          message: `not in fieldMap`,
        });
        continue;
      }
      const ancestorDefaultsForModel = ancestors
        .map((anc) => modelDefault(anc, { mapName, modelName }))
        .filter((x): x is ModelDefaultNarrowing => x !== undefined);
      // A model default applies at EVERY visit of the model: the model-intrinsic (off-path)
      // visit plus each visit of it the parent shows; its labels show at the composed lens's.
      const of = (visits: readonly ShownVisit[]) =>
        visits
          .map(({ at }) => at)
          .filter((at) => at.mapName === mapName && at.modelName === modelName);
      guarded(() =>
        validateNode(
          dflt,
          ancestorDefaultsForModel,
          check,
          ancestors,
          set.maps,
          mapName,
          modelName,
          `mapDefaults.${mapName}.models.${modelName}`,
          errors,
          { parent: of(parentVisits), composed: of(composedVisits), isDefault: true },
        ),
      );
    }

    if (defaults.enums) {
      validateDefaultsEnums(mapName, defaults.enums, fieldMap.enums, ancestorDefaultsEnums, errors);
    }
  }

  if (narrowing.root) {
    const lensMapName = set.mapName;
    const lensModel = set.model;
    const fieldMap = own(set.maps, lensMapName);
    if (!fieldMap) {
      errors.push({
        path: `root`,
        code: 'not_in_lens',
        message: `lens map '${lensMapName}' not in lens`,
      });
    } else if (!modelOf(fieldMap, lensModel)) {
      errors.push({
        path: `root`,
        code: 'not_in_lens',
        message: `lens model '${lensModel}' not in fieldMap`,
      });
    } else {
      const ancestorChainForRoot = ancestors
        .map((anc) => anc.root)
        .filter((x): x is ModelNarrowing => x !== undefined);
      const anchor = anchorVisit(set);
      guarded(() =>
        validateNode(
          narrowing.root as ModelNarrowing,
          ancestorChainForRoot,
          check,
          ancestors,
          set.maps,
          lensMapName,
          lensModel,
          'root',
          errors,
          { parent: [anchor], composed: [anchor], isDefault: false },
        ),
      );
    }
  }

  for (const message of validateBindNames(narrowing))
    errors.push({ path: 'bindings', code: 'invalid_binding', message });
  // The postures, run as the runtime runs them, their refusals collected: the projection by path
  // and by model, a visit at each shown path, the source plans, the fetch select, and a rule
  // reaching each shown visit narrowed. Nothing compiles, so no binding, clock or literal is read.
  let plans: SourcePlan[] = [];
  guarded(() => {
    plans = sourcePlansWith(composed);
  });
  guarded(() => projectModelsWith(composed));
  // Planned once: the fetch select reads what the plans read.
  guarded(() => toLensSelectWith(composed, null, plans));
  guarded(() => {
    const shown = new Map<string, MapVisit>();
    for (const { at } of composedVisits) {
      shown.set(at.relPath.join('.'), at);
      guarded(() => lensVisitWith(composed, formatPathSegments(at.relPath)));
      // A rule reaching the visit from the one above: its clamps injected as a rule's are — re-rooted
      // across a to-one relation, into the array condition across a to-many one.
      const relation = at.relPath.at(-1);
      const from = shown.get(at.relPath.slice(0, -1).join('.'));
      if (relation === undefined || !from) continue;
      const entry = fieldOf(own(set.maps, from.mapName), from.modelName, relation);
      const field = formatPathSegments([relation]);
      const reach: Condition = entry?.isList
        ? ({ field, arrayOperator: 'any', condition: true } as Condition)
        : { field, operator: 'exists' };
      guarded(() => narrowAt(reach, composed, from));
    }
  });
  for (const refusal of refusals)
    if (!errors.some((issue) => refusal.message.includes(issue.message)))
      errors.push({ path: '', code: refusal.code, message: refusal.message });
};

/** `validateNarrowing`, throwing its issues. */
export const assertValidNarrowing = (narrowing: LensNarrowing): void =>
  throwIfInvalid(validateNarrowing(narrowing), 'validateNarrowing');
