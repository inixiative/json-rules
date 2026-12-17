import {
  conditionRequired,
  fieldlessArrayError,
  noCompiledForm,
  unknownOperator,
  windowUnsupported,
} from '../errors';
import { type FieldShape, fieldShape } from '../fieldMap/shape';
import type { LensFieldMap } from '../fieldMap/types';
import { conditionTouchesBridge, type MapWalkResult, toManyHop, walkWith } from '../fieldMap/walk';
import { arrayFitViolation } from '../lens/fieldFit';
import { negate } from '../negate';
import { ArrayOperator } from '../operator';
import {
  ARRAY_COUNT_OPERATORS,
  ARRAY_MONOTONE_OPERATORS,
  countPresenceOperator,
} from '../operatorCatalog';
import type { ArrayRule } from '../types';
import { hasWindow, windowRewrite } from '../window';
import { nestedScope } from './columnRef';
import { buildCountStep } from './countStep';
import { buildMapAwareFilter, emptinessWhere, hopArms } from './field';
import { andWhere, matchAll, matchNothing, orWhere, overFetch } from './logical';
import { buildCondition } from './recurse';
import type { PrismaBuildState, PrismaWhere, ToPrismaOptions } from './types';
import { settleLeaf } from './valueSource';

/** A rule over an array, which check() reads as empty when a to-one relation on its path is
 *  absent: where the rule holds for an empty array, so does the row with no such relation. */
export const buildArrayRule = (
  rule: ArrayRule,
  options?: ToPrismaOptions,
  state?: PrismaBuildState,
): PrismaWhere => {
  const walk = rule.field
    ? walkWith(rule.field, options?.map as LensFieldMap | undefined, options?.model)
    : undefined;
  const where = compileArrayRule(rule, options, state, walk);
  // An array held in a column carries its own absent arms (see emptinessWhere).
  const shape = fieldShape(walk);
  return rule.field && holdsForEmpty(rule) && !isValueArrayShape(shape)
    ? orWhere([where, ...hopArms(rule.field, options, walk)])
    : where;
};

/** Whether an array rule holds over an empty array. */
export const holdsForEmpty = (rule: ArrayRule): boolean => {
  switch (rule.arrayOperator) {
    case ArrayOperator.all:
    case ArrayOperator.none:
    case ArrayOperator.empty:
      return true;
    case ArrayOperator.any:
    case ArrayOperator.notEmpty:
      return false;
    case ArrayOperator.atMost:
      return typeof rule.count === 'number' && rule.count >= 0;
    case ArrayOperator.atLeast:
      return typeof rule.count === 'number' && rule.count <= 0;
    case ArrayOperator.exactly:
      return rule.count === 0;
    default:
      return false;
  }
};

const countPresence = (rule: ArrayRule): ArrayRule | null => {
  const operator = countPresenceOperator(rule);
  if (!operator) return null;
  const { count: _count, ...rest } = rule;
  return { ...rest, arrayOperator: operator } as ArrayRule;
};

const compileArrayRule = (
  rule: ArrayRule,
  options?: ToPrismaOptions,
  state?: PrismaBuildState,
  walk?: MapWalkResult,
): PrismaWhere => {
  if (hasWindow(rule)) {
    const rewritten = windowRewrite(rule);
    if (!rewritten) throw windowUnsupported('toPrisma');
    return buildCondition(rewritten, options, state);
  }

  // A condition that crosses a bridge is unknown here: unless a broader condition only widens the
  // rule, over-fetch every parent and let check() decide.
  if (
    rule.condition !== undefined &&
    !ARRAY_MONOTONE_OPERATORS.includes(rule.arrayOperator) &&
    conditionTouchesBridge(
      rule.condition,
      options?.map as LensFieldMap | undefined,
      childOptionsFor(rule, options, walk)?.model,
    )
  )
    return overFetch();

  refuseArrayOverSingleValue(rule, walk);

  const presence = countPresence(rule);
  if (presence) return compileArrayRule(presence, options, state, walk);

  // Count operators generate a full WHERE clause (step ref) — skip the nested-filter wrapper
  if (ARRAY_COUNT_OPERATORS.includes(rule.arrayOperator)) {
    if (options?.map && options?.model && state) {
      return buildCountStep(
        rule,
        options as ToPrismaOptions & { map: LensFieldMap; model: string },
        state,
      );
    }
    throw new Error(
      `ArrayOperator '${rule.arrayOperator}' requires a LensFieldMap and model to generate a multi-step plan. ` +
        `Pass { map, model } options to toPrisma(). Without them, use prisma.$queryRaw for count-based relation filtering.`,
    );
  }

  if (!rule.field) {
    throw fieldlessArrayError('toPrisma');
  }
  const { field } = rule;
  const shape = fieldShape(walk);
  if (isValueArrayShape(shape)) return buildValueArrayRule(rule, field, shape, options, walk);
  const where = buildMapAwareFilter(
    field,
    buildArrayLeafFilter(rule, options, state, walk),
    options,
    walk,
  );
  const constant = constantArrayRule(rule);
  return constant === null ? where : constant ? matchAll() : matchNothing();
};

