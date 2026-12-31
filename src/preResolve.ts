import { isPlainObject, omit } from 'es-toolkit';
import { bindRule, listFields } from './bindings';
import { type CheckOptions, check } from './check';
import { UsageError } from './errors';
import { asksForNullItem } from './field';
import { ArrayOperator, Operator } from './operator';
import { HOLDS_ON_ABSENT_OPERATORS } from './operatorCatalog';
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
 * What a rule still asks once part of its row is known: a test that reads only what `known` holds
 * becomes `true` or `false`, a known `{ path }` its value and a supplied `{ bind }` too, and the rest
 * is simplified. The result holds on the rest of the row exactly when the rule holds on the whole of
 * it, so it can be sent where the known part must not go. A path `known` has no value for is not
 * known yet; `null` says it is known to be empty, with all that is below it. A list is known whole.
 * Two things throw: a known field compared with a path that isn't known, as its value has no place in
 * the rule, and a whole object to be written in, which would take every field it has along.
 */
export const preResolve = (
  condition: Condition,
  known: Row,
  options: CheckOptions = {},
): Condition => {
  const isKnown = (path: string): boolean => {
    let value: unknown = known;
    for (const segment of pathSegments(path)) {
      if (!isPlainObject(value)) return true;
      value = Object.hasOwn(value, segment) ? value[segment] : undefined;
      if (value === undefined) return false;
    }
    return true;
  };
  // The row's own path a ref reads from `nesting` relations down, or null when it reads an item.
  const rowPath = (ref: string, nesting: number, bareReadsRow: boolean): string | null => {
    const scoped = parseScopeRef(ref);
    if (!scoped) return bareReadsRow || nesting === 0 ? ref : null;
    return scoped.depth === nesting + 1 ? scoped.path : null;
  };
  const isSettled = (node: ConditionNode, { nesting }: At): boolean =>
    nesting === 0 && listFields(node as Condition).every(isKnown);
  const holds = (node: ConditionNode): boolean => check(node as Condition, known, options) === true;

  const resolveLeaf = (node: ConditionNode, nesting: number): Condition => {
    const isKnownRef = (ref: string): boolean => {
      const path = rowPath(ref, nesting, true);
      return path !== null && isKnown(path);
    };
    const field = typeof node.field === 'string' ? rowPath(node.field, nesting, false) : null;
    const fieldIsKnown = field !== null && isKnown(field);
    const readKnown = (ref: string) => readOwnPath(known, rowPath(ref, nesting, true) as string);
    const failsOnAbsent =
      options.absent === 'unknown' && !HOLDS_ON_ABSENT_OPERATORS.includes(node.operator as string);
    const path = hasPath(node) ? node.path : null;
    const comparesKnown = path !== null && isKnownRef(path);
    if (failsOnAbsent && fieldIsKnown && readOwnPath(known, field) === undefined) return false;
    if (failsOnAbsent && comparesKnown && readKnown(path) === undefined) return false;

    const withValues = mapLeafSources(node, (source) => {
      if (!hasPath(source) || !isKnownRef(source.path)) return source;
      const value = readKnown(source.path) ?? null;
      if ([value].flat().some(isPlainObject))
        throw new UsageError(
          `preResolve: '${source.path}' is an object, which would be written into the rule with every field it has; compare with a field of it`,
        );
      return { ...omit(source, ['path']), value };
    });
    // A null read off a path is no value; written out, `contains` would look for a null item.
    const readsNoItem =
      comparesKnown && asksForNullItem(withValues as unknown as Rule, withValues.value);
    if (readsNoItem && node.operator !== Operator.notContains) return false;
    const filled = readsNoItem
      ? { ...omit(withValues, ['value']), operator: Operator.notExists }
      : withValues;
    if (!fieldIsKnown) return filled as Condition;
    if (isRelationNode(node))
      throw new UsageError(
        `preResolve: the list '${field}' is known and its rule reads what is not, so the rest of the row can't answer it`,
      );
    const [ref] = valueRefs(filled);
    if (ref !== undefined)
      throw new UsageError(
        `preResolve: '${field}' is known and '${ref}' is not; write the test with '${ref}' as its field`,
      );
    return holds({ ...filled, field: `$.${field}` });
  };

  const resolved = mapCondition<At>(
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
        if (!isRelationNode(node)) return resolveLeaf(node, at.nesting);
        return constantArray(node) ?? resolveLeaf(node, at.nesting);
      },
    },
    { nesting: 0, settled: false },
  );
  return simplifyCondition(resolved);
};
