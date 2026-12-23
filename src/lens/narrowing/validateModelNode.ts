import { own } from '@inixiative/field-map';
import { declaredEnumValues, isRelationEntry } from '../../fieldMap/entry';
import type { FieldMapEntry, LensFieldMap } from '../../fieldMap/types';
import type { MapVisit } from '../../fieldMap/walk.ts';
import type { ValidationIssue } from '../../validation';
import {
  LensRefusal,
  labelColumn,
  normalizeGroupBy,
  normalizeSource,
  type Policy,
} from '../policy';
import { toOnePathError } from '../sourceOptions.ts';
import type { ModelDefaultNarrowing, ModelNarrowing, SourceSpec } from '../types.ts';
import { hiddenBy } from './hiddenBy.ts';
import { validateOrderBy } from './validateOrderBy.ts';
import { validateWhere } from './validateWhere.ts';

export const validateModelNode = (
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
    const siblingLabel = spec.label === undefined ? null : labelColumn(spec.label);
    const labelPath = siblingLabel === null ? spec.label : undefined;
    if (spec.label !== undefined) {
      if (siblingLabel === null) {
        const err = toOnePathError(spec.label, maps, { mapName, modelName }, 'label');
        if (err)
          errors.push({
            path: `${position}.sources.${field}`,
            code: 'invalid_source',
            message: `${err}`,
          });
      } else {
        const labelEntry = own(modelFields, siblingLabel);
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
    if (axes !== undefined || labelPath !== undefined) {
      const reserved = /^__(group(_\d+)?|label)$/;
      if (reserved.test(field) || (siblingLabel !== null && reserved.test(siblingLabel))) {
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
