import { separatedKey } from '@inixiative/field-map';
import { DateOperator, Operator } from '../operator';
import { comparatorOf, isNumericKind, NEGATED_OPERATORS } from '../operatorCatalog';
import { canonicalKey, conditionShape } from '../traverse';
import type { Condition } from '../types';
import {
  applyArmEdits,
  collapseGroup,
  emptyArmEdits,
  groupArms,
  type SimplifyContext,
} from './edits';
import {
  AGGREGATE_KEYS,
  DATE_KEYS,
  hasOnlyDefinedKeys,
  NUMERIC_INTERVAL_KEYS,
  normalizeNumber,
} from './leaves';

type IntervalPoint = number | Date;
type KeyedPoint = { value: IntervalPoint; numeric: number };
type IntervalBound = KeyedPoint & { inclusive: boolean };

type IntervalLeaf = {
  bucket: string;
  family: 'field' | 'date' | 'aggregate';
  template: Record<string, unknown>;
  lower?: IntervalBound;
  upper?: IntervalBound;
  exact?: KeyedPoint[];
};

const BOUND_OPERATORS = {
  date: {
    lower: { open: DateOperator.after, closed: DateOperator.onOrAfter },
    upper: { open: DateOperator.before, closed: DateOperator.onOrBefore },
  },
  field: {
    lower: { open: Operator.greaterThan, closed: Operator.greaterThanEquals },
    upper: { open: Operator.lessThan, closed: Operator.lessThanEquals },
  },
} as const;

const keyedPointOf = (value: unknown, kind: 'number' | 'date'): KeyedPoint | null => {
  if (kind === 'number') {
    if (typeof value !== 'number' || !Number.isFinite(value)) return null;
    const normalized = normalizeNumber(value);
    return { value: normalized, numeric: normalized };
  }
  if (!(value instanceof Date)) return null;
  const milliseconds = value.getTime();
  return Number.isFinite(milliseconds) ? { value, numeric: milliseconds } : null;
};

const parseBounds = (
  operator: string,
  family: 'field' | 'date',
  value: unknown,
  kind: 'number' | 'date',
): Pick<IntervalLeaf, 'lower' | 'upper' | 'exact'> | null => {
  if (NEGATED_OPERATORS.includes(operator)) return null;
  const comparator = comparatorOf(operator, family);
  if (comparator) {
    const point = keyedPointOf(value, kind);
    if (!point) return null;
    if (comparator === 'gt' || comparator === 'gte') {
      return { lower: { ...point, inclusive: comparator === 'gte' } };
    }
    return { upper: { ...point, inclusive: comparator === 'lte' } };
  }
  if (operator === Operator.between && Array.isArray(value) && value.length === 2) {
    const first = keyedPointOf(value[0], kind);
    const second = keyedPointOf(value[1], kind);
    if (!first || !second) return null;
    const [low, high] = first.numeric <= second.numeric ? [first, second] : [second, first];
    return { lower: { ...low, inclusive: true }, upper: { ...high, inclusive: true } };
  }
  if (family !== 'field') return null;
  if (operator === Operator.equals) {
    const point = keyedPointOf(value, kind);
    return point ? { exact: [point] } : null;
  }
  if (operator === Operator.in && Array.isArray(value) && value.length > 0) {
    const points: KeyedPoint[] = [];
    for (const item of value) {
      const point = keyedPointOf(item, kind);
      if (!point) return null;
      points.push(point);
    }
    return { exact: points };
  }
  return null;
};

const asIntervalLeaf = (arm: Condition, ctx: SimplifyContext): IntervalLeaf | null => {
  if (typeof arm !== 'object' || arm === null) return null;
  const shape = conditionShape(arm);
  const node = arm as Record<string, unknown>;
  if (typeof node.field !== 'string') return null;

  if (shape === 'field' && hasOnlyDefinedKeys(node, NUMERIC_INTERVAL_KEYS)) {
    const coerce = node.coerceType as string | undefined;
    if (coerce !== undefined && !isNumericKind(coerce)) return null;
    const bounds = parseBounds(String(node.operator), 'field', node.value, 'number');
    if (!bounds) return null;
    const template: Record<string, unknown> = { field: node.field };
    if (coerce !== undefined) template.coerceType = coerce;
    return {
      bucket: separatedKey('field', node.field, coerce ?? ''),
      family: 'field',
      template,
      ...bounds,
    };
  }
  if (shape === 'date' && hasOnlyDefinedKeys(node, DATE_KEYS)) {
    const bounds = parseBounds(String(node.dateOperator), 'date', node.value, 'date');
    if (!bounds) return null;
    return {
      bucket: separatedKey('date', node.field),
      family: 'date',
      template: { field: node.field },
      ...bounds,
    };
  }
  if (shape === 'aggregate' && hasOnlyDefinedKeys(node, AGGREGATE_KEYS)) {
    const mode = (node.aggregate as { mode?: string } | undefined)?.mode;
    if (mode !== 'sum' && mode !== 'avg') return null;
    const bounds = parseBounds(String(node.operator), 'field', node.value, 'number');
    if (!bounds) return null;
    const { operator: _operator, value: _value, ...rest } = node;
    const key = canonicalKey(rest, ctx.keyCache);
    if (!key) return null;
    return {
      bucket: separatedKey('aggregate', key),
      family: 'aggregate',
      template: rest,
      ...bounds,
    };
  }
  return null;
};

