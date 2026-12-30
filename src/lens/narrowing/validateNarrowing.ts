import { separatedKey } from '@inixiative/field-map';
import { uniqBy } from 'es-toolkit';
import { keysOf } from '../../unknownKeys';
import {
  refuseUnknownKeys,
  type ValidationIssue,
  type ValidationResult,
  validationResult,
} from '../../validation';
import { validateBindNames } from '../bindings.ts';
import { policyAbove, resolveSubLensAnchor } from '../policy';
import type { LensNarrowing } from '../types.ts';
import { checkedLayer } from './checkedLayer.ts';
import { reportIssue } from './reportIssue.ts';
import { reportRefusals } from './reportRefusals.ts';
import { validateMapDefaults } from './validateMapDefaults.ts';
import { validatePostures } from './validatePostures.ts';
import { validateRoot } from './validateRoot.ts';

const LAYER_KEYS = keysOf<LensNarrowing>({ parent: true, at: true, root: true, mapDefaults: true });

const subLensIssues = (narrowing: LensNarrowing): ValidationIssue[] => {
  const errors: ValidationIssue[] = [];
  refuseUnknownKeys(narrowing, LAYER_KEYS, 'a layer', '$', { errors });
  if (narrowing.root !== undefined || narrowing.mapDefaults !== undefined)
    errors.push({
      path: 'at',
      code: 'invalid_sub_lens',
      message:
        "a sub-lens layer ('at') re-anchors only and may not carry 'root' or 'mapDefaults'; narrow it in a layer below",
    });
  if (typeof narrowing.at !== 'string') {
    errors.push({
      path: 'at',
      code: 'wrong_kind',
      message: `'at' must be a dotted relation path string`,
    });
    return errors;
  }
  const resolved = resolveSubLensAnchor(policyAbove(narrowing), narrowing.at);
  if ('issue' in resolved) errors.push({ path: 'at', ...resolved.issue });
  return errors;
};

/** A narrowing layer checked against the layers above it: it names only what they still show —
 *  a relation it turns on or narrows included, unless it is the first narrowing over the base
 *  lens — and only narrows. `picks` names columns only. Each problem is an issue with a code
 *  (`unknown_key`, `not_in_lens`, `not_visible`, `conflicting_selection`, `wrong_kind`, `value_not_allowed`,
 *  `invalid_source`, `invalid_order_by`, `invalid_binding`, `invalid_sub_lens`, or the lens gate's
 *  for a `where`), once however many visits it is found at. */
export const validateNarrowing = (narrowing: LensNarrowing): ValidationResult => {
  if (narrowing.at !== undefined) {
    const precheck = subLensIssues(narrowing);
    if (precheck.length > 0) return validationResult(precheck);
  }
  const layer = checkedLayer(narrowing);
  refuseUnknownKeys(narrowing, LAYER_KEYS, 'a layer', '$', layer);
  validateMapDefaults(layer);
  validateRoot(layer);
  for (const message of validateBindNames(narrowing))
    reportIssue(layer, 'bindings', { code: 'invalid_binding', message });
  validatePostures(layer);
  reportRefusals(layer);
  return validationResult(
    uniqBy(layer.errors, ({ path, code, message }) => separatedKey(path, code, message)),
  );
};
