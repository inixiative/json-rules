import { columnName, fieldOf, hasColumn, modelOf } from '@inixiative/field-map';
import { isPlainObject } from 'lodash-es';
import { columnCompareProblem } from '../columnCompare';
import { isPrismaRawWhereEnabled, resolveCaseInsensitive } from '../engineGlobals';
import { pastScalarError, toManyHopError } from '../errors';
import { isRelationEntry } from '../fieldMap/entry';
import { fieldShape, isJsonShape, readsText } from '../fieldMap/shape';
import type { FieldMapEntry, LensFieldMap } from '../fieldMap/types';
import {
  type MapHop,
  type MapWalkResult,
  toManyHop,
  walkFieldUnwrappingForwardFk,
  walkWith,
} from '../fieldMap/walk';
import {
  CONTAINS_OPERATORS,
  EQUALITY_OPERATORS,
  getValueShape,
  isOperatorSupportedForTarget,
  NEGATED_OPERATORS,
  RANGE_OPERATORS,
} from '../operatorCatalog';
import { parseScopeRef, pathSegments } from '../scope';
import { buildDateRule as buildSqlDateRule, readsDate } from '../toSql/date';
import { escapeIdentifier } from '../toSql/escape';
import { buildFieldRule as buildSqlFieldRule } from '../toSql/field';
import { holdsObject } from '../toSql/json';
import type { BuilderState } from '../toSql/types';
import { mapLeafSources } from '../traverse';
import type { DateRule, Rule } from '../types';
import { hasPath } from '../valueSource';
import { isNestedScope } from './columnRef';
import { orWhere, overFetch } from './logical';
import { hopArms } from './mapFilter';
import { assertNoReservedKeys, emitRawWhere } from './sentinels';
import type { PrismaWhere, RawWhereParam, RawWherePayload, ToPrismaOptions } from './types';
import { walkField } from './walk';

export type RawWhereTerminal = {
  readonly hops: readonly MapHop[];
  readonly model: string;
  readonly field: string;
  readonly anchorField: string;
};

const isMappedField = (name: string, entry: FieldMapEntry | undefined): boolean =>
  entry !== undefined &&
  entry.kind !== 'bridge' &&
  hasColumn(entry) &&
  columnName(entry, name) !== name;

const hasMappedField = (map: LensFieldMap, model: string, fieldPath: string): boolean => {
  const column = pathSegments(fieldPath)[0] ?? fieldPath;
  return isMappedField(column, fieldOf(map, model, column));
};

const isStringAnchor = (name: string, entry: FieldMapEntry): boolean =>
  entry.kind === 'scalar' &&
  entry.type === 'String' &&
  !entry.isList &&
  !isMappedField(name, entry);

const anchorForModel = (map: LensFieldMap, model: string): string | null => {
  const fields = modelOf(map, model)?.fields;
  if (!fields) return null;
  let fallback: string | null = null;
  for (const [name, entry] of Object.entries(fields)) {
    if (!isStringAnchor(name, entry)) continue;
    if ('isId' in entry && entry.isId === true) return name;
    if (fallback === null) fallback = name;
  }
  return fallback;
};

const terminalFieldOf = (walk: Extract<MapWalkResult, { kind: 'direct' | 'json-path' }>): string =>
  walk.kind === 'json-path' ? [walk.column, ...walk.jsonPath].join('.') : walk.column;

const rawWhereTerminalFromWalk = (
  walk: MapWalkResult,
  map: LensFieldMap,
): RawWhereTerminal | null => {
  if (walk.kind !== 'direct' && walk.kind !== 'json-path') return null;
  if (walk.kind === 'direct' && isRelationEntry(walk.entry)) return null;
  if (toManyHop(walk.hops)) return null;
  const field = terminalFieldOf(walk);
  if (hasMappedField(map, walk.model, field)) return null;
  const anchorField = anchorForModel(map, walk.model);
  return anchorField ? { hops: walk.hops, model: walk.model, field, anchorField } : null;
};

/** Resolve a single-model rawWhere terminal for `field` on `model` (used by `validateRule`). */
export const rawWhereTerminal = (
  field: string,
  map: LensFieldMap | undefined,
  model: string | undefined,
): RawWhereTerminal | null => {
  if (!map || !model) return null;
  const { walk } = walkFieldUnwrappingForwardFk(field, map, model);
  return walk ? rawWhereTerminalFromWalk(walk, map) : null;
};

const compileTerminal = (
  field: string,
  options: ToPrismaOptions | undefined,
): RawWhereTerminal | 'bridge' | null => {
  if (!isPrismaRawWhereEnabled(options) || !options?.map || !options?.model) return null;
  const map = options.map as LensFieldMap;
  const walk = walkField(field, options);
  if (!walk) return null;
  if (walk.kind === 'bridge') return 'bridge';
  if (walk.kind === 'past-scalar') throw pastScalarError(field, walk.column);
  const toMany = toManyHop(walk.hops);
  if (toMany) throw toManyHopError(field, toMany);
  return rawWhereTerminalFromWalk(walk, map);
};

