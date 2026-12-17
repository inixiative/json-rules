/**
 * Pure ordered interval algebra over finite numbers (`Int`/`BigInt`/`Float`) and `Date` instants.
 * Used by both `simplifyCondition` (pre-compile) and `toPrisma` (`scalarFold` & `foldSteps`).
 *
 * Deliberately excludes `Decimal` strings (arbitrary precision; never cast to JS `number`) and
 * `String` inequalities (DB collation order differs from JS UTF-16 code units).
 */

export type IntervalKind = 'number' | 'date';
export type IntervalPoint = number | Date;

export type IntervalBound = {
  value: IntervalPoint;
  num: number;
  inclusive: boolean;
};

export type IntervalAtom =
  | { kind: 'lower'; value: IntervalPoint; inclusive: boolean }
  | { kind: 'upper'; value: IntervalPoint; inclusive: boolean }
  | { kind: 'range'; min: IntervalPoint; max: IntervalPoint }
  | { kind: 'equals'; value: IntervalPoint }
  | { kind: 'in'; values: IntervalPoint[] }
  | { kind: 'notEquals'; value: IntervalPoint }
  | { kind: 'notIn'; values: IntervalPoint[] };

export type IntersectedInterval =
  | { empty: true }
  | { empty: false; exact: IntervalPoint[] }
  | {
      empty: false;
      exact: null;
      lower: IntervalBound | null;
      upper: IntervalBound | null;
      excluded: IntervalPoint[];
    };

const zeroSign = (n: number): number => (Object.is(n, -0) ? 0 : n);

/** Convert a valid `number` or `Date` into its comparable numeric key (or `null` if invalid/NaN). */
export const intervalNumberOf = (value: unknown, kind: IntervalKind): number | null => {
  if (kind === 'number') {
    return typeof value === 'number' && Number.isFinite(value) ? zeroSign(value) : null;
  }
  if (!(value instanceof Date)) return null;
  const ms = value.getTime();
  return Number.isFinite(ms) ? ms : null;
};

const normalizePoint = (value: IntervalPoint): IntervalPoint =>
  typeof value === 'number' ? zeroSign(value) : value;

const pointNum = (value: IntervalPoint): number =>
  value instanceof Date ? value.getTime() : zeroSign(value);

const satisfiesLower = (n: number, lower: IntervalBound | null): boolean =>
  lower === null || (lower.inclusive ? n >= lower.num : n > lower.num);

const satisfiesUpper = (n: number, upper: IntervalBound | null): boolean =>
  upper === null || (upper.inclusive ? n <= upper.num : n < upper.num);

const tightenLower = (current: IntervalBound | null, next: IntervalBound): IntervalBound => {
  if (current === null) return next;
  if (next.num > current.num) return next;
  if (next.num < current.num) return current;
  return {
    value: current.value,
    num: current.num,
    inclusive: current.inclusive && next.inclusive,
  };
};

const tightenUpper = (current: IntervalBound | null, next: IntervalBound): IntervalBound => {
  if (current === null) return next;
  if (next.num < current.num) return next;
  if (next.num > current.num) return current;
  return {
    value: current.value,
    num: current.num,
    inclusive: current.inclusive && next.inclusive,
  };
};

const normalizeDiscreteLower = (bound: IntervalBound): IntervalBound => {
  if (!bound.inclusive && Number.isSafeInteger(bound.num) && Number.isSafeInteger(bound.num + 1)) {
    const next = bound.num + 1;
    return { value: next, num: next, inclusive: true };
  }
  return bound;
};

const normalizeDiscreteUpper = (bound: IntervalBound): IntervalBound => {
  if (!bound.inclusive && Number.isSafeInteger(bound.num) && Number.isSafeInteger(bound.num - 1)) {
    const next = bound.num - 1;
    return { value: next, num: next, inclusive: true };
  }
  return bound;
};

/**
 * Intersect a conjunction of ordered/equality/exclusion atoms on one field.
 * Set `discrete: true` ONLY for `Int`/`BigInt` integer columns so strict open bounds (`> 2`, `< 4`)
 * tighten cleanly to `>= 3` / `<= 3` → `equals: 3` (and `> 2 ∧ < 3` → empty).
 */
