import { modelOf, own } from '@inixiative/field-map';
import type { FieldMapEntry, LensModelEntry, SourceOption } from '../fieldMap/types';
import type { MapVisit } from '../fieldMap/walk.ts';
import { formatPathSegments } from '../scope';
import type { Condition } from '../types.ts';
import { offeredOptions } from './offeredOptions.ts';
import {
  clampConditions,
  hiddenRelationPrefix,
  isFieldShown,
  isSubLens,
  LensRefusal,
  modelSourceIssue,
  offeredSource,
  type Policy,
  relationHops,
  resolvedVisits,
  resolvePolicy,
  resolveVisit,
  shownLabelOrGroupBy,
  type VisitEffect,
  visitPath,
} from './policy';
import type { Lens, LensNarrowing } from './types.ts';

export type ProjectedVisit = {
  mapName: string;
  model: string;
  fields: Record<string, FieldMapEntry>;
  whereClauses: Condition[];
  /** Per-field source eligibility wheres, composed across layers (general + path). `false` is among
   *  them where the source is shut: by a layer, or because one hides its label. */
  sources: Record<string, Condition[]>;
  /** Per-field display label for a sourced field (from a SourceSpec's `label`): a sibling
   * column or a dotted to-one path. */
  sourceLabels: Record<string, string>;
  /** Per-field option-partition axes for a sourced field (from a SourceSpec's `groupBy`). */
  sourceGroupBys: Record<string, string[]>;
  /** Sourced fields that offer their model's own source (`from: 'mapDefaults'`) rather than
   *  the rows reachable down this path. */
  sourceFrom: Record<string, 'mapDefaults'>;
};

/** Each declared path's projected visit, keyed by dotted path from the lens model. */
export type PathProjection = Record<string, ProjectedVisit>;

/**
 * The materialized option set for one sourced field — the fetched companion to a
 * serializable lens. Its `options` are `{ value, label? }` pairs (the standard
 * `<select>` shape); it feeds both projections by `path`+`field`: `projectPaths` keeps each
 * path's, `projectModels` gives a model's field the union of what its paths offer.
 */
export type SourceValues = {
  path: string;
  mapName: string;
  model: string;
  field: string;
  /** What `options` were labelled by, as the query says. Options fetched under a label the lens
   *  hides are dropped at projection. Left out on static caller-supplied options. */
  label?: string;
  /** The `groupBy` axes `options` were partitioned by, as the query says. Groups are dropped when
   *  the lens hides any of them. */
  groupBy?: readonly string[];
  options: readonly SourceOption[];
};

export type ProjectLensOptions = { sourceValues?: readonly SourceValues[] };

/**
 * One visit's fields as the lens exposes them: the visible columns and the relations turned on, a value-gated field carrying
 * its allowed `values`, fetched source `options` attached, and a grouped source's `groupBy` axes.
 * Both projections build their fields through it.
 */
export const projectFields = (
  policy: Policy,
  effect: VisitEffect,
  at: MapVisit,
  model: LensModelEntry,
  fetched: (field: string) => readonly SourceOption[] | undefined,
): Record<string, FieldMapEntry> => {
  const fields: Record<string, FieldMapEntry> = {};
  for (const [fieldName, entry] of Object.entries(model.fields)) {
    if (!isFieldShown(effect, fieldName)) continue;
    const values = effect.allowedValues.get(fieldName);
    // Options never offer a value the lens disallows, whatever was fetched.
    const options = fetched(fieldName)?.filter(
      (o) => values === undefined || values.includes(o.value),
    );
    // Axes a layer hides drop, as they do from the visit's sourceGroupBys.
    const groupBy = shownLabelOrGroupBy(policy, at, effect.sources.get(fieldName)?.groupBy);
    fields[fieldName] = {
      ...entry,
      ...(values !== undefined && { values }),
      ...(options !== undefined && { options }),
      ...(groupBy !== undefined && { groupBy }),
    };
  }
  return fields;
};

/** Look up fetched options for a visit/field, falling back to the base-lens absolute path when
 *  projecting a sub-lens (since `toSourceQueries` and `materializeSources` run on the parent). */
export const fetchedSourceValuesAt = (
  policy: Policy,
  at: MapVisit,
  field: string,
  fetchedByPathField: ReadonlyMap<string, SourceValues>,
): SourceValues | undefined => {
  const local = fetchedByPathField.get(`${visitPath(policy, at.relPath)}|${field}`);
  if (local || !isSubLens(policy)) return local;
  const fullPath = at.relPath.length
    ? `${policy.lens.model}.${formatPathSegments(at.relPath)}`
    : policy.lens.model;
  return fetchedByPathField.get(`${fullPath}|${field}`);
};

