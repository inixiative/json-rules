import { resolveFieldMap } from '../fieldMap/resolveFieldMap';
import type { LensFieldMap } from '../fieldMap/types';
import { compileWithLens } from '../lens/compileUnderLens';
import type { Condition } from '../types';
import { buildCondition } from './condition';
import { foldRelationFilters } from './foldRelations';
import { foldGroupBySteps } from './foldSteps';
import { readRefAt, recordRefs, type SentinelRef } from './sentinels';
import type {
  GroupByStep,
  PrismaBuildState,
  PrismaStep,
  ToPrismaOptions,
  ToPrismaResult,
  WhereStep,
} from './types';

const normalizeOptions = (options?: ToPrismaOptions): ToPrismaOptions | undefined =>
  options?.map
    ? { ...options, map: resolveFieldMap(options.map, options.mapName, 'toPrisma') }
    : options;

export { executePrismaPlan } from './execute';
export { andWhere, isMatchAll, isMatchNothing, matchAll, matchNothing, orWhere } from './logical';
export type {
  GroupByStep,
  PrismaStep,
  PrismaWhere,
  StepRef,
  ToPrismaOptions,
  ToPrismaResult,
  WhereStep,
} from './types';

/**
 * Compile a condition to a Prisma query plan: `steps`, any groupBy steps (counts and relation
 * aggregates, which need `{ map, model }` or `{ lens }`) and then the final `where`. With `lens`,
 * the rule compiles narrowed by it, against its base lens. Run a plan with
 * `executePrismaPlan(plan, client)` to resolve step refs; a single-step plan's `where` is its
 * last step's.
 *
 * @example
 * ```typescript
 * toPrisma({ field: 'status', operator: Operator.equals, value: 'active' }).steps
 * // → [{ operation: 'where', where: { status: { equals: 'active' } } }]
 *
 * const plan = toPrisma({ field: 'posts', arrayOperator: 'atLeast', count: 3, condition }, { map, model: 'User' });
 * const where = await executePrismaPlan(plan, prisma);
 * await prisma.user.findMany({ where });
 *
 * toPrisma(rule, { lens: narrowing, now }); // gated, narrowed, compiled against the base lens
 * ```
 */
export const toPrisma = (rule: Condition, compileOptions?: ToPrismaOptions): ToPrismaResult =>
  compileWithLens(rule, compileOptions, 'toPrisma', compilePrisma);

/** Drop groupBy steps unreachable from the final `where` (e.g. from folded-away arms) and compact
 *  surviving `{ __step }` indices in-place on freshly emitted sentinels. */
const pruneUnreferencedSteps = (
  groupBySteps: (GroupByStep & { refs?: SentinelRef[] })[],
  whereStep: WhereStep & { refs?: SentinelRef[] },
): PrismaStep[] => {
  if (groupBySteps.length === 0) return [whereStep];
  const reachable = new Set<number>();
  const queue: number[] = [];
  const enqueueFrom = (root: unknown, refs: readonly SentinelRef[] | undefined): void => {
    for (const { path } of refs ?? []) {
      const ref = readRefAt(root, path) as { __step?: unknown } | undefined;
      if (ref && typeof ref.__step === 'number' && !reachable.has(ref.__step)) {
        reachable.add(ref.__step);
        queue.push(ref.__step);
      }
    }
  };
  enqueueFrom(whereStep.where, whereStep.refs);
  while (queue.length > 0) {
    const idx = queue.pop() as number;
    const step = groupBySteps[idx];
    if (step) enqueueFrom(step.args, step.refs);
  }
  if (reachable.size === groupBySteps.length) return [...groupBySteps, whereStep];
  const keptIndices = [...reachable].sort((a, b) => a - b);
  const remap = new Map<number, number>();
  for (let newIdx = 0; newIdx < keptIndices.length; newIdx++) {
    remap.set(keptIndices[newIdx], newIdx);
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
  const keptSteps = keptIndices.map((idx) => {
    const step = groupBySteps[idx];
    renumber(step.args, step.refs);
    return step;
  });
  renumber(whereStep.where, whereStep.refs);
  return [...keptSteps, whereStep];
};

const compilePrisma = (condition: Condition, options?: ToPrismaOptions): ToPrismaResult => {
  const state: PrismaBuildState = { steps: [] };
  const normalized = normalizeOptions(options);
  const built = buildCondition(condition, normalized, state);
  const map = normalized?.map as LensFieldMap | undefined;
  const model = normalized?.model;
  // Fold relation filters, boolean structure, and scalar/date bounds, then merge compatible groupBy steps.
  const folded = foldRelationFilters(built, map, model, normalized?.datasource?.provider);
  const where = foldGroupBySteps(folded, state, map, model);
  // Each step records where its own references sit; nothing else is ever resolved.
  const withRefs = <S extends PrismaStep>(step: S, root: unknown): S => {
    const refs = recordRefs(root);
    return refs.length ? { ...step, refs } : step;
  };
  const whereStep = withRefs({ operation: 'where' as const, where }, where);
  if (state.steps.length === 0) return { steps: [whereStep] };
  const groupBySteps = state.steps.map((step) => withRefs(step, step.args));
  return { steps: pruneUnreferencedSteps(groupBySteps, whereStep) };
};
