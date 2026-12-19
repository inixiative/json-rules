import { isPlainObject } from 'lodash-es';
import type { PrismaStep } from './types';

/**
 * The plan's own references — a `{ __step }` (a groupBy step's result) or a `{ __field }` (a
 * column reference) — are objects this compile emitted, and the plan records where each sits.
 * `executePrismaPlan` resolves those locations only: a rule value shaped like one is data, never a
 * reference, and the compile refuses it outright.
 */

/** Where a step's where (or groupBy args) holds a reference: the keys down to it. */
export type SentinelRef = { path: (string | number)[] };

const EMITTED = new WeakSet<object>();

/** A reference this compile emits. */
export const emit = <T extends object>(sentinel: T): T => {
  EMITTED.add(sentinel);
  return sentinel;
};

/** Whether `value` is a `{ __step }` reference emitted by this compile. */
export const isEmittedStepRef = (value: unknown): value is { __step: number } =>
  value !== null &&
  typeof value === 'object' &&
  EMITTED.has(value) &&
  typeof (value as { __step?: unknown }).__step === 'number';

/** Read the value at a recorded `SentinelRef` path inside `root`, own properties only. */
export const readRefAt = (root: unknown, path: readonly (string | number)[]): unknown => {
  let at: unknown = root;
  for (const key of path) {
    if (at === null || typeof at !== 'object' || !Object.hasOwn(at, key)) return undefined;
    at = (at as Record<string | number, unknown>)[key];
  }
  return at;
};

/** Extract every `{ __step }` index referenced at `refs` inside `root`. */
export const referencedStepIndices = (
  root: unknown,
  refs: readonly SentinelRef[] | undefined,
): number[] => {
  const indices: number[] = [];
  for (const { path } of refs ?? []) {
    const ref = readRefAt(root, path) as { __step?: unknown } | undefined;
    if (ref && typeof ref.__step === 'number') indices.push(ref.__step);
  }
  return indices;
};

/** The locations of the references this compile emitted inside `root`. */
export const recordRefs = (root: unknown): SentinelRef[] => {
  const refs: SentinelRef[] = [];
  const path: (string | number)[] = [];
  const walk = (at: unknown): void => {
    if (at === null || typeof at !== 'object') return;
    if (EMITTED.has(at)) {
      refs.push({ path: path.slice() });
      return;
    }
    if (Array.isArray(at)) {
      for (let i = 0; i < at.length; i++) {
        path.push(i);
        walk(at[i]);
        path.pop();
      }
    } else if (isPlainObject(at)) {
      for (const [key, value] of Object.entries(at as Record<string, unknown>)) {
        path.push(key);
        walk(value);
        path.pop();
      }
    }
  };
  walk(root);
  return refs;
};

/** Attach recorded sentinel refs to a step, clearing any stale `refs` when none exist. */
export const withRefs = <S extends PrismaStep>(step: S, root: unknown): S => {
  const refs = recordRefs(root);
  if (refs.length) return { ...step, refs };
  if (!('refs' in step)) return step;
  const { refs: _removed, ...rest } = step;
  return rest as S;
};

const RESERVED = ['__step', '__field'];

/** A value holding an own `__step` / `__field` key anywhere: reserved for the plan's references. */
export const holdsReservedKey = (value: unknown): boolean => {
  if (Array.isArray(value)) return value.some(holdsReservedKey);
  if (!isPlainObject(value)) return false;
  return Object.entries(value as Record<string, unknown>).some(
    ([key, inner]) => RESERVED.includes(key) || holdsReservedKey(inner),
  );
};
