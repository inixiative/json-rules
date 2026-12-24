import { isJsonTypeName, own } from '@inixiative/field-map';
import { isJsonListKind } from '../operatorCatalog';
import { throwIfInvalid, type ValidationResult, validationResult } from '../validation';
import { endpointKey } from './endpointKey.ts';
import { jsonTagOfEntry } from './entry.ts';
import type { FieldMapSet } from './types.ts';

const FORBIDDEN_FIELD_CHARS = /[.:]/;

/** Field names are plain identifiers: `.` walks a path and `:` names a bridge target. */
export const validateFieldMaps = (set: FieldMapSet): ValidationResult => {
  const errors = [];
  for (const [mapName, fieldMap] of Object.entries(set.maps))
    for (const [modelName, model] of Object.entries(fieldMap.models))
      for (const [fieldName, entry] of Object.entries(model.fields))
        if (entry.kind !== 'bridge' && FORBIDDEN_FIELD_CHARS.test(fieldName))
          errors.push({
            path: `${endpointKey({ fieldMap: mapName, model: modelName })}.${fieldName}`,
            message: 'contains forbidden character . or :',
            code: 'invalid_field_name',
          });
  for (const [mapName, { models, jsonTypes = {} }] of Object.entries(set.maps))
    for (const [modelName, columns] of Object.entries(jsonTypes))
      for (const [fieldName, types] of Object.entries(columns)) {
        const path = `${endpointKey({ fieldMap: mapName, model: modelName })}.${fieldName}`;
        const tag = jsonTagOfEntry(own(own(models, modelName)?.fields, fieldName));
        if (!tag || !('typeBy' in tag)) {
          errors.push({
            path,
            message: 'jsonTypes names no column tagged @json(typeBy) or @jsonArray(typeBy)',
            code: 'invalid_json_types',
          });
          continue;
        }
        for (const [value, name] of Object.entries(types))
          if (!isJsonTypeName(name) || (tag.isList && isJsonListKind(name)))
            errors.push({
              path: `${path}.${value}`,
              message: `'${name}' is not a type ${tag.isList ? 'a list in ' : ''}JSON holds`,
              code: 'invalid_json_types',
            });
      }
  return validationResult(errors);
};

/** `validateFieldMaps`, throwing its issues. */
export const assertValidFieldMaps = (set: FieldMapSet): void =>
  throwIfInvalid(validateFieldMaps(set), 'validateFieldMaps');
