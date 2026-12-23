import { own } from '@inixiative/field-map';
import { declaredEnumValues } from '../../fieldMap/entry';
import type { FieldMapEntry } from '../../fieldMap/types';
import type { MapVisit } from '../../fieldMap/walk.ts';
import type { ValidationIssue } from '../../validation';
import { columnNarrowing, keeps, type Policy, visitSurface } from '../policy';
import type { ModelDefaultNarrowing, ModelNarrowing } from '../types.ts';

// A layer's enumPicks / enumOmits name only values its inheritance still shows — the allowed
// set visitSurface folds at the visit from `inherited` (the layers above, and for a path node this
// layer's own defaults). A value the enum doesn't declare is validateEnumOp's to report.
export const validateEnumInheritance = (
  narrowing: ModelDefaultNarrowing | ModelNarrowing,
  inherited: Policy,
  at: MapVisit,
  ancestors: readonly ModelNarrowing[],
  modelFields: Record<string, FieldMapEntry>,
  enumRegistry: Record<string, readonly string[]> | undefined,
  position: string,
  errors: ValidationIssue[],
): void => {
  const { allowedValues } = visitSurface(inherited, at);
  for (const op of ['enumPicks', 'enumOmits'] as const)
    for (const [field, named] of Object.entries(narrowing[op] ?? {})) {
      const entry = own(modelFields, field);
      if (entry?.kind !== 'enum') continue;
      const declared = declaredEnumValues(entry, enumRegistry) ?? [];
      const allowed = (allowedValues.get(field) ?? declared).filter((v) =>
        ancestors.every((ancestor) => keeps(columnNarrowing(ancestor, field), v)),
      );
      for (const v of named)
        if (declared.includes(v) && !allowed.includes(v))
          errors.push({
            path: `${position}.${op}.${field}`,
            code: 'not_visible',
            message: `'${v}' is not visible (not allowed by the inherited enum narrowing)`,
          });
    }
};
