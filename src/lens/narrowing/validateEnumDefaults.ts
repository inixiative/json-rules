import { own } from '@inixiative/field-map';
import { compact } from 'es-toolkit';
import { keysOf } from '../../unknownKeys';
import { refuseUnknownKeys } from '../../validation';
import { keeps } from '../policy';
import type { EnumNarrowing } from '../types.ts';
import { reportIssue } from './reportIssue.ts';
import type { CheckedLayer } from './types.ts';
import { validateEnumValues } from './validateEnumValues.ts';

const ENUM_KEYS = keysOf<EnumNarrowing>({ picks: true, omits: true });

/** A map's `enums`: the values the layer leaves an enum, wherever it is read. */
export const validateEnumDefaults = (
  layer: CheckedLayer,
  mapName: string,
  enums: Readonly<Record<string, EnumNarrowing>>,
  registry: Readonly<Record<string, readonly string[]>> | undefined,
): void => {
  for (const [enumName, narrowing] of Object.entries(enums)) {
    const path = `mapDefaults.${mapName}.enums.${enumName}`;
    refuseUnknownKeys(narrowing, ENUM_KEYS, "an enum's narrowing", path, layer);
    const declared = own(registry, enumName);
    if (!declared) {
      reportIssue(layer, path, { code: 'not_in_lens', message: 'enum not in registry' });
      continue;
    }
    const above = compact(
      layer.ancestors.map(({ mapDefaults }) => own(own(mapDefaults, mapName)?.enums, enumName)),
    );
    const allowed = declared.filter((value) => above.every((narrowed) => keeps(narrowed, value)));
    for (const kind of ['picks', 'omits'] as const)
      validateEnumValues(layer, `${path}.${kind}`, narrowing[kind] ?? [], declared, allowed);
  }
};
