import { ArrayOperator } from '../operator';
import { conditionShape } from '../traverse';
import type { ArrayRule, Condition, WindowFields } from '../types';
import { hasWindow } from '../window';
import {
  type ArmEdits,
  applyArmEdits,
  collapseGroup,
  emptyArmEdits,
  groupArms,
  type SimplifyContext,
} from './edits';
import { requiresElement } from './leaves';

type ArrayArmEntry = { index: number; condition: Condition };
type PlainArrayItem = { bucket: string; rule: ArrayRule & { field: string } };

const asPlainArrayItem = (arm: Condition): PlainArrayItem | null => {
  if (typeof arm !== 'object' || arm === null) return null;
  if (conditionShape(arm) !== 'array') return null;
  const rule = arm as ArrayRule;
  if (typeof rule.field !== 'string' || rule.error !== undefined || hasWindow(rule as WindowFields))
    return null;
  return { bucket: rule.field, rule: rule as ArrayRule & { field: string } };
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
  const edits = emptyArmEdits();
  for (const [field, { indices, items }] of groupArms(arms, asPlainArrayItem)) {
    let hasEmpty = false;
    let requiresRow = false;
    const notEmptyIndices: number[] = [];
    const noneArms: ArrayArmEntry[] = [];
    const allArms: ArrayArmEntry[] = [];

    for (let j = 0; j < items.length; j++) {
      const rule = items[j].rule;
      const index = indices[j];
      if (rule.arrayOperator === ArrayOperator.empty) hasEmpty = true;
      else if (rule.arrayOperator === ArrayOperator.notEmpty) notEmptyIndices.push(index);
      else if (rule.arrayOperator === ArrayOperator.none && rule.condition !== undefined)
        noneArms.push({ index, condition: rule.condition });
      else if (rule.arrayOperator === ArrayOperator.all && rule.condition !== undefined)
        allArms.push({ index, condition: rule.condition });
      else if (requiresElement(rule) && rule.condition !== undefined) requiresRow = true;
    }

    if (hasEmpty && (notEmptyIndices.length > 0 || requiresRow)) return false;
    if (requiresRow) for (const index of notEmptyIndices) edits.drop.add(index);
    mergeArrayArms(field, ArrayOperator.none, noneArms, ctx.any, edits);
    mergeArrayArms(field, ArrayOperator.all, allArms, ctx.all, edits);
  }
  return applyArmEdits(arms, edits);
};

export const simplifyAnyArrays = (arms: Condition[], ctx: SimplifyContext): Condition[] => {
  const edits = emptyArmEdits();
  for (const [field, { indices, items }] of groupArms(arms, asPlainArrayItem)) {
    let hasNotEmpty = false;
    const anyArms: ArrayArmEntry[] = [];
    for (let j = 0; j < items.length; j++) {
      const rule = items[j].rule;
      if (rule.arrayOperator === ArrayOperator.notEmpty) hasNotEmpty = true;
      else if (rule.arrayOperator === ArrayOperator.any && rule.condition !== undefined)
        anyArms.push({ index: indices[j], condition: rule.condition });
    }
    if (hasNotEmpty) for (const entry of anyArms) edits.drop.add(entry.index);
    else mergeArrayArms(field, ArrayOperator.any, anyArms, ctx.any, edits);
  }
  return applyArmEdits(arms, edits);
};
