import { realmSingleton } from '@inixiative/globals';
import { isPlainObject } from 'es-toolkit';
import type { PrismaStep, RawWherePayload, RawWhereRef } from './types';

/**
 * The plan's own references — `{ __step }` (a groupBy step's result), `{ __field }` (a column
 * reference), or `{ __rawWhere }` (a raw SQL predicate leaf) — are objects a compile emitted,
 * and the plan records where each sits. `executePrismaPlan` resolves those locations only and
 * reads `__rawWhere` payloads strictly from the `EMITTED_SENTINELS` WeakMap so neither
 * cloned/forged plans nor post-compile payload mutations can inject SQL.
 */

/** Where a step's where (or groupBy args) holds a reference: the keys down to it. */
export type SentinelRef = { path: (string | number)[] };

// Shared by every copy of json-rules in the realm, so a plan one copy compiled runs through another's
// `executePrismaPlan`. It keeps data out: a cloned plan or one parsed from JSON holds no entry. Code in
// the realm can reach it, and needs no plan to run SQL.
const EMITTED_SENTINELS = realmSingleton(
  '@inixiative/json-rules/emittedSentinels@1',
  () => new WeakMap<object, RawWherePayload | null>(),
);

/** A reference this compile emits. */
export const emit = <T extends object>(sentinel: T): T => {
  EMITTED_SENTINELS.set(sentinel, null);
  return sentinel;
};

const freezeValue = (value: unknown): unknown => {
  if (Array.isArray(value)) return Object.freeze(value.map(freezeValue));
  if (isPlainObject(value)) {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value as Record<string, unknown>)) out[k] = freezeValue(v);
    return Object.freeze(out);
  }
  return value;
};

/** Emit an immutable `{ __rawWhere }` sentinel whose authoritative payload lives in a WeakMap. */
export const emitRawWhere = (payload: RawWherePayload): RawWhereRef => {
  const frozen: RawWherePayload = Object.freeze({
    v: payload.v,
    strings: Object.freeze([...payload.strings]),
    params: Object.freeze(
      payload.params.map((p) =>
        p.kind === 'self'
          ? Object.freeze({ kind: 'self' as const })
          : Object.freeze({ kind: 'value' as const, value: freezeValue(p.value) }),
      ),
    ),
    anchorField: payload.anchorField,
  });
  const ref: RawWhereRef = Object.freeze({ __rawWhere: frozen });
  EMITTED_SENTINELS.set(ref, frozen);
  return ref;
};

/** Whether `value` is a `{ __step }` reference emitted by a compile. */
export const isEmittedStepRef = (value: unknown): value is { __step: number } =>
  value !== null &&
  typeof value === 'object' &&
  EMITTED_SENTINELS.has(value) &&
  typeof (value as { __step?: unknown }).__step === 'number';

/** The authoritative immutable payload for an emitted `{ __rawWhere }` sentinel, or null. */
export const emittedRawWherePayload = (value: unknown): RawWherePayload | null =>
  value !== null && typeof value === 'object' ? (EMITTED_SENTINELS.get(value) ?? null) : null;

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
    if (EMITTED_SENTINELS.has(at)) {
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

const isReservedKey = (key: string): boolean => key.startsWith('__');

/** A value holding an own `__`-prefixed key anywhere: reserved for internal plan references. */
export const holdsReservedKey = (value: unknown): boolean => {
  if (Array.isArray(value)) return value.some(holdsReservedKey);
  if (!isPlainObject(value)) return false;
  return Object.entries(value as Record<string, unknown>).some(
    ([key, inner]) => isReservedKey(key) || holdsReservedKey(inner),
  );
};

/** Reject any value carrying an own `__`-prefixed key. */
export const assertNoReservedKeys = (value: unknown): void => {
  if (holdsReservedKey(value)) {
    throw new Error(
      `toPrisma: a value holding a '__'-prefixed key is reserved for internal plan references`,
    );
  }
};
