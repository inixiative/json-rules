import type { LensFieldMap } from '../fieldMap/types';
import { asToOneFilter, conjunctsOf, isObject } from './foldRelations/parse';
import { andWhere, isPlainWhereGroup } from './logical';
import { recordRefs, referencedStepIndices } from './sentinels';
import type { GroupByStep, PrismaWhere } from './types';

/** Whether a single-field filter is a pure non-null `equals` or `in` filter safe to push down. */
const isPushableKeyFilter = (filter: unknown): filter is PrismaWhere => {
  if (!isObject(filter) || recordRefs(filter).length > 0) return false;
  const keys = Object.keys(filter);
  if (keys.length === 0 || keys.length > 2) return false;
  if (keys.some((k) => k !== 'equals' && k !== 'in' && k !== 'mode')) return false;
  if (Object.hasOwn(filter, 'mode') && filter.mode !== 'insensitive' && filter.mode !== 'default') {
    return false;
  }
  const hasEquals = Object.hasOwn(filter, 'equals');
  const hasIn = Object.hasOwn(filter, 'in');
  if (hasEquals === hasIn) return false;
  if (hasEquals) return filter.equals !== null && filter.equals !== undefined;
  return (
    Array.isArray(filter.in) &&
    filter.in.length > 0 &&
    filter.in.every((v) => v !== null && v !== undefined)
  );
};

/** Direct `{ [field]: { in: { __step: i } } }` reference at the current model level. */
const directStepRef = (arm: PrismaWhere): { parentKey: string; stepIndex: number } | null => {
  const keys = Object.keys(arm);
  if (keys.length !== 1) return null;
  const key = keys[0];
  if (key === 'AND' || key === 'OR' || key === 'NOT') return null;
  const filter = arm[key];
  if (!isObject(filter) || Object.keys(filter).length !== 1 || !Object.hasOwn(filter, 'in')) {
    return null;
  }
  const indices = referencedStepIndices(filter.in, recordRefs(filter.in));
  if (indices.length === 1 && isObject(filter.in) && filter.in.__step === indices[0]) {
    return { parentKey: key, stepIndex: indices[0] };
  }
  return null;
};

/** Collect all `{ parentKey, stepIndex }` references at the current model level (through AND/OR/NOT,
 *  without crossing relation keys). */
const collectModelStepRefs = (
  node: PrismaWhere,
  out: { parentKey: string; stepIndex: number }[],
): void => {
  const direct = directStepRef(node);
  if (direct) {
    out.push(direct);
    return;
  }
  if (isPlainWhereGroup(node, 'AND')) {
    for (const child of node.AND) collectModelStepRefs(child, out);
    return;
  }
  if (isPlainWhereGroup(node, 'OR')) {
    for (const child of node.OR) collectModelStepRefs(child, out);
    return;
  }
  const keys = Object.keys(node);
  if (keys.length === 1 && keys[0] === 'NOT') {
    const inner = node.NOT;
    if (Array.isArray(inner)) {
      for (const child of inner) {
        if (isObject(child)) collectModelStepRefs(child, out);
      }
    } else if (isObject(inner)) {
      collectModelStepRefs(inner, out);
    }
    return;
  }
  if (keys.length > 1) {
    for (const key of keys) collectModelStepRefs({ [key]: node[key] }, out);
  }
};

const countAllStepRefs = (
  steps: readonly GroupByStep[],
  where: PrismaWhere,
): Map<number, number> => {
  const counts = new Map<number, number>();
  const addFrom = (root: unknown): void => {
    for (const index of referencedStepIndices(root, recordRefs(root))) {
      counts.set(index, (counts.get(index) ?? 0) + 1);
    }
  };
  addFrom(where);
  for (const step of steps) addFrom(step.args);
  return counts;
};

/**
 * Push sibling parent-key filters (`id = 'u1'`, `id IN [...]`) from enclosing conjunctions into
 * `groupBy` steps so Postgres indexes only the constrained parent keys instead of grouping the
 * entire related table. Only narrows a step when every reference to it in the plan sits inside
 * the same conjunction (preserving shared-step deduplication soundness).
 */
export const scopeGroupSteps = (
  steps: GroupByStep[],
  where: PrismaWhere,
  map: LensFieldMap | undefined,
  model: string | undefined,
): GroupByStep[] => {
  if (steps.length === 0) return steps;
  const totalRefs = countAllStepRefs(steps, where);
  const narrowed = [...steps];

  const visitConjunction = (node: PrismaWhere, currentModel: string | undefined): void => {
    const arms = conjunctsOf(node);
    const keyFilters = new Map<string, PrismaWhere[]>();
    const stepRefs: { parentKey: string; stepIndex: number }[] = [];

    for (const arm of arms) {
      const keys = Object.keys(arm);
      if (keys.length === 1) {
        const key = keys[0];
        if (key !== 'AND' && key !== 'OR' && key !== 'NOT' && isPushableKeyFilter(arm[key])) {
          const list = keyFilters.get(key) ?? [];
          list.push(arm[key] as PrismaWhere);
          keyFilters.set(key, list);
        }
      }
      collectModelStepRefs(arm, stepRefs);
    }

    if (keyFilters.size > 0 && stepRefs.length > 0) {
      const localCounts = new Map<number, { parentKey: string; count: number; mixed: boolean }>();
      for (const { parentKey, stepIndex } of stepRefs) {
        const existing = localCounts.get(stepIndex);
        if (!existing) {
          localCounts.set(stepIndex, { parentKey, count: 1, mixed: false });
        } else {
          existing.count += 1;
          if (existing.parentKey !== parentKey) existing.mixed = true;
        }
      }
      for (const [stepIndex, info] of localCounts) {
        if (info.mixed || info.count !== totalRefs.get(stepIndex)) continue;
        const filters = keyFilters.get(info.parentKey);
        const step = narrowed[stepIndex];
        if (!filters || !step) continue;
        const pushed = filters.map((filter) => ({ [step.extract]: filter }));
        narrowed[stepIndex] = {
          ...step,
          args: {
            ...step.args,
            where: andWhere([...pushed, step.args.where]),
          },
        };
      }
    }

    if (map && currentModel) {
      for (const arm of arms) {
        const child = asToOneFilter(arm, map, currentModel);
        if (child) visitConjunction(child.inner, child.target);
      }
    }
  };

  visitConjunction(where, model);
  return narrowed;
};
