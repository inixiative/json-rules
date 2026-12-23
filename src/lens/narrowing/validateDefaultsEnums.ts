import { own } from '@inixiative/field-map';
import type { ValidationIssue } from '../../validation';
import type { EnumNarrowing } from '../types.ts';

export const validateDefaultsEnums = (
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
