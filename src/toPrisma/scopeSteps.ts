import { isPlainObject } from 'lodash-es';
import type { LensFieldMap } from '../fieldMap/types';
import { asToOneFilter, conjunctsOf } from './foldRelations/parse';
import { andWhere, isLogicalKey } from './logical';
import { isEmittedStepRef, recordRefs, referencedStepIndices } from './sentinels';
import type { GroupByStep, PrismaWhere, WhereStep } from './types';

type StepRefEntry = { parentKey: string; stepIndex: number };

/** Whether a single-field filter is a pure non-null `equals` or `in` filter safe to push down. */
const isPushableKeyFilter = (filter: unknown): filter is PrismaWhere => {
  if (!isPlainObject(filter) || recordRefs(filter).length > 0) return false;
  const record = filter as PrismaWhere;
  if (Object.hasOwn(record, 'mode') && record.mode !== 'insensitive' && record.mode !== 'default') {
    return false;
  }
  const keys = Object.keys(record).filter((k) => k !== 'mode');
  if (keys.length !== 1) return false;
  if (keys[0] === 'equals') return record.equals !== null && record.equals !== undefined;
  if (keys[0] === 'in') {
    return (
      Array.isArray(record.in) &&
      record.in.length > 0 &&
      record.in.every((v) => v !== null && v !== undefined)
    );
  }
  return false;
};

/** Collect all `{ parentKey, stepIndex }` references at the current model level (through AND/OR/NOT,
 *  without crossing relation keys). */
const collectModelStepRefs = (node: PrismaWhere, out: StepRefEntry[]): void => {
  for (const [key, value] of Object.entries(node)) {
    if (isLogicalKey(key)) {
      for (const child of Array.isArray(value) ? value : [value]) {
        if (isPlainObject(child)) collectModelStepRefs(child as PrismaWhere, out);
      }
    } else if (
      isPlainObject(value) &&
      Object.keys(value as PrismaWhere).length === 1 &&
      isEmittedStepRef((value as PrismaWhere).in)
    ) {
      out.push({
        parentKey: key,
        stepIndex: ((value as PrismaWhere).in as { __step: number }).__step,
      });
    }
  }
};

const countAllStepRefs = (
  steps: readonly GroupByStep[],
  whereStep: WhereStep,
): Map<number, number> => {
  const counts = new Map<number, number>();
  const addFrom = (root: unknown, refs: WhereStep['refs']): void => {
    for (const index of referencedStepIndices(root, refs)) {
      counts.set(index, (counts.get(index) ?? 0) + 1);
    }
  };
  addFrom(whereStep.where, whereStep.refs);
  for (const step of steps) addFrom(step.args, step.refs);
  return counts;
};

/**
 * Push sibling parent-key filters (`id = 'u1'`, `id IN [...]`) from enclosing conjunctions into
 * `groupBy` steps so Postgres indexes only the constrained parent keys instead of grouping the
 * entire related table. Only scopes a step when every reference to it in the plan sits inside the
 * same conjunction (preserving shared-step deduplication soundness).
 */
export const scopeGroupBySteps = (
  steps: GroupByStep[],
  whereStep: WhereStep,
  map: LensFieldMap | undefined,
  model: string | undefined,
): GroupByStep[] => {
  if (steps.length === 0) return steps;
  const totalRefs = countAllStepRefs(steps, whereStep);
  const scopedSteps = [...steps];

  const visitConjunction = (node: PrismaWhere, currentModel: string | undefined): void => {
    const arms = conjunctsOf(node);
    const keyFilters = new Map<string, PrismaWhere[]>();
    const stepRefs: StepRefEntry[] = [];

    for (const arm of arms) {
      const keys = Object.keys(arm);
      if (keys.length === 1 && !isLogicalKey(keys[0]) && isPushableKeyFilter(arm[keys[0]])) {
        const list = keyFilters.get(keys[0]) ?? [];
        list.push(arm[keys[0]] as PrismaWhere);
        keyFilters.set(keys[0], list);
      }
      collectModelStepRefs(arm, stepRefs);
    }

    if (keyFilters.size > 0 && stepRefs.length > 0) {
      const localCounts = new Map<number, { parentKey: string | null; count: number }>();
      for (const { parentKey, stepIndex } of stepRefs) {
        const existing = localCounts.get(stepIndex);
        if (!existing) {
          localCounts.set(stepIndex, { parentKey, count: 1 });
        } else {
          existing.count += 1;
          if (existing.parentKey !== parentKey) existing.parentKey = null;
        }
      }
      for (const [stepIndex, info] of localCounts) {
        if (info.parentKey === null || info.count !== totalRefs.get(stepIndex)) continue;
        const filters = keyFilters.get(info.parentKey);
        const step = scopedSteps[stepIndex];
        if (!filters || !step) continue;
        const pushed = filters.map((filter) => ({ [step.extract]: filter }));
        const nextArgs = { ...step.args, where: andWhere([...pushed, step.args.where]) };
        const refs = recordRefs(nextArgs);
        scopedSteps[stepIndex] = refs.length
          ? { ...step, args: nextArgs, refs }
          : { ...step, args: nextArgs };
      }
    }

    if (map && currentModel) {
      for (const arm of arms) {
        const child = asToOneFilter(arm, map, currentModel);
        if (child) visitConjunction(child.inner, child.target);
      }
    }
  };

  visitConjunction(whereStep.where, model);
  return scopedSteps;
};