/** Resolve a rule-local `path` reference against the same terminal model and relation-hop chain. */
export const rewriteSameModelPath = (
  ref: string,
  terminal: RawWhereTerminal,
  map: LensFieldMap,
  rootModel: string,
  nested: boolean,
): string | null => {
  const scoped = parseScopeRef(ref);
  if (scoped && scoped.depth > 1) return null;
  if (!scoped && nested) return null;
  const raw = scoped ? scoped.path : ref;

  const { walk } = walkFieldUnwrappingForwardFk(raw, map, rootModel);
  if (!walk || (walk.kind !== 'direct' && walk.kind !== 'json-path')) return null;
  if (walk.kind === 'direct' && isRelationEntry(walk.entry)) return null;
  if (
    walk.hops.length !== terminal.hops.length ||
    !terminal.hops.every((hop, i) => walk.hops[i]?.field === hop.field)
  ) {
    return null;
  }
  const field = terminalFieldOf(walk);
  return hasMappedField(map, terminal.model, field) ? null : field;
};

const hasMarker = (value: unknown, marker: string): boolean => {
  if (typeof value === 'string') return value.includes(marker);
  if (value instanceof RegExp) return value.source.includes(marker);
  if (Array.isArray(value)) return value.some((item) => hasMarker(item, marker));
  if (isPlainObject(value)) {
    return Object.entries(value as Record<string, unknown>).some(
      ([k, v]) => k.includes(marker) || hasMarker(v, marker),
    );
  }
  return false;
};

const chooseDelimiter = (seed: unknown): string => {
  let delimiter = '\0';
  while (hasMarker(seed, delimiter)) delimiter += '\0';
  return delimiter;
};

const buildRawWherePayload = (
  map: LensFieldMap,
  terminal: RawWhereTerminal,
  options: ToPrismaOptions,
  seed: unknown,
  render: (state: BuilderState) => string,
): RawWherePayload => {
  const delim = chooseDelimiter(seed);
  const selfToken = `${delim}S${delim}`;
  const quotedSelfToken = escapeIdentifier(selfToken);
  const paramPrefix = `${delim}P:`;
  const paramSuffix = delim;

  const state: BuilderState = {
    params: [],
    paramIndex: 0,
    dateConfig: { now: options.now, timeZone: options.timeZone, weekStart: options.weekStart },
    map,
    currentModel: terminal.model,
    currentAlias: selfToken,
    joinCounter: { n: 0 },
    joins: [],
    joinRegistry: new Map(),
    rawWhereParam: (index) => `${paramPrefix}${index}${paramSuffix}`,
  };

  const sql = render(state);
  if ((state.joins?.length ?? 0) > 0) {
    throw new Error(
      `toPrisma (rawWhere): refusing fragment on '${terminal.model}.${terminal.field}' that required outer JOINs`,
    );
  }

  const strings: string[] = [];
  const params: RawWhereParam[] = [];
  let cursor = 0;

  while (cursor <= sql.length) {
    const nextSelf = sql.indexOf(quotedSelfToken, cursor);
    const nextParam = sql.indexOf(paramPrefix, cursor);
    if (nextSelf === -1 && nextParam === -1) {
      strings.push(sql.slice(cursor));
      break;
    }
    if (nextSelf !== -1 && (nextParam === -1 || nextSelf < nextParam)) {
      strings.push(sql.slice(cursor, nextSelf));
      params.push({ kind: 'self' });
      cursor = nextSelf + quotedSelfToken.length;
    } else {
      const end = sql.indexOf(paramSuffix, nextParam + paramPrefix.length);
      if (end === -1) {
        throw new Error('toPrisma (rawWhere): malformed parameter placeholder in SQL fragment');
      }
      const index = Number.parseInt(sql.slice(nextParam + paramPrefix.length, end), 10);
      strings.push(sql.slice(cursor, nextParam));
      params.push({ kind: 'value', value: state.params[index] });
      cursor = end + paramSuffix.length;
    }
  }

  return { v: 1, strings, params, anchorField: terminal.anchorField };
};

const wrapHops = (
  hops: readonly MapHop[],
  leaf: PrismaWhere,
  field: string,
  keepAbsentHops: boolean,
  options: ToPrismaOptions,
): PrismaWhere => {
  if (hops.length === 0) return leaf;
  const nested = hops.reduceRight<PrismaWhere>(
    (inner, hop) => ({ [hop.field]: { is: inner } }),
    leaf,
  );
  return keepAbsentHops ? orWhere([nested, ...hopArms(field, options)]) : nested;
};

