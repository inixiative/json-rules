import { own } from '@inixiative/field-map';
import { declaredEnumValues } from '../../fieldMap/entry';
import { visitSurface } from '../policy';
import { reportIssue } from './reportIssue.ts';
import type { CheckedLayer, CheckedNode } from './types.ts';
import { validateEnumValues } from './validateEnumValues.ts';

/** A node's `enumPicks` and `enumOmits`: values of an enum column its inheritance still shows. */
export const validateEnumSelection = (layer: CheckedLayer, checkedNode: CheckedNode): void => {
  const { node, fields, mapName } = checkedNode;
  const registry = own(layer.above.lens.maps, mapName)?.enums;
  const { allowedValues } = visitSurface(checkedNode.inherited, checkedNode);

  for (const kind of ['enumPicks', 'enumOmits'] as const)
    for (const [field, values] of Object.entries(node[kind] ?? {})) {
      const path = `${checkedNode.path}.${kind}`;
      const entry = own(fields, field);
      if (!entry) {
        reportIssue(layer, path, { code: 'not_in_lens', message: `field '${field}' not on model` });
        continue;
      }
      if (entry.kind !== 'enum') {
        const message = `field '${field}' is not an enum field`;
        reportIssue(layer, path, { code: 'wrong_kind', message });
        continue;
      }
      const declared =
        declaredEnumValues(entry, registry) ?? entry.options?.map(({ value }) => value);
      if (!declared) {
        const message = `the map lists no values for enum '${entry.type}'`;
        reportIssue(layer, `${path}.${field}`, { code: 'not_in_lens', message });
        continue;
      }
      const allowed = allowedValues.get(field) ?? [];
      validateEnumValues(layer, `${path}.${field}`, values, declared, allowed);
    }
};
