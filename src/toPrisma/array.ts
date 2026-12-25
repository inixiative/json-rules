import {
  conditionRequired,
  fieldlessArrayError,
  noCompiledForm,
  unknownOperator,
  windowUnsupported,
} from '../errors';
import { type FieldShape, fieldShape, isJsonShape } from '../fieldMap/shape';
import type { LensFieldMap } from '../fieldMap/types';
import { conditionTouchesBridge, toManyHop } from '../fieldMap/walk';
import { arrayFitViolation } from '../lens/fieldFit';
import { negate } from '../negate';
import { ArrayOperator } from '../operator';
import {
  ARRAY_COUNT_OPERATORS,
  ARRAY_MONOTONE_OPERATORS,
  countPresenceOperator,
  holdsForEmpty,
} from '../operatorCatalog';
import type { ArrayRule } from '../types';
import { hasWindow, windowRewrite } from '../window';
import { nestedScope } from './columnRef';
import { buildCountStep } from './countStep';
import { emptinessWhere } from './emptiness';
import { andWhere, matchAll, matchNothing, orWhere, overFetch } from './logical';
import { buildMapAwareFilter, hopArms } from './mapFilter';
import { tryRawWhereArrayRule } from './rawWhere/compile';
import { buildCondition } from './recurse';
import type { PrismaBuildState, PrismaWhere, ToPrismaOptions } from './types';
import { settleLeaf } from './valueSource';
import { walkField } from './walk';

/** A rule over an array, which check() reads as empty when a to-one relation on its path is
 *  absent: where the rule holds for an empty array, so does the row with no such relation. */
export const buildArrayRule = (
  rule: ArrayRule,
  options?: ToPrismaOptions,
  state?: PrismaBuildState,
): PrismaWhere => {
  const where = compileArrayRule(rule, options, state);
  // An array held in a column carries its own absent arms (see emptinessWhere).
  const shape = fieldShape(rule.field ? walkField(rule.field, options) : undefined);
  if (rule.field && holdsForEmpty(rule) && !isValueArrayShape(shape)) {
    return orWhere([where, ...hopArms(rule.field, options)]);
  }
  return where;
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
): PrismaWhere => {
  const shape = fieldShape(rule.field ? walkField(rule.field, options) : undefined);
  if (hasWindow(rule)) {
    const rewritten = isValueArrayShape(shape) ? null : windowRewrite(rule);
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
      childOptionsFor(rule, options)?.model,
    )
  )
    return overFetch();

  refuseArrayOverSingleValue(rule, options);

  if (rule.field && isValueArrayShape(shape))
    return buildValueArrayRule({ ...rule, field: rule.field }, shape, options);

  const presence = countPresence(rule);
  if (presence) return compileArrayRule(presence, options, state);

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
  const where = buildMapAwareFilter(field, buildArrayLeafFilter(rule, options, state), options);
  const constant = constantArrayRule(rule);
  if (constant === null) return where;
  return constant ? matchAll() : matchNothing();
};

/** A declared field that is not a list: a scalar column or a to-one relation, which check()
 *  refuses to iterate. A path through a to-many relation is left to buildMapAwareFilter's own
 *  refusal, which names the relation. */
const refuseArrayOverSingleValue = (rule: ArrayRule, options?: ToPrismaOptions): void => {
  if (!rule.field) return;
  const walk = walkField(rule.field, options);
  if (walk?.kind !== 'direct' || toManyHop(walk.hops)) return;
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

const isValueArrayShape = (shape: FieldShape): boolean => shape === 'list' || isJsonShape(shape);

/** An array held in a column — a scalar list or a Json array. An absent or NULL one is empty,
 *  as in check(); Prisma has no filter over its elements, which take rawWhere. */
const buildValueArrayRule = (
  rule: ArrayRule & { field: string },
  shape: FieldShape,
  options?: ToPrismaOptions,
): PrismaWhere => {
  const { field } = rule;
  switch (rule.arrayOperator) {
    case ArrayOperator.empty:
      return emptinessWhere(field, shape, { empty: true, emptyString: false }, options);
    case ArrayOperator.notEmpty: {
      const notEmpty = emptinessWhere(field, shape, { empty: false, emptyString: false }, options);
      if (shape === 'list') return notEmpty;
      // A Json value that isn't an array reads as empty, as on SQL: `array_contains: []` holds on
      // an array only. Prisma has no filter for "not an array", so `empty` can't take them in.
      return andWhere([notEmpty, buildMapAwareFilter(field, { array_contains: [] }, options)]);
    }
    default: {
      const raw = tryRawWhereArrayRule(rule, options);
      if (raw) return raw;
      const kind = shape === 'list' ? 'list' : 'Json array';
      const hint = shape === 'list' ? "test a list's membership with 'contains'" : undefined;
      throw noCompiledForm('toPrisma', `'${rule.arrayOperator}' over the ${kind} '${field}'`, hint);
    }
  }
};

const childOptionsFor = (
  rule: ArrayRule,
  options?: ToPrismaOptions,
): ToPrismaOptions | undefined => {
  if (!options?.map || !options?.model || !rule.field) {
    return options && nestedScope({ ...options }, options);
  }
  const walk = walkField(rule.field, options);
  const nextOptions =
    walk?.kind === 'direct' && walk.entry.kind === 'object'
      ? { ...options, model: walk.entry.type }
      : { ...options };
  return nestedScope(nextOptions, options);
};

const buildArrayLeafFilter = (
  rule: ArrayRule,
  options?: ToPrismaOptions,
  state?: PrismaBuildState,
): unknown => {
  // Inner condition runs against the relation target model, not the parent.
  // Without this, JSON-path and bridge detection misfire inside some/every/none.
  const childOptions = childOptionsFor(rule, options);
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