const tightenBound = (
  current: IntervalBound | null,
  next: IntervalBound,
  isLower: boolean,
): IntervalBound => {
  if (current === null) return next;
  const stricter = isLower ? next.numeric > current.numeric : next.numeric < current.numeric;
  if (stricter) return next;
  if (next.numeric === current.numeric) {
    return {
      value: current.value,
      numeric: current.numeric,
      inclusive: current.inclusive && next.inclusive,
    };
  }
  return current;
};

const emitInterval = (
  leaf: IntervalLeaf,
  lower: IntervalBound | null,
  upper: IntervalBound | null,
  exact: IntervalPoint[] | null,
): Condition[] => {
  const isDate = leaf.family === 'date';
  const operatorKey = isDate ? 'dateOperator' : 'operator';
  const build = (operator: string, value: unknown): Condition =>
    ({ ...leaf.template, [operatorKey]: operator, value }) as unknown as Condition;

  if (exact !== null) {
    if (isDate) return [build(DateOperator.between, [exact[0], exact[0]])];
    if (exact.length === 1) return [build(Operator.equals, exact[0])];
    return [build(Operator.in, exact)];
  }
  if (lower?.inclusive && upper?.inclusive) {
    return [build(Operator.between, [lower.value, upper.value])];
  }
  const table = isDate ? BOUND_OPERATORS.date : BOUND_OPERATORS.field;
  const out: Condition[] = [];
  if (lower) out.push(build(lower.inclusive ? table.lower.closed : table.lower.open, lower.value));
  if (upper) out.push(build(upper.inclusive ? table.upper.closed : table.upper.open, upper.value));
  return out;
};

const intersectGroup = (leaves: readonly IntervalLeaf[]): Condition[] | 'contradiction' => {
  let lower: IntervalBound | null = null;
  let upper: IntervalBound | null = null;
  let allowed: Map<number, IntervalPoint> | null = null;

  for (const leaf of leaves) {
    if (leaf.lower) lower = tightenBound(lower, leaf.lower, true);
    if (leaf.upper) upper = tightenBound(upper, leaf.upper, false);
    if (leaf.exact) {
      const incoming = new Map<number, IntervalPoint>();
      for (const point of leaf.exact) {
        if (!incoming.has(point.numeric)) incoming.set(point.numeric, point.value);
      }
      if (allowed === null) {
        allowed = incoming;
      } else {
        for (const key of allowed.keys()) {
          if (!incoming.has(key)) allowed.delete(key);
        }
      }
      if (allowed.size === 0) return 'contradiction';
    }
  }

  if (allowed !== null) {
    const kept: IntervalPoint[] = [];
    for (const [numeric, point] of allowed) {
      if (lower && (lower.inclusive ? numeric < lower.numeric : numeric <= lower.numeric)) continue;
      if (upper && (upper.inclusive ? numeric > upper.numeric : numeric >= upper.numeric)) continue;
      kept.push(point);
    }
    return kept.length === 0 ? 'contradiction' : emitInterval(leaves[0], null, null, kept);
  }

  if (lower && upper) {
    if (lower.numeric > upper.numeric) return 'contradiction';
    if (lower.numeric === upper.numeric) {
      if (!lower.inclusive || !upper.inclusive) return 'contradiction';
      return emitInterval(leaves[0], null, null, [lower.value]);
    }
  }
  return emitInterval(leaves[0], lower, upper, null);
};

export const simplifyAllIntervals = (
  arms: Condition[],
  ctx: SimplifyContext,
): Condition[] | false => {
  const edits = emptyArmEdits();
  for (const { indices, items: leaves } of groupArms(arms, (arm) =>
    asIntervalLeaf(arm, ctx),
  ).values()) {
    if (leaves.length < 2) continue;
    const emitted = intersectGroup(leaves);
    if (emitted === 'contradiction') return false;
    if (
      emitted.length === indices.length &&
      emitted.every(
        (child, index) =>
          canonicalKey(child, ctx.keyCache) === canonicalKey(arms[indices[index]], ctx.keyCache),
      )
    ) {
      continue;
    }
    collapseGroup(indices, emitted, edits);
  }
  return applyArmEdits(arms, edits);
};
