import { resolveDateConfig } from '../date';
import type { ResolvedDateConfig } from '../dateExpr';
import { noCompiledForm } from '../errors';
import { fieldShape, isJsonShape, isListShape, isNullItemTest } from '../fieldMap/shape';
import { type Settle, settleWith } from '../negate';
import { ORDERED_OPERATORS } from '../operatorCatalog';
import { checkOnlyScopeRef, parseScopeRef } from '../scope';
import type { Rule, ValueSourceFields } from '../types';
import { compileBinding, hasPath, matchSource, type ReadSource } from '../valueSource';
import { assertNoReservedKeys } from './sentinels';
import type { ToPrismaOptions } from './types';
import { walkField } from './walk';

/** A path reads a column, bare (the root row) or `$.`: Prisma WHERE has no general
 *  column-to-column comparison or arithmetic, so it has no form here. */
const readPathValue = (ref: string): never => {
  const scoped = parseScopeRef(ref);
  if (scoped && scoped.depth > 1) throw new Error(checkOnlyScopeRef(ref, 'toPrisma'));
  throw new Error(
    `Path '${ref}' compares to a column, which isn't supported on the Prisma rail; use toSql() or check().`,
  );
};

/** A value source on the Prisma rail: its value, or an unresolved bind. */
export const readSource = (source: ValueSourceFields<unknown>): unknown =>
  matchSource<unknown>(source, {
    value: (value) => {
      assertNoReservedKeys(value);
      return value;
    },
    path: (ref) => readPathValue(ref),
    bind: (name, optional) => compileBinding(name, optional, 'toPrisma'),
  });

export const prismaRead: ReadSource = (source) => readSource(source);

export const dateConfigOf = (options?: ToPrismaOptions): ResolvedDateConfig =>
  resolveDateConfig(
    { now: options?.now, timeZone: options?.timeZone, weekStart: options?.weekStart },
    prismaRead,
  );

/** A leaf with its value source and offset read as the Prisma rail reads them, for negation;
 *  null when one reads nothing (the leaf is then false). */
export const settleLeaf = (options?: ToPrismaOptions): Settle => {
  const settle = settleWith((source) => readSource(source));
  return (leaf, depth) => {
    // A column compared with a column stays one: its complement compiles to a field reference.
    if (
      (typeof leaf.operator === 'string' || typeof leaf.dateOperator === 'string') &&
      hasPath(leaf as ValueSourceFields<unknown>)
    )
      return leaf;
    // The complement of an ordered comparison, or of a search for a null item, keeps the values of other types, which Prisma's
    // Json filters can't test for.
    const sourced = leaf.value !== undefined || typeof leaf.bind === 'string';
    if (sourced && !('aggregate' in leaf) && typeof leaf.operator === 'string') {
      const rule = leaf as unknown as Rule;
      const shape = fieldShape(walkField(rule.field, options), rule.coerceType);
      const asksForNullItem = isNullItemTest(rule, readSource(rule), shape);
      if (asksForNullItem && isListShape(shape)) return leaf;
      if (asksForNullItem || (ORDERED_OPERATORS.includes(rule.operator) && isJsonShape(shape)))
        throw noCompiledForm(
          'toPrisma',
          `The complement of '${leaf.operator}' on the Json value '${leaf.field}'`,
          'it keeps values of other types',
        );
    }
    return settle(leaf, depth);
  };
};