export const intersectIntervalAtoms = (
  atoms: readonly IntervalAtom[],
  { discrete = false }: { discrete?: boolean } = {},
): IntersectedInterval => {
  let lower: IntervalBound | null = null;
  let upper: IntervalBound | null = null;
  let allowed: Map<number, IntervalPoint> | null = null;
  const excluded = new Map<number, IntervalPoint>();

  const addLower = (value: IntervalPoint, inclusive: boolean): void => {
    const v = normalizePoint(value);
    const bound: IntervalBound = { value: v, num: pointNum(v), inclusive };
    lower = tightenLower(lower, discrete ? normalizeDiscreteLower(bound) : bound);
  };

  const addUpper = (value: IntervalPoint, inclusive: boolean): void => {
    const v = normalizePoint(value);
    const bound: IntervalBound = { value: v, num: pointNum(v), inclusive };
    upper = tightenUpper(upper, discrete ? normalizeDiscreteUpper(bound) : bound);
  };

  const intersectAllowed = (values: readonly IntervalPoint[]): void => {
    const incoming = new Map<number, IntervalPoint>();
    for (const raw of values) {
      const v = normalizePoint(raw);
      const n = pointNum(v);
      if (!incoming.has(n)) incoming.set(n, v);
    }
    if (allowed === null) {
      allowed = incoming;
      return;
    }
    const next = new Map<number, IntervalPoint>();
    for (const [n, v] of allowed) {
      if (incoming.has(n)) next.set(n, v);
    }
    allowed = next;
  };

  for (const atom of atoms) {
    switch (atom.kind) {
      case 'lower':
        addLower(atom.value, atom.inclusive);
        break;
      case 'upper':
        addUpper(atom.value, atom.inclusive);
        break;
      case 'range': {
        const a = normalizePoint(atom.min);
        const b = normalizePoint(atom.max);
        if (pointNum(a) <= pointNum(b)) {
          addLower(a, true);
          addUpper(b, true);
        } else {
          addLower(b, true);
          addUpper(a, true);
        }
        break;
      }
      case 'equals':
        intersectAllowed([atom.value]);
        break;
      case 'in':
        intersectAllowed(atom.values);
        break;
      case 'notEquals': {
        const v = normalizePoint(atom.value);
        const n = pointNum(v);
        if (!excluded.has(n)) excluded.set(n, v);
        break;
      }
      case 'notIn':
        for (const raw of atom.values) {
          const v = normalizePoint(raw);
          const n = pointNum(v);
          if (!excluded.has(n)) excluded.set(n, v);
        }
        break;
    }
  }

  // Peel excluded discrete endpoints inward (`>= 3 AND != 3` → `>= 4`).
  if (discrete) {
    while (lower?.inclusive && excluded.has(lower.num) && Number.isSafeInteger(lower.num + 1)) {
      const next: number = lower.num + 1;
      lower = { value: next, num: next, inclusive: true };
    }
    while (upper?.inclusive && excluded.has(upper.num) && Number.isSafeInteger(upper.num - 1)) {
      const next: number = upper.num - 1;
      upper = { value: next, num: next, inclusive: true };
    }
  }

  if (lower !== null && upper !== null) {
    if (lower.num > upper.num) return { empty: true };
    if (lower.num === upper.num) {
      if (!lower.inclusive || !upper.inclusive) return { empty: true };
      intersectAllowed([lower.value]);
    }
  }

  const finalAllowed = allowed as Map<number, IntervalPoint> | null;
  if (finalAllowed !== null) {
    const surviving: IntervalPoint[] = [];
    for (const [n, v] of finalAllowed) {
      if (!excluded.has(n) && satisfiesLower(n, lower) && satisfiesUpper(n, upper)) {
        surviving.push(v);
      }
    }
    return surviving.length === 0 ? { empty: true } : { empty: false, exact: surviving };
  }

  const remainingExcluded: IntervalPoint[] = [];
  for (const [n, v] of excluded) {
    if (satisfiesLower(n, lower) && satisfiesUpper(n, upper)) {
      remainingExcluded.push(v);
    }
  }
  return { empty: false, exact: null, lower, upper, excluded: remainingExcluded };
};

