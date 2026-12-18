/**
 * Pure ordered interval algebra over finite numbers (`Int`/`BigInt`/`Float`) and `Date` instants.
 * Excludes `Decimal` strings (arbitrary precision) and `String` inequalities (DB collation order).
 */

export type IntervalKind = 'number' | 'date';
export type IntervalPoint = number | Date;

type IntervalBound = {
  value: IntervalPoint;
  numericValue: number;
  inclusive: boolean;
};

export type IntervalAtom =
  | { kind: 'lower'; value: IntervalPoint; inclusive: boolean }
  | { kind: 'upper'; value: IntervalPoint; inclusive: boolean }
  | { kind: 'range'; min: IntervalPoint; max: IntervalPoint }
  | { kind: 'equals'; value: IntervalPoint }
  | { kind: 'in'; values: IntervalPoint[] };

export type IntersectedInterval =
  | { empty: true }
  | { empty: false; exact: IntervalPoint[] }
  | { empty: false; exact: null; lower: IntervalBound | null; upper: IntervalBound | null };

const normalizeNegativeZero = (value: number): number => (Object.is(value, -0) ? 0 : value);

/** Convert a valid `number` or `Date` into its comparable numeric key (or `null` if invalid/NaN). */
export const intervalNumberOf = (value: unknown, kind: IntervalKind): number | null => {
  if (kind === 'number') {
    return typeof value === 'number' && Number.isFinite(value)
      ? normalizeNegativeZero(value)
      : null;
  }
  if (!(value instanceof Date)) return null;
  const milliseconds = value.getTime();
  return Number.isFinite(milliseconds) ? milliseconds : null;
};

const normalizePoint = (value: IntervalPoint): IntervalPoint =>
  typeof value === 'number' ? normalizeNegativeZero(value) : value;

const numericValueOf = (value: IntervalPoint): number =>
  value instanceof Date ? value.getTime() : normalizeNegativeZero(value);

const tightenBound = (
  current: IntervalBound | null,
  next: IntervalBound,
  isLower: boolean,
): IntervalBound => {
  if (current === null) return next;
  if (
    isLower ? next.numericValue > current.numericValue : next.numericValue < current.numericValue
  ) {
    return next;
  }
  if (next.numericValue === current.numericValue) {
    return {
      value: current.value,
      numericValue: current.numericValue,
      inclusive: current.inclusive && next.inclusive,
    };
  }
  return current;
};

/** Intersect ordered/equality atoms on one field. */
export const intersectIntervalAtoms = (atoms: readonly IntervalAtom[]): IntersectedInterval => {
  let lower: IntervalBound | null = null;
  let upper: IntervalBound | null = null;
  let allowed: Map<number, IntervalPoint> | null = null;

  const intersectAllowed = (
    current: Map<number, IntervalPoint> | null,
    points: readonly IntervalPoint[],
  ): Map<number, IntervalPoint> => {
    const incoming = new Map<number, IntervalPoint>();
    for (const raw of points) {
      const point = normalizePoint(raw);
      const numeric = numericValueOf(point);
      if (!incoming.has(numeric)) incoming.set(numeric, point);
    }
    if (current === null) return incoming;
    const next = new Map<number, IntervalPoint>();
    for (const [numeric, point] of current) if (incoming.has(numeric)) next.set(numeric, point);
    return next;
  };

  for (const atom of atoms) {
    if (atom.kind === 'lower') {
      const point = normalizePoint(atom.value);
      lower = tightenBound(
        lower,
        { value: point, numericValue: numericValueOf(point), inclusive: atom.inclusive },
        true,
      );
    } else if (atom.kind === 'upper') {
      const point = normalizePoint(atom.value);
      upper = tightenBound(
        upper,
        { value: point, numericValue: numericValueOf(point), inclusive: atom.inclusive },
        false,
      );
    } else if (atom.kind === 'range') {
      const first = normalizePoint(atom.min);
      const second = normalizePoint(atom.max);
      const [lowerPoint, upperPoint] =
        numericValueOf(first) <= numericValueOf(second) ? [first, second] : [second, first];
      lower = tightenBound(
        lower,
        { value: lowerPoint, numericValue: numericValueOf(lowerPoint), inclusive: true },
        true,
      );
      upper = tightenBound(
        upper,
        { value: upperPoint, numericValue: numericValueOf(upperPoint), inclusive: true },
        false,
      );
    } else {
      allowed = intersectAllowed(allowed, atom.kind === 'equals' ? [atom.value] : atom.values);
      if (allowed.size === 0) return { empty: true };
    }
  }

  if (allowed !== null) {
    const kept: IntervalPoint[] = [];
    for (const [numeric, point] of allowed) {
      const withinLower =
        lower === null ||
        (lower.inclusive ? numeric >= lower.numericValue : numeric > lower.numericValue);
      const withinUpper =
        upper === null ||
        (upper.inclusive ? numeric <= upper.numericValue : numeric < upper.numericValue);
      if (withinLower && withinUpper) kept.push(point);
    }
    return kept.length === 0 ? { empty: true } : { empty: false, exact: kept };
  }

  if (lower && upper) {
    if (lower.numericValue > upper.numericValue) return { empty: true };
    if (lower.numericValue === upper.numericValue) {
      return lower.inclusive && upper.inclusive
        ? { empty: false, exact: [lower.value] }
        : { empty: true };
    }
  }
  return { empty: false, exact: null, lower, upper };
};
