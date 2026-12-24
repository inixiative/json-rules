import { fieldOf } from '@inixiative/field-map';
import {
  aggregateModeNotCompiled,
  aggregatePathUnsupported,
  unknownAggregateMode,
  windowUnsupported,
} from '../errors';
import { checkField, hasNoOperand } from '../field';
import { isJsonEntry } from '../fieldMap/entry';
import type { LensFieldMap } from '../fieldMap/types';
import { conditionTouchesBridge } from '../fieldMap/walk';
import { negate } from '../negate';
import { Operator } from '../operator';
import {
  AGGREGATE_MODES,
  EQUALITY_OPERATORS,
  type FieldKind,
  isCompiledAggregateMode,
  NEGATED_OPERATORS,
  NEGATED_RANGE_OPERATORS,
  NO_VALUE_OPERATORS,
  NUMERIC_KINDS,
} from '../operatorCatalog';
import { pathSegments } from '../scope';
import type { AggregateRule, Condition, Rule } from '../types';
import { hasPath } from '../valueSource';
import { hasWindow, isNullOverNoValues, windowRewrite } from '../window';
import { nestedScope } from './columnRef';
import { comparisonFilter } from './comparisonFilter';
import { groupMembership, groupPath } from './groupStep';
import { andWhere, matchAll, matchNothing, notLeaf, orWhere, overFetch } from './logical';
import { buildMapAwareFilter, hopArms } from './mapFilter';
import { buildCondition } from './recurse';
import type { PrismaBuildState, PrismaWhere, ToPrismaOptions } from './types';
import { nestUnderPath } from './utils';
import { settleLeaf } from './valueSource';

/** A relation aggregate with no `aggregate.field`: Prisma groups a column of the related rows. */
export const aggregateFieldRequired = (): Error =>
  new Error(
    `Prisma aggregate rules require aggregate.field to specify the numeric field on the related model.`,
  );

/** Why Prisma can't aggregate `itemField` on the related model, or null: it reads a numeric
 *  column as stored — a coerceType can't cast it. */
export const aggregateItemProblem = (
  map: LensFieldMap,
  target: string,
  itemField: string,
): string | null => {
  const [column, ...below] = pathSegments(itemField);
  const item = below.length ? undefined : fieldOf(map, target, column);
  if (!item) return `aggregate.field '${itemField}' does not exist on model '${target}'.`;
  if (
    item.kind === 'scalar' &&
    !item.isList &&
    !isJsonEntry(item) &&
    NUMERIC_KINDS.includes(item.type as FieldKind)
  )
    return null;
  const got = item.kind === 'scalar' ? item.type : item.kind;
  return `aggregate.field '${itemField}' on model '${target}' must be a numeric scalar, got '${got}${item.isList ? '[]' : ''}'.`;
};

export const buildAggregateRule = (
  rule: AggregateRule,
  options?: ToPrismaOptions,
  state?: PrismaBuildState,
): PrismaWhere => {
  if (!AGGREGATE_MODES.includes(rule.aggregate.mode))
    throw unknownAggregateMode(rule.aggregate.mode);
  // validateRule refuses it first (`unsupported_prisma_aggregate_mode`).
  if (!isCompiledAggregateMode(rule.aggregate.mode))
    throw aggregateModeNotCompiled(rule.aggregate.mode, 'toPrisma');
  if (hasPath(rule)) throw aggregatePathUnsupported(rule.path);
  if (hasWindow(rule)) {
    const rewritten = windowRewrite(rule);
    if (!rewritten) throw windowUnsupported('toPrisma');
    return buildCondition(rewritten, options, state);
  }

  if (!options?.map || !options?.model || !state) {
    throw new Error(
      `Aggregate rules require a LensFieldMap and model to generate a Prisma plan. ` +
        `Pass { map, model } options to toPrisma().`,
    );
  }

  if (!rule.aggregate.field) throw aggregateFieldRequired();

  return buildAggregateStep(
    rule,
    options as ToPrismaOptions & { map: LensFieldMap; model: string },
    state,
  );
};

