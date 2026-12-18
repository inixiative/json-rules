import { pastScalarError, toManyHopError } from '../errors';
import { type FieldShape, ruleShapeOfWalk } from '../fieldMap/shape';
import { optionalToOneHops, toManyHop } from '../fieldMap/walk';
import type { Rule } from '../types';
import { prismaAnyNull } from './anyNull';
import { overFetch } from './logical';
import type { PrismaWhere, ToPrismaOptions } from './types';
import { buildNestedFilter } from './utils';
import { walkField } from './walk';

export const isJson = (shape: FieldShape): boolean => shape === 'json' || shape === 'json-path';

/** The filter value that matches a field's NULL: on Json, Prisma's AnyNull — a DB NULL, a JSON
 *  null, and an absent path all read as null in check(). */
export const nullOf = (shape: FieldShape): unknown => {
  if (!isJson(shape)) return null;
  return prismaAnyNull();
};

/** Each optional to-one hop on the path NULL: `{ rel: { col: { equals: null } } }` requires the
 *  relation to exist, so a row without it needs its own arm. */
export const hopArms = (field: string, options?: ToPrismaOptions): PrismaWhere[] => {
  const walk = walkField(field, options);
  if (!walk || walk.hops.length === 0) return [];
  return optionalToOneHops(walk).map((hop) => buildNestedFilter(hop, { is: null }));
};

/**
 * The arms that make a negation match the rows where the path is ABSENT — what check() reads as
 * null: the leaf NULL where the map licenses it (a nullable column, a Json path, a scalar list;
 * an `equals: null` arm on a NOT NULL column is a Prisma validation error), and each optional
 * to-one hop NULL.
 */
export const absentArms = (
  rule: Pick<Rule, 'field' | 'coerceType'>,
  options?: ToPrismaOptions,
): PrismaWhere[] => {
  const walk = walkField(rule.field, options);
  const shape = ruleShapeOfWalk(walk, rule.coerceType);
  const entry = walk?.kind === 'direct' ? walk.entry : undefined;
  const nullable = isJson(shape) || shape === 'list' || entry?.isRequired === false;
  const hops = hopArms(rule.field, options);
  if (!nullable) return hops;
  return [buildMapAwareFilter(rule.field, { equals: nullOf(shape) }, options), ...hops];
};

/**
 * Build the Prisma WHERE for a leaf filter on `field`, map-aware when a map+model is available —
 * the one place every toPrisma leaf (field, date, array) nests its filter.
 * - JSON field mid-path → Prisma JSON path syntax: { metadata: { path: ['theme'], equals: 'dark' } }
 * - All other paths → standard nested relation filter
 */
export const buildMapAwareFilter = (
  field: string,
  filter: unknown,
  options?: ToPrismaOptions,
): PrismaWhere => {
  const walkResult = walkField(field, options);
  if (!walkResult) return buildNestedFilter(field, filter);
  const toMany = toManyHop(walkResult.hops);
  if (toMany) throw toManyHopError(field, toMany);

  switch (walkResult.kind) {
    case 'fallback':
    case 'direct':
      return buildNestedFilter(field, filter);

    case 'bridge':
      return overFetch();

    case 'past-scalar':
      throw pastScalarError(field, walkResult.column);

    case 'json-path': {
      // Merge the json path array into the leaf filter, then nest normally
      const jsonFilter = { path: walkResult.jsonPath, ...(filter as object) };
      const fieldUpToJson = field.split('.').slice(0, walkResult.stopIndex).join('.');
      return buildNestedFilter(fieldUpToJson, jsonFilter);
    }
  }
};