/**
 * Identify indices of atoms in a disjunction (`OR` / `any`) that are strictly subsumed by another
 * positive bound/range in the same disjunction (e.g. `>= 5` subsumed by `>= 2`; `= 5` subsumed by
 * `>= 2`; `[3, 4]` subsumed by `[1, 10]`). Never fabricates `true` from complementary bounds so
 * 3VL NULL semantics remain exact.
 */
export const subsumedDisjunctionIndices = (atoms: readonly IntervalAtom[]): Set<number> => {
  const drop = new Set<number>();

  const lowerCoversLower = (
    wide: { value: IntervalPoint; inclusive: boolean },
    narrow: { value: IntervalPoint; inclusive: boolean },
  ): boolean => {
    const wn = pointNum(wide.value);
    const nn = pointNum(narrow.value);
    return wn < nn || (wn === nn && (wide.inclusive || !narrow.inclusive));
  };

  const upperCoversUpper = (
    wide: { value: IntervalPoint; inclusive: boolean },
    narrow: { value: IntervalPoint; inclusive: boolean },
  ): boolean => {
    const wn = pointNum(wide.value);
    const nn = pointNum(narrow.value);
    return wn > nn || (wn === nn && (wide.inclusive || !narrow.inclusive));
  };

  const atomCoversPoint = (wide: IntervalAtom, n: number): boolean => {
    if (wide.kind === 'lower') {
      const wn = pointNum(wide.value);
      return wide.inclusive ? n >= wn : n > wn;
    }
    if (wide.kind === 'upper') {
      const wn = pointNum(wide.value);
      return wide.inclusive ? n <= wn : n < wn;
    }
    if (wide.kind === 'range') {
      const a = pointNum(wide.min);
      const b = pointNum(wide.max);
      const lo = Math.min(a, b);
      const hi = Math.max(a, b);
      return n >= lo && n <= hi;
    }
    return false;
  };

  const atomSubsumes = (
    wide: IntervalAtom,
    narrow: IntervalAtom,
    wideIdx: number,
    narrowIdx: number,
  ): boolean => {
    if (wide.kind === 'lower' && narrow.kind === 'lower') {
      const same =
        pointNum(wide.value) === pointNum(narrow.value) && wide.inclusive === narrow.inclusive;
      if (same) return wideIdx < narrowIdx;
      return lowerCoversLower(wide, narrow);
    }
    if (wide.kind === 'upper' && narrow.kind === 'upper') {
      const same =
        pointNum(wide.value) === pointNum(narrow.value) && wide.inclusive === narrow.inclusive;
      if (same) return wideIdx < narrowIdx;
      return upperCoversUpper(wide, narrow);
    }
    if (narrow.kind === 'range') {
      const lo = Math.min(pointNum(narrow.min), pointNum(narrow.max));
      const hi = Math.max(pointNum(narrow.min), pointNum(narrow.max));
      if (wide.kind === 'lower') return atomCoversPoint(wide, lo);
      if (wide.kind === 'upper') return atomCoversPoint(wide, hi);
      if (wide.kind === 'range') {
        const wLo = Math.min(pointNum(wide.min), pointNum(wide.max));
        const wHi = Math.max(pointNum(wide.min), pointNum(wide.max));
        if (wLo === lo && wHi === hi) return wideIdx < narrowIdx;
        return wLo <= lo && hi <= wHi;
      }
      return false;
    }
    if (narrow.kind === 'equals') {
      return atomCoversPoint(wide, pointNum(narrow.value));
    }
    if (narrow.kind === 'in') {
      return (
        narrow.values.length > 0 && narrow.values.every((v) => atomCoversPoint(wide, pointNum(v)))
      );
    }
    return false;
  };

  for (let i = 0; i < atoms.length; i++) {
    for (let j = 0; j < atoms.length; j++) {
      if (i === j || drop.has(j)) continue;
      if (atomSubsumes(atoms[j], atoms[i], j, i)) {
        drop.add(i);
        break;
      }
    }
  }
  return drop;
};