const buildAggregateStep = (
  rule: AggregateRule,
  options: ToPrismaOptions & { map: LensFieldMap; model: string },
  state: PrismaBuildState,
): PrismaWhere => {
  const path = groupPath(rule.field, options.map, options.model, 'Aggregate rules');
  // A condition that crosses a bridge is unknown here: the step would aggregate every child.
  // Over-fetch and let check() decide.
  if (
    rule.condition !== undefined &&
    conditionTouchesBridge(rule.condition, options.map, path.target)
  )
    return overFetch();
  const itemField = rule.aggregate.field ?? '';
  const problem = aggregateItemProblem(options.map, path.target, itemField);
  if (problem) throw new Error(problem);

  // The comparison as check() makes it, with its operand read; nothing to compare against
  // matches nothing.
  // Built lazily so callers that resolve presence directly do not run an unused condition build.
  // Aggregate inner conditions stay step-scoped uniformly so validateRule and toPrisma agree
  // regardless of whether a runtime binding resolves to null or a number.
  const onItems = (condition: Condition) =>
    buildCondition(
      condition,
      nestedScope({ ...options, model: path.target }, options, true),
      state,
    );
  const where = () => (rule.condition === undefined ? matchAll() : onItems(rule.condition));
  const valued = () =>
    andWhere([where(), onItems({ field: itemField, operator: Operator.exists })]);
  if (NO_VALUE_OPERATORS.includes(rule.operator)) {
    return presence(rule, rule.operator === Operator.exists, valued, options);
  }

  // The Prisma rail reads every operand at compile time: nothing is left UNREAD. The items are a
  // numeric column, so a coerceType parses nothing; the number compares as is.
  const { coerceType: _parsed, ...comparison } = rule;
  const leaf = settleLeaf(options)(comparison as unknown as Record<string, unknown>, 0) as Record<
    string,
    unknown
  > | null;
  // Against null, equals / notEquals ask whether the aggregate has a number, as on a field: a sum
  // always has one, though Prisma's _sum over only NULL items is NULL.
  if (leaf !== null && leaf.value === null && EQUALITY_OPERATORS.includes(rule.operator)) {
    return presence(rule, rule.operator === Operator.notEquals, valued, options);
  }
  // Nothing to compare against: a negation holds where the aggregate has no number, as it does on
  // a NULL field; a positive comparison holds nowhere.
  if (leaf === null || hasNoOperand(leaf as unknown as Rule, leaf.value)) {
    if (NEGATED_OPERATORS.includes(rule.operator)) {
      return presence(rule, false, valued, options);
    }
    return matchNothing();
  }
  const empty = isNullOverNoValues(rule) ? null : 0;
  const holdsEmpty =
    checkField(leaf as unknown as Rule, [{}], undefined, {}, { value: empty }) === true;
  const target = (holdsEmpty ? negate(leaf as Condition) : leaf) as unknown as Rule;
  const filter = comparisonFilter(target, options);
  const compared = nestUnderPath(itemField, {
    [rule.aggregate.mode === 'sum' ? '_sum' : '_avg']: filter,
  });
  const having = NEGATED_RANGE_OPERATORS.includes(target.operator) ? notLeaf(compared) : compared;

  const membership = groupMembership(state, path, where(), having, holdsEmpty);
  return holdsEmpty ? orWhere([membership, ...hopArms(rule.field, options)]) : membership;
};

/** Whether the aggregate has a number: a sum always does (0 over nothing); an average where at
 *  least one item it reads has a value — compiled directly as `some` / `none` with no groupBy. */
const presence = (
  rule: AggregateRule,
  exists: boolean,
  valued: () => PrismaWhere,
  options: ToPrismaOptions & { map: LensFieldMap; model: string },
): PrismaWhere => {
  if (rule.aggregate.mode === 'sum') return exists ? matchAll() : matchNothing();
  const membership = buildMapAwareFilter(
    rule.field,
    { [exists ? 'some' : 'none']: valued() },
    options,
  );
  return exists ? membership : orWhere([membership, ...hopArms(rule.field, options)]);
};
