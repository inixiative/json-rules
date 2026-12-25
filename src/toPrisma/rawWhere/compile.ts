import { fieldShape, isJsonShape } from '../../fieldMap/shape';
import type { LensFieldMap } from '../../fieldMap/types';
import { type MapHop, walkWith } from '../../fieldMap/walk';
import { EQUALITY_OPERATORS, holdsForEmpty, NEGATED_OPERATORS } from '../../operatorCatalog';
import { buildArrayRule as buildSqlArrayRule } from '../../toSql/array';
import { buildDateRule as buildSqlDateRule } from '../../toSql/date';
import { buildFieldRule as buildSqlFieldRule } from '../../toSql/field';
import type { BuilderState } from '../../toSql/types';
import { mapLeafSources } from '../../traverse';
import type { ArrayRule, DateRule, Rule } from '../../types';
import { hasPath } from '../../valueSource';
import { isNestedScope } from '../columnRef';
import { orWhere, overFetch } from '../logical';
import { hopArms } from '../mapFilter';
import { assertNoReservedKeys, emitRawWhere } from '../sentinels';
import type { PrismaWhere, ToPrismaOptions } from '../types';
import { nestUnderPath } from '../utils';
import { buildRawWherePayload } from './payload';
import { compileTerminal, rewriteSameModelPath } from './terminal';

const wrapHops = (
  hops: readonly MapHop[],
  leaf: PrismaWhere,
  field: string,
  keepAbsentHops: boolean,
  options: ToPrismaOptions,
): PrismaWhere => {
  const nested = nestUnderPath(
    hops.flatMap((hop) => [hop.field, 'is']),
    leaf,
  );
  return keepAbsentHops ? orWhere([nested, ...hopArms(field, options)]) : nested;
};

const compileRawWhereLeaf = <R extends Rule | DateRule | (ArrayRule & { field: string })>(
  rule: R,
  options: ToPrismaOptions | undefined,
  keepAbsentHops: boolean,
  render: (local: R, state: BuilderState) => string,
): PrismaWhere | null => {
  const terminal = compileTerminal(rule.field, options);
  if (terminal === 'bridge') return overFetch();
  if (!terminal || !options?.map || !options?.model) return null;

  const map = options.map as LensFieldMap;
  const nested = isNestedScope(options);
  const rootModel = options.model;

  let pathsValid = true;
  const localRule = mapLeafSources({ ...rule, field: terminal.field }, (source, role) => {
    if (!hasPath(source)) return source;
    const rewritten = rewriteSameModelPath(source.path, terminal, map, rootModel, nested);
    // why: non-value slots (numeric field `offset.path` and date rolling-unit magnitudes) reject Json paths.
    if (
      rewritten === null ||
      (role !== 'value' && isJsonShape(fieldShape(walkWith(rewritten, map, terminal.model))))
    ) {
      pathsValid = false;
      return source;
    }
    return { ...source, path: rewritten };
  }) as R;
  if (!pathsValid) return null;

  assertNoReservedKeys(rule);

  const payload = buildRawWherePayload(map, terminal, options, localRule, (state) =>
    render(localRule, state),
  );
  const leaf = emitRawWhere(payload);
  return wrapHops(terminal.hops, leaf, rule.field, keepAbsentHops, options);
};

/** Compile a single-model field rule leaf to `{ __rawWhere }` when PostgreSQL rawWhere is enabled. */
export const tryRawWhereFieldRule = (rule: Rule, options?: ToPrismaOptions): PrismaWhere | null => {
  // why: behind an optional to-one hop, absent hops make both sides of a same-hop column comparison
  // NULL, so `equals` holds (null === null) while `notEquals` does not.
  const keepAbsentHops =
    hasPath(rule) && rule.offset === undefined && EQUALITY_OPERATORS.includes(rule.operator)
      ? rule.operator === 'equals'
      : NEGATED_OPERATORS.includes(rule.operator);
  return compileRawWhereLeaf(rule, options, keepAbsentHops, buildSqlFieldRule);
};

/** Compile a single-model date rule leaf to `{ __rawWhere }` when PostgreSQL rawWhere is enabled. */
export const tryRawWhereDateRule = (
  rule: DateRule,
  options?: ToPrismaOptions,
): PrismaWhere | null =>
  compileRawWhereLeaf(
    rule,
    options,
    NEGATED_OPERATORS.includes(rule.dateOperator),
    buildSqlDateRule,
  );

/** Compile a condition on the items of a list column or a Json array to `{ __rawWhere }` when
 *  PostgreSQL rawWhere is enabled. An absent hop reads as no items. */
export const tryRawWhereArrayRule = (
  rule: ArrayRule & { field: string },
  options?: ToPrismaOptions,
): PrismaWhere | null => compileRawWhereLeaf(rule, options, holdsForEmpty(rule), buildSqlArrayRule);