/** A declared field that is not a list: a scalar column or a to-one relation, which check()
 *  refuses to iterate. A path through a to-many relation is left to buildMapAwareFilter's own
 *  refusal, which names the relation. */
const refuseArrayOverSingleValue = (rule: ArrayRule, walk: MapWalkResult | undefined): void => {
  if (!rule.field || !walk || walk.kind !== 'direct' || toManyHop(walk.hops)) return;
  const misfit = arrayFitViolation(rule.field, rule.arrayOperator, walk.entry);
  if (misfit) throw new Error(`toPrisma: ${misfit.message}`);
};

/** What a relation rule with a constant condition holds on every row, or null when it still
 *  depends on the relation's rows: `any: false` holds nowhere, `none: false` and `all: true`
 *  everywhere. Folded after the relation filter is built, so every refusal on the path still
 *  runs; `all: false`, `any: true` and `none: true` read whether there are rows. */
const constantArrayRule = (rule: ArrayRule): boolean | null => {
  if (rule.arrayOperator === ArrayOperator.any && rule.condition === false) return false;
  if (rule.arrayOperator === ArrayOperator.none && rule.condition === false) return true;
  if (rule.arrayOperator === ArrayOperator.all && rule.condition === true) return true;
  return null;
};

const isValueArrayShape = (shape: FieldShape): boolean =>
  shape === 'list' || shape === 'json' || shape === 'json-path';

/** An array held in a column — a scalar list or a Json array. An absent or NULL one is empty,
 *  as in check(); Prisma has no filter over its elements. */
const buildValueArrayRule = (
  rule: ArrayRule,
  field: string,
  shape: FieldShape,
  options?: ToPrismaOptions,
  walk?: MapWalkResult,
): PrismaWhere => {
  switch (rule.arrayOperator) {
    case ArrayOperator.empty:
      return emptinessWhere(field, shape, true, false, options, walk);
    case ArrayOperator.notEmpty: {
      const notEmpty = emptinessWhere(field, shape, false, false, options, walk);
      if (shape === 'list') return notEmpty;
      // A Json value that isn't an array reads as empty, as on SQL: `array_contains: []` holds on
      // an array only. Prisma has no filter for "not an array", so `empty` can't take them in.
      return andWhere([
        notEmpty,
        buildMapAwareFilter(field, { array_contains: [] }, options, walk),
      ]);
    }
    default:
      throw noCompiledForm(
        'toPrisma',
        `'${rule.arrayOperator}' over the ${shape === 'list' ? 'list' : 'Json array'} '${field}'`,
        shape === 'list' ? "test a list's membership with 'contains'" : undefined,
      );
  }
};

const childOptionsFor = (
  rule: ArrayRule,
  options?: ToPrismaOptions,
  walk?: MapWalkResult,
): ToPrismaOptions | undefined => {
  if (!options?.map || !options?.model || !rule.field)
    return options && nestedScope({ ...options });
  const target = walk?.kind === 'direct' && walk.entry.kind === 'object' ? walk.entry.type : null;
  return nestedScope(target ? { ...options, model: target } : { ...options });
};

const buildArrayLeafFilter = (
  rule: ArrayRule,
  options?: ToPrismaOptions,
  state?: PrismaBuildState,
  walk?: MapWalkResult,
): unknown => {
  // Inner condition runs against the relation target model, not the parent.
  // Without this, JSON-path and bridge detection misfire inside some/every/none.
  const childOptions = childOptionsFor(rule, options, walk);
  switch (rule.arrayOperator) {
    // Prisma's `every` passes a child whose condition is NULL (a NULL field), which check()
    // fails: no child in the exact complement instead.
    case ArrayOperator.all:
      if (rule.condition === undefined) throw conditionRequired(rule.arrayOperator);
      return {
        none: buildCondition(negate(rule.condition, settleLeaf(childOptions)), childOptions, state),
      };

    case ArrayOperator.any:
      if (rule.condition === undefined) throw conditionRequired(rule.arrayOperator);
      return { some: buildCondition(rule.condition, childOptions, state) };

    case ArrayOperator.none:
      if (rule.condition === undefined) throw conditionRequired(rule.arrayOperator);
      return { none: buildCondition(rule.condition, childOptions, state) };

    case ArrayOperator.empty:
      return { none: {} };

    case ArrayOperator.notEmpty:
      return { some: {} };

    default:
      throw unknownOperator((rule as ArrayRule).arrayOperator, 'array');
  }
};
