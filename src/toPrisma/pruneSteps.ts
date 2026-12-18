import { readRefAt, referencedStepIndices, type SentinelRef } from './sentinels';
import type { GroupByStep, PrismaStep, WhereStep } from './types';

/** Drop groupBy steps unreachable from the final `where` (e.g. from folded-away arms) and compact
 *  surviving `{ __step }` indices in-place on freshly emitted sentinels. */
export const pruneUnreferencedSteps = (
  groupBySteps: (GroupByStep & { refs?: SentinelRef[] })[],
  whereStep: WhereStep & { refs?: SentinelRef[] },
): PrismaStep[] => {
  const reachable = new Set<number>();
  const queue: number[] = [];
  const enqueueFrom = (root: unknown, refs: readonly SentinelRef[] | undefined): void => {
    for (const stepIndex of referencedStepIndices(root, refs)) {
      if (!reachable.has(stepIndex)) {
        reachable.add(stepIndex);
        queue.push(stepIndex);
      }
    }
  };
  enqueueFrom(whereStep.where, whereStep.refs);
  while (queue.length > 0) {
    const index = queue.pop() as number;
    const step = groupBySteps[index];
    if (step) enqueueFrom(step.args, step.refs);
  }
  if (reachable.size === groupBySteps.length) return [...groupBySteps, whereStep];

  const keptIndices = [...reachable].sort((a, b) => a - b);
  const remap = new Map<number, number>();
  for (let newIndex = 0; newIndex < keptIndices.length; newIndex++) {
    remap.set(keptIndices[newIndex], newIndex);
  }
  const renumbered = new WeakSet<object>();
  const renumber = (root: unknown, refs: readonly SentinelRef[] | undefined): void => {
    for (const { path } of refs ?? []) {
      const ref = readRefAt(root, path) as { __step?: number } | undefined;
      if (ref && typeof ref.__step === 'number' && !renumbered.has(ref)) {
        renumbered.add(ref);
        const mapped = remap.get(ref.__step);
        if (mapped !== undefined) ref.__step = mapped;
      }
    }
  };
  const keptSteps = keptIndices.map((index) => {
    const step = groupBySteps[index];
    renumber(step.args, step.refs);
    return step;
  });
  renumber(whereStep.where, whereStep.refs);
  return [...keptSteps, whereStep];
};
