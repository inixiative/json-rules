import { ArrayOperator } from '../operator';
import { catalogEntry, holdsForEmpty } from '../operatorCatalog';
import { conditionShape } from '../traverse';
import type { ArrayRule, Condition, WindowFields } from '../types';
import { hasWindow } from '../window';
import {
  type ArmEdits,
  applyArmEdits,
  collapseGroup,
  newArmEdits,
  type SimplifyContext,
} from './edits';

type ArrayArmEntry = { index: number; condition: Condition };

const isPlainArrayRule = (arm: Condition): arm is ArrayRule & { field: string } => {
  if (typeof arm !== 'object' || arm === null) return false;
  if (conditionShape(arm) !== 'array') return false;
  const rule = arm as ArrayRule;
  return (
    typeof rule.field === 'string' && rule.error === undefined && !hasWindow(rule as WindowFields)
  );
};

const mergeArrayArms = (
  field: string,
  arrayOperator: ArrayOperator,
  entries: readonly ArrayArmEntry[],
  combine: (conditions: Condition[]) => Condition,
  edits: ArmEdits,
): void => {
  if (entries.length < 2) return;
  collapseGroup(
    entries.map((entry) => entry.index),
    {
      field,
      arrayOperator,
      condition: combine(entries.map((entry) => entry.condition)),
    } as Condition,
    edits,
  );
};

export const simplifyAllArrays = (arms: Condition[], ctx: SimplifyContext): Condition[] | false => {
  type FieldBucket = {
    hasEmpty: boolean;
    notEmptyIndices: number[];
    requiresRow: boolean;
    noneArms: ArrayArmEntry[];
    allArms: ArrayArmEntry[];
  };
  const byField = new Map<string, FieldBucket>();
  for (let i = 0; i < arms.length; i++) {
    const arm = arms[i];
    if (!isPlainArrayRule(arm)) continue;
    const bucket = byField.get(arm.field) ?? {
      hasEmpty: false,
      notEmptyIndices: [],
      requiresRow: false,
      noneArms: [],
      allArms: [],
    };
    byField.set(arm.field, bucket);
    if (arm.arrayOperator === ArrayOperator.empty) bucket.hasEmpty = true;
    else if (arm.arrayOperator === ArrayOperator.notEmpty) bucket.notEmptyIndices.push(i);
    else if (arm.arrayOperator === ArrayOperator.none && arm.condition !== undefined)
      bucket.noneArms.push({ index: i, condition: arm.condition });
    else if (arm.arrayOperator === ArrayOperator.all && arm.condition !== undefined)
      bucket.allArms.push({ index: i, condition: arm.condition });
    else if (
      catalogEntry(arm.arrayOperator, 'array') !== undefined &&
      !holdsForEmpty(arm) &&
      arm.condition !== undefined
    ) {
      bucket.requiresRow = true;
    }
  }

  const edits = newArmEdits();
  for (const [field, bucket] of byField) {
    if (bucket.hasEmpty && (bucket.notEmptyIndices.length > 0 || bucket.requiresRow)) return false;
    if (bucket.requiresRow) for (const index of bucket.notEmptyIndices) edits.drop.add(index);
    mergeArrayArms(field, ArrayOperator.none, bucket.noneArms, ctx.any, edits);
    mergeArrayArms(field, ArrayOperator.all, bucket.allArms, ctx.all, edits);
  }
  return applyArmEdits(arms, edits);
};

export const simplifyAnyArrays = (arms: Condition[], ctx: SimplifyContext): Condition[] => {
  const byField = new Map<string, { anyArms: ArrayArmEntry[]; hasNotEmpty: boolean }>();
  for (let i = 0; i < arms.length; i++) {
    const arm = arms[i];
    if (!isPlainArrayRule(arm)) continue;
    const bucket = byField.get(arm.field) ?? { anyArms: [], hasNotEmpty: false };
    byField.set(arm.field, bucket);
    if (arm.arrayOperator === ArrayOperator.any && arm.condition !== undefined)
      bucket.anyArms.push({ index: i, condition: arm.condition });
    else if (arm.arrayOperator === ArrayOperator.notEmpty) bucket.hasNotEmpty = true;
  }

  const edits = newArmEdits();
  for (const [field, bucket] of byField) {
    if (bucket.hasNotEmpty) for (const entry of bucket.anyArms) edits.drop.add(entry.index);
    else mergeArrayArms(field, ArrayOperator.any, bucket.anyArms, ctx.any, edits);
  }
  return applyArmEdits(arms, edits);
};