// One shown visit as the projection gives it.
const projectVisit = (
  policy: Policy,
  at: MapVisit,
  effect: VisitEffect,
  fetchedByPathField: ReadonlyMap<string, SourceValues>,
): ProjectedVisit => {
  const { mapName, modelName } = at;
  const model = modelOf(own(policy.lens.maps, mapName), modelName) as LensModelEntry;

  // A sourced field's fetched pairs win; then the options the map declares (labels and groups
  // kept); otherwise a value-gated field surfaces its resolved allowed-set as options, so every
  // selectable field exposes `options`.
  const fields = projectFields(policy, effect, at, model, (field) => {
    const fetched = fetchedSourceValuesAt(policy, at, field, fetchedByPathField);
    const values = effect.allowedValues.get(field);
    return (
      (fetched && offeredOptions(policy, at, effect.sources.get(field), fetched)) ??
      own(model.fields, field)?.options ??
      values?.map((value) => ({ value, label: value }))
    );
  });

  const sources: ProjectedVisit['sources'] = {};
  const sourceLabels: ProjectedVisit['sourceLabels'] = {};
  const sourceGroupBys: ProjectedVisit['sourceGroupBys'] = {};
  const sourceFrom: ProjectedVisit['sourceFrom'] = {};
  for (const [field, source] of effect.sources) {
    const isPointer = source.pointerLayerIndex !== undefined;
    const issue = isPointer ? modelSourceIssue(policy, at, field) : null;
    if (issue) throw new LensRefusal(issue.message, issue.code);
    if (!isFieldShown(effect, field)) continue;
    const { wheres, label, groupBy } = offeredSource(policy, at, source);
    sources[field] = wheres.map(({ narrowed }) => narrowed);
    if (label !== undefined) sourceLabels[field] = label;
    if (groupBy !== undefined) sourceGroupBys[field] = groupBy;
    if (isPointer) sourceFrom[field] = 'mapDefaults';
  }

  return {
    mapName,
    model: modelName,
    fields,
    whereClauses: clampConditions(effect),
    sources,
    sourceLabels,
    sourceGroupBys,
    sourceFrom,
  };
};

/** The options handed in, by the path and field they were fetched for. */
export const sourceValuesByPathField = (opts: ProjectLensOptions): Map<string, SourceValues> => {
  const out = new Map<string, SourceValues>();
  for (const sv of opts.sourceValues ?? []) out.set(`${sv.path}|${sv.field}`, sv);
  return out;
};

export const projectPaths = (
  lensOrNarrowing: Lens | LensNarrowing,
  opts: ProjectLensOptions = {},
): PathProjection => projectPathsWith(resolvePolicy(lensOrNarrowing), opts);

export const projectPathsWith = (policy: Policy, opts: ProjectLensOptions = {}): PathProjection => {
  const fetched = sourceValuesByPathField(opts);
  const out: PathProjection = {};
  for (const { path, at, effect } of resolvedVisits(policy))
    out[path] = projectVisit(policy, at, effect, fetched);
  return out;
};

/**
 * One visit as `projectLens` (by path) gives it, resolved on demand: `relationPath` is the dotted
 * relation path from the lens anchor (`''` for the anchor). Null when a relation on it isn't shown
 * there — off, omitted, or outside the model-default tree. Nothing is
 * enumerated, so it is cheap on any schema.
 */
export const lensVisit = (
  lensOrNarrowing: Lens | LensNarrowing,
  relationPath: string,
  opts: ProjectLensOptions = {},
): ProjectedVisit | null => lensVisitWith(resolvePolicy(lensOrNarrowing), relationPath, opts);

export const lensVisitWith = (
  policy: Policy,
  relationPath: string,
  opts: ProjectLensOptions = {},
): ProjectedVisit | null => {
  const { anchor } = policy;
  if (hiddenRelationPrefix(policy, anchor, relationPath) !== null) return null;
  const at =
    relationPath === '' ? anchor : relationHops(policy.lens.maps, anchor, relationPath).end;
  if (!at || !modelOf(own(policy.lens.maps, at.mapName), at.modelName)) return null;
  return projectVisit(policy, at, resolveVisit(policy, at), sourceValuesByPathField(opts));
};
