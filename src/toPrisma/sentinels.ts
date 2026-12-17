/**
 * The plan's own references — a `{ __step }` (a groupBy step's result) or a `{ __field }` (a
 * column reference) — are objects this compile emitted, and the plan records where each sits.
 * `executePrismaPlan` resolves those locations only: a rule value shaped like one is data, never a
 * reference, and the compile refuses it outright.
 */

/** Where a step's where (or groupBy args) holds a reference: the keys down to it. */
export type SentinelRef = { path: (string | number)[] };

const EMITTED = new WeakSet<object>();
let emittedCounter = 0;

/** Monotonic count of references emitted so far; callers snapshot before/after a compile to skip
 *  walking trees that emitted zero sentinels. */
export const emittedSequence = (): number => emittedCounter;

/** A reference this compile emits. */
export const emit = <T extends object>(sentinel: T): T => {
  EMITTED.add(sentinel);
  emittedCounter += 1;
  return sentinel;
};

/** Whether `value` is a sentinel object emitted by this compiler (`{ __step }` or `{ __field }`). */
export const isEmitted = (value: unknown): boolean =>
  value !== null && typeof value === 'object' && EMITTED.has(value);

const isPlain = (value: unknown): value is Record<string, unknown> => {
  if (value === null || typeof value !== 'object') return false;
  const proto = Object.getPrototypeOf(value);
  return proto === Object.prototype || proto === null;
};

/** Read the value at a recorded `SentinelRef` path inside `root`, own properties only. */
export const readRefAt = (root: unknown, path: readonly (string | number)[]): unknown => {
  let at: unknown = root;
  for (const key of path) {
    if (at === null || typeof at !== 'object' || !Object.hasOwn(at, key)) return undefined;
    at = (at as Record<string | number, unknown>)[key];
  }
  return at;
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
    } else if (isPlain(at)) {
      for (const [key, value] of Object.entries(at)) {
        path.push(key);
        walk(value);
        path.pop();
      }
    }
  };
  walk(root);
  return refs;
};

const RESERVED = ['__step', '__field'];

/** A value holding an own `__step` / `__field` key anywhere: reserved for the plan's references. */
export const holdsReservedKey = (value: unknown): boolean => {
  if (Array.isArray(value)) return value.some(holdsReservedKey);
  if (!isPlain(value)) return false;
  return Object.entries(value).some(
    ([key, inner]) => RESERVED.includes(key) || holdsReservedKey(inner),
  );
};