const compileRawWhereLeaf = <R extends Rule | DateRule>(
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
    // Non-value slots (numeric field `offset.path` and date rolling-unit magnitudes) reject Json paths.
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

  assertNoReservedKeys(rule.value);
  assertNoReservedKeys(rule.offset);

  const payload = buildRawWherePayload(map, terminal, options, localRule, (state) =>
    render(localRule, state),
  );
  const leaf = emitRawWhere(payload);
  return wrapHops(terminal.hops, leaf, rule.field, keepAbsentHops, options);
};

/** Compile a single-model field rule leaf to `{ __rawWhere }` when PostgreSQL rawWhere is enabled. */
export const tryRawWhereFieldRule = (rule: Rule, options?: ToPrismaOptions): PrismaWhere | null => {
  // Behind an optional to-one hop, absent hops make both sides of a same-hop column comparison
  // NULL: `equals` holds (null === null), `notEquals` does not (null !== null is false).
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

// --- Validation contract helpers (shared with `src/validate.ts` so validation agrees with compile) ---

export const canRawWhereOffsetPath = (
  ref: string,
  terminal: RawWhereTerminal | null,
  map: LensFieldMap | undefined,
  rootModel: string | undefined,
  nested: boolean,
  rejectTextLhs = false,
): boolean => {
  if (!terminal || !map || !rootModel) return false;
  if (rejectTextLhs && fieldShape(walkWith(terminal.field, map, terminal.model)) === 'text') {
    return false;
  }
  const col = rewriteSameModelPath(ref, terminal, map, rootModel, nested);
  if (col === null) return false;
  return !isJsonShape(fieldShape(walkWith(col, map, terminal.model)));
};

export const canRawWhereDateField = (
  terminal: RawWhereTerminal | null,
  map: LensFieldMap | undefined,
): boolean =>
  terminal !== null &&
  map !== undefined &&
  readsDate(fieldShape(walkWith(terminal.field, map, terminal.model)));

export const canRawWhereFieldColumnCompare = (
  rule: Record<string, unknown>,
  terminal: RawWhereTerminal | null,
  map: LensFieldMap | undefined,
  rootModel: string | undefined,
  nested: boolean,
): boolean => {
  if (!terminal || !map || !rootModel || typeof rule.path !== 'string') return false;
  const operator = rule.operator as string;
  if (!isOperatorSupportedForTarget(operator, 'field', 'toSql')) return false;
  if (RANGE_OPERATORS.includes(operator)) return false;

  const rawWhereRhs = rewriteSameModelPath(rule.path, terminal, map, rootModel, nested);
  if (rawWhereRhs === null) return false;

  const lhsWalk = walkWith(terminal.field, map, terminal.model);
  const rhsWalk = walkWith(rawWhereRhs, map, terminal.model);
  const lhsShape = fieldShape(lhsWalk);
  const rhsShape = fieldShape(rhsWalk);
  if (isJsonShape(lhsShape) || isJsonShape(rhsShape)) return false;

  const lhsEntry = lhsWalk?.kind === 'direct' ? lhsWalk.entry : undefined;
  const rhsEntry = rhsWalk?.kind === 'direct' ? rhsWalk.entry : undefined;
  if (columnCompareProblem(lhsEntry, rhsEntry, operator) !== null) return false;
  if (rule.offset !== undefined && lhsShape === 'text') return false;

  const valueShape = getValueShape(operator, 'field');
  if (['array', 'pattern', 'string'].includes(valueShape)) {
    return (
      lhsEntry?.isList === true &&
      lhsEntry.type === 'String' &&
      CONTAINS_OPERATORS.includes(operator) &&
      readsText(rhsShape)
    );
  }
  return true;
};

export const canRawWhereDateColumnCompare = (
  rule: Record<string, unknown>,
  terminal: RawWhereTerminal | null,
  map: LensFieldMap | undefined,
  rootModel: string | undefined,
  nested: boolean,
): boolean => {
  if (!terminal || !map || !rootModel || typeof rule.path !== 'string') return false;
  const rawWhereRhs = rewriteSameModelPath(rule.path, terminal, map, rootModel, nested);
  if (rawWhereRhs === null) return false;
  return (
    readsDate(fieldShape(walkWith(terminal.field, map, terminal.model))) &&
    readsDate(fieldShape(walkWith(rawWhereRhs, map, terminal.model)))
  );
};

export const canRawWhereLiteral = (
  rule: Record<string, unknown>,
  terminal: RawWhereTerminal | null,
  map: LensFieldMap | undefined,
): boolean => {
  if (!terminal || !map) return false;
  const shape = fieldShape(walkWith(terminal.field, map, terminal.model));
  if (
    isJsonShape(shape) &&
    resolveCaseInsensitive(rule.caseInsensitive as boolean | undefined) &&
    Array.isArray(rule.value) &&
    holdsObject(rule.value)
  ) {
    return false;
  }
  return true;
};
