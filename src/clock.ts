import { castArray, isPlainObject } from 'lodash-es';
import { edgePeriod, isDateExpr, isEdgeExpr, namedPeriod, rollingShift } from './dateExpr';
import { finestUnitSetting } from './engineGlobals';
import {
  CLOCK_UNITS,
  type ClockUnit,
  isPeriodUnit,
  isRelativeUnit,
  PERIOD_CLOCK_UNITS,
  RELATIVE_UNITS,
} from './operatorCatalog';
import { visitCondition } from './traverse';
import type { Condition, DateExpr, PeriodExpr } from './types';

// The clock units one date expression reads: a rolling one each unit it names, a period or an
// edge its period's unit. An unknown unit reads nothing here; validateRule reports it.
const exprClockUnits = (expr: DateExpr<unknown>): ClockUnit[] => {
  const rolling = rollingShift(expr);
  if (rolling)
    return isPlainObject(rolling[0])
      ? Object.keys(rolling[0]).flatMap((unit) =>
          isRelativeUnit(unit) ? [RELATIVE_UNITS[unit].clock] : [],
        )
      : [];
  const period = isEdgeExpr(expr) ? edgePeriod(expr) : expr;
  if (!isPlainObject(period)) return [];
  const unit = namedPeriod(period as PeriodExpr);
  return isPeriodUnit(unit) ? [PERIOD_CLOCK_UNITS[unit]] : [];
};

// Every unit a comparison names: its relative dates (a range's ends included) and its offset.
const comparisonUnits = (value: unknown, offset: unknown): ClockUnit[] =>
  [...castArray(value), offset].filter(isDateExpr).flatMap(exprClockUnits);

// A comparison reads the clock when its value, or an end of its range, is a relative date.
const readsClock = (value: unknown): boolean => castArray(value).some(isDateExpr);

const rank = (unit: ClockUnit): number => CLOCK_UNITS.indexOf(unit);

export const finestClockUnit = (units: readonly (ClockUnit | null)[]): ClockUnit | null => {
  let finest: number | null = null;
  for (const unit of units) {
    if (unit === null) continue;
    const r = rank(unit);
    if (finest === null || r < finest) finest = r;
  }
  return finest === null ? null : CLOCK_UNITS[finest];
};

// The engine's floor, set singular or plural, as the one clock unit it names.
const clockFloor = (): ClockUnit => {
  const floor = finestUnitSetting();
  return isRelativeUnit(floor) ? RELATIVE_UNITS[floor].clock : floor;
};

/** The problem message when any unit a date comparison names, in its value or its offset as
 *  read, is finer than the engine's `jsonRules.clock.finestUnit`; null when none is. */
export const clockFloorProblem = (value: unknown, offset?: unknown): string | null => {
  const units = comparisonUnits(value, offset);
  if (units.length === 0) return null;
  const floor = clockFloor();
  const finer = units.find((unit) => rank(unit) < rank(floor));
  return finer
    ? `'${finer}' is finer than the engine's jsonRules.clock.finestUnit '${floor}'`
    : null;
};

/** Enforce `jsonRules.clock.finestUnit` on a date comparison's value and optional offset. */
export const assertWithinClockFloor = (value: unknown, offset?: unknown): void => {
  const problem = clockFloorProblem(value, offset);
  if (problem) throw new Error(problem);
};

/** A date rule's offset as written: a bound or row-read one is not known until evaluation. */
export const writtenOffset = (offset: unknown): unknown =>
  isPlainObject(offset) ? (offset as { value?: unknown }).value : undefined;

/** Clock units a value (and optional written offset) reads; enforces `jsonRules.clock.finestUnit`. */
export const clockUnitsOf = (value: unknown, offset?: unknown): ClockUnit[] => {
  assertWithinClockFloor(value, offset);
  return readsClock(value) ? comparisonUnits(value, offset) : [];
};

/**
 * The finest clock unit a rule's answer can change by while its data stays the same: the smallest
 * unit any relative date in the tree names, or the offset moving one (`{ ago: { hours: 2 } }` →
 * `hour`, `{ this: 'week' }` → `week`), at any depth. Null when the rule reads no clock: absolute
 * dates, column compares and their offsets, weekday lists. A bound value (`{ bind }`) is read as
 * written, not as what a binding may supply. Throws when any unit the rule names, offsets
 * included, is finer than the engine's `jsonRules.clock.finestUnit`, as evaluating the rule does.
 */
export const clockUnit = (condition: Condition): ClockUnit | null => {
  const units: ClockUnit[] = [];
  visitCondition(condition, (node) => {
    if (!('dateOperator' in node)) return;
    units.push(...clockUnitsOf(node.value, writtenOffset(node.offset)));
  });
  return finestClockUnit(units);
};
