import { omit } from 'es-toolkit';
import { bindRule, listFields } from './bindings';
import { type CheckOptions, check } from './check';
import { UsageError } from './errors';
import { asksForNullItem } from './field';
import { ArrayOperator, Operator } from './operator';
import { HOLDS_ON_ABSENT_OPERATORS, MIRRORED_OPERATORS } from './operatorCatalog';
import { parseScopeRef, pathSegments, readOwnPath } from './scope';
import { simplifyCondition } from './simplify';
import {
  type ConditionNode,
  isLogicalNode,
  isRelationNode,
  mapCondition,
  mapLeafSources,
  valueRefs,
} from './traverse';
import type { Condition, Row, Rule } from './types';
import { hasPath } from './valueSource';

/** check()'s options, and the paths of the row whose values nobody has yet. */
export type ReflectConditionOptions = CheckOptions & { unknown: readonly string[] };

// `nesting`: how many relations down the node sits. `settled`: it is inside a node that reads
// nothing unknown, which is checked whole.
type At = { nesting: number; settled: boolean };

// What each array operator is over any list at all, once its condition is a constant.
const constantArray = (node: ConditionNode): boolean | null => {
  const condition = simplifyCondition(node.condition as Condition);
  if (condition === false && node.arrayOperator === ArrayOperator.any) return false;
  if (condition === false && node.arrayOperator === ArrayOperator.none) return true;
  if (condition === true && node.arrayOperator === ArrayOperator.all) return true;
  return null;
};

/**
 * What a rule still asks once part of its row is known: a test that reads nothing `unknown` becomes
 * `true` or `false`, a known `{ path }` its value and a supplied `{ bind }` too, and the rest is
 * simplified. The result holds on the unknown part exactly when the rule holds on the whole row, so
 * it can be sent where the known part must not go. `unknown` names paths of the row (`status`,
 * `meta.size`), what is below them included; any other path is known, and one `known` doesn't carry
 * reads as `check()` reads it. A known value compared with an unknown one is turned round
 * (`limit greaterThan <path>` → `<path> lessThan 5`); where that can't be done it throws.
 */
export const reflectCondition = (
  condition: Condition,
  known: Row,
  { unknown, ...options }: ReflectConditionOptions,
): Condition => {
  const unknownSegments = unknown.map(pathSegments);
  const isUnknown = (path: string): boolean => {
    const segments = pathSegments(path);
    return unknownSegments.some((each) =>
      (each.length < segments.length ? each : segments).every((_, i) => each[i] === segments[i]),
    );
  };
  // The row's own path a ref reads from `nesting` relations down, or null when it reads an item.
  const rowPath = (ref: string, nesting: number, bareReadsRow: boolean): string | null => {
    const scoped = parseScopeRef(ref);
    if (!scoped) return bareReadsRow || nesting === 0 ? ref : null;
    return scoped.depth === nesting + 1 ? scoped.path : null;
  };
  const isSettled = (node: ConditionNode, { nesting }: At): boolean =>
    nesting === 0 && !listFields(node as Condition).some(isUnknown);
  const holds = (node: ConditionNode): boolean => check(node as Condition, known, options) === true;

  const turnRound = (node: ConditionNode, field: string, nesting: number): Condition => {
    const [ref] = valueRefs(node);
    const operator = MIRRORED_OPERATORS[node.operator as string];
    if (operator === undefined || node.offset !== undefined)
      throw new UsageError(
        `reflectCondition: '${field}' is known and '${ref}' is not; write the test with '${ref}' as its field`,
      );
    const value = readOwnPath(known, field) ?? null;
    return {
      ...omit(node, ['path']),
      field: nesting === 0 || parseScopeRef(ref) ? ref : `${'$'.repeat(nesting + 1)}.${ref}`,
      operator,
      value,
      // A Date on the left compares as a DateTime; on the right only `coerceType` says so.
      ...(value instanceof Date && { coerceType: node.coerceType ?? 'DateTime' }),
    } as Condition;
  };

  const reflectLeaf = (node: ConditionNode, nesting: number): Condition => {
    const isKnownRef = (ref: string): boolean => {
      const path = rowPath(ref, nesting, true);
      return path !== null && !isUnknown(path);
    };
    const field = typeof node.field === 'string' ? rowPath(node.field, nesting, false) : null;
    const fieldIsKnown = field !== null && !isUnknown(field);
    const readKnown = (ref: string) => readOwnPath(known, rowPath(ref, nesting, true) as string);
    const failsOnAbsent =
      options.absent === 'unknown' && !HOLDS_ON_ABSENT_OPERATORS.includes(node.operator as string);
    const path = hasPath(node) ? node.path : null;
    const comparesKnown = path !== null && isKnownRef(path);
    if (failsOnAbsent && fieldIsKnown && readOwnPath(known, field) === undefined) return false;
    if (failsOnAbsent && comparesKnown && readKnown(path) === undefined) return false;

    const withValues = mapLeafSources(node, (source) =>
      hasPath(source) && isKnownRef(source.path)
        ? { ...omit(source, ['path']), value: readKnown(source.path) ?? null }
        : source,
    );
    // A null read off a path is no value; written out, `contains` would look for a null item.
    const readsNoItem =
      comparesKnown && asksForNullItem(withValues as unknown as Rule, withValues.value);
    if (readsNoItem && node.operator !== Operator.notContains) return false;
    const filled = readsNoItem
      ? { ...omit(withValues, ['value']), operator: Operator.notExists }
      : withValues;
    if (fieldIsKnown && isRelationNode(node))
      throw new UsageError(
        `reflectCondition: the list '${field}' is known and its rule reads what is not, so the unknown part alone can't answer it`,
      );
    if (fieldIsKnown)
      return valueRefs(filled).length > 0
        ? turnRound(filled, field, nesting)
        : holds({ ...filled, field: `$.${field}` });
    return filled as Condition;
  };

  const reflected = mapCondition<At>(
    bindRule(condition, options.bindings ?? {}),
    {
      // The branch a known test rules out is not read, as check() doesn't.
      rewrite: (node, at) => {
        const test = node.if as ConditionNode | boolean | undefined;
        if (at.settled || typeof test !== 'object' || !isSettled(test, at)) return node;
        const holding = holds(test);
        return { ...node, if: holding, [holding ? 'else' : 'then']: true };
      },
      arms: (node, at) => ({ ...at, settled: at.settled || isSettled(node, at) }),
      below: (node, at) =>
        at.settled || isSettled(node, at) ? false : { ...at, nesting: at.nesting + 1 },
      after: (node, at) => {
        if (at.settled) return node as Condition;
        if (isSettled(node, at)) return holds(node);
        if (isLogicalNode(node)) {
          // An `error` keeps a group whole through simplifyCondition; a decided one says nothing.
          const outcome =
            node.error === undefined ? node : simplifyCondition(omit(node, ['error']) as Condition);
          return typeof outcome === 'boolean' ? outcome : (node as Condition);
        }
        if (!isRelationNode(node)) return reflectLeaf(node, at.nesting);
        return constantArray(node) ?? reflectLeaf(node, at.nesting);
      },
    },
    { nesting: 0, settled: false },
  );
  return simplifyCondition(reflected);
};
