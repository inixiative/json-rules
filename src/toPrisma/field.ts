import { resolveCaseInsensitive } from '../engineGlobals';
import { enumMatches } from '../enumMatch';
import { noCompiledForm, relationNotValue } from '../errors';
import { hasNoOperand, isExistenceTest, listMembership } from '../field';
import {
  acceptsEmptyString,
  comparesText,
  type FieldShape,
  ruleShapeOfWalk,
} from '../fieldMap/shape';
import type { FieldMapEntry, LensFieldMap } from '../fieldMap/types';
import { forwardFkPath } from '../fieldMap/walk';
import { splitNull } from '../number';
import { Operator } from '../operator';
import {
  ABSENT_MATCHING_NULL_OPERATORS,
  COMPLEMENT_OPERATORS,
  EQUALITY_OPERATORS,
  NEGATED_OPERATORS,
  NEGATED_RANGE_OPERATORS,
  NEGATED_STRING_OPERATORS,
  SET_OPERATORS,
} from '../operatorCatalog';
import type { Rule } from '../types';
import { hasPath } from '../valueSource';
import { columnCompare, columnCompareError, isNestedScope, isStepScope } from './columnRef';
import {
  comparisonFilterWithValue,
  equalityFilter,
  jsonMember,
  queryMode,
  resolveRuleValue,
} from './comparisonFilter';
import { emptinessWhere, emptyValues, notEmpty } from './emptiness';
import { andWhere, matchAll, matchNothing, notLeaf, orWhere } from './logical';
import { absentArms, buildMapAwareFilter, hopArms, isJson, nullOf } from './mapFilter';
import { buildCondition } from './recurse';
import type { PrismaWhere, ToPrismaOptions } from './types';
import { walkField } from './walk';

const MATCH_ALL = matchAll();

/** A to-one relation as a field: it exists or it doesn't. */
const buildRelationRule = (
  rule: Rule,
  fkPath: string | null,
  options?: ToPrismaOptions,
): PrismaWhere => {
  if (!isExistenceTest(rule)) throw relationNotValue(rule.field);
  if (fkPath) {
    const op = ABSENT_MATCHING_NULL_OPERATORS.includes(rule.operator)
      ? Operator.notExists
      : Operator.exists;
    return buildFieldRule({ field: fkPath, operator: op }, options);
  }
  const at = (filter: unknown) => buildMapAwareFilter(rule.field, filter, options);
  // `is: {}` holds where the relation (and every hop above it) is there, required or not;
  // Prisma takes no `null` on a required relation's filter.
  const present = at({ is: {} });
  return ABSENT_MATCHING_NULL_OPERATORS.includes(rule.operator) ? notLeaf(present) : present;
};

// Where a required, non-Json column holds a value: wherever the row it sits on is there.
const requiredPresence = (
  rule: Rule,
  shape: FieldShape,
  entry: FieldMapEntry | undefined,
  options?: ToPrismaOptions,
): PrismaWhere | null => {
  if (shape === 'list' || isJson(shape) || entry?.isRequired !== true) return null;
  const dot = rule.field.lastIndexOf('.');
  if (dot === -1) return MATCH_ALL;
  return buildMapAwareFilter(rule.field.slice(0, dot), { is: {} }, options);
};

const requiredPresenceWhere = (
  rule: Rule,
  present: PrismaWhere,
  shape: FieldShape,
  entry: FieldMapEntry | undefined,
  options?: ToPrismaOptions,
): PrismaWhere => {
  const missing = present === MATCH_ALL ? matchNothing() : notLeaf(present);
  const at = (filter: unknown) => buildMapAwareFilter(rule.field, filter, options);
  if (rule.operator === Operator.isEmpty) {
    const empties = emptyValues(shape, acceptsEmptyString(rule.coerceType, entry));
    return orWhere([missing, ...empties.map(at)]);
  }
  if (rule.operator === Operator.notEmpty) {
    const empties = emptyValues(shape, acceptsEmptyString(rule.coerceType, entry));
    return andWhere([present, ...empties.map((value) => at(notEmpty(value)))]);
  }
  return ABSENT_MATCHING_NULL_OPERATORS.includes(rule.operator) ? missing : present;
};

const buildColumnCompareRule = (
  rule: Rule,
  map: LensFieldMap | undefined,
  options: ToPrismaOptions | undefined,
): PrismaWhere => {
  const compare = columnCompare(rule, map, options?.model, {
    nested: isNestedScope(options),
    inStep: isStepScope(options),
  });
  if ('problem' in compare) throw columnCompareError(rule.path as string, compare.problem);
  const filter = buildMapAwareFilter(rule.field, { [compare.key]: compare.ref }, options);
  // Equality compares as IS NOT DISTINCT FROM, as check() and toSql do: two NULLs are equal, a
  // NULL and a value are not; an ordered comparison with a NULL holds for no row.
  const isNull = (path: string, colEntry: FieldMapEntry) =>
    colEntry.isRequired === false ? buildMapAwareFilter(path, { equals: null }, options) : null;
  const isSet = (path: string, colEntry: FieldMapEntry) =>
    colEntry.isRequired === false ? buildMapAwareFilter(path, { not: null }, options) : MATCH_ALL;
  const fieldNull = isNull(rule.field, compare.field);
  const columnNull = isNull(compare.columnPath, compare.column);
  if (rule.operator === Operator.equals) {
    if (!fieldNull || !columnNull) return filter;
    return orWhere([filter, andWhere([fieldNull, columnNull])]);
  }
  if (rule.operator === Operator.notEquals) {
    const branches: PrismaWhere[] = [notLeaf(filter)];
    if (fieldNull) branches.push(andWhere([fieldNull, isSet(compare.columnPath, compare.column)]));
    if (columnNull) branches.push(andWhere([isSet(rule.field, compare.field), columnNull]));
    return orWhere(branches);
  }
  return filter;
};

export const buildFieldRule = (rule: Rule, options?: ToPrismaOptions): PrismaWhere => {
  const map = options?.map as LensFieldMap | undefined;
  const walk = walkField(rule.field, options);
  const at = (filter: unknown) => buildMapAwareFilter(rule.field, filter, options);
  const shape = ruleShapeOfWalk(walk, rule.coerceType);
  const entry = walk?.kind === 'direct' ? walk.entry : undefined;
  const arms = () => absentArms(rule, options);

  if (shape === 'relation') {
    return buildRelationRule(rule, forwardFkPath(walk, map, 'relation'), options);
  }
  if (!hasPath(rule)) {
    const fkPath = forwardFkPath(walk, map, 'key');
    if (fkPath) return buildFieldRule({ ...rule, field: fkPath }, options);
  }

  // A required column (not Json, which can hold JSON null) is null only where the row it sits on
  // is missing, and Prisma takes no `null` on it: an existence test asks whether that row is there.
  const presenceOfRequired = () => requiredPresence(rule, shape, entry, options);
  if (isExistenceTest(rule)) {
    const present = presenceOfRequired();
    if (present) return requiredPresenceWhere(rule, present, shape, entry, options);
  }

  switch (rule.operator) {
    // A list filter has no `not`: its complements negate `equals` at the WHERE level.
    case Operator.exists:
      return shape === 'list' ? notLeaf(at({ equals: null })) : at({ not: nullOf(shape) });
    case Operator.notExists: {
      const absent = arms();
      return absent.length ? orWhere(absent) : at({ equals: nullOf(shape) });
    }
    // The emptiness operators OR / AND at the WHERE level: Prisma rejects a mixed null + string
    // list in `in` / `notIn`. isEmpty carries the leaf null arm unconditionally — it is the
    // operator.
    case Operator.isEmpty:
    case Operator.notEmpty:
      return emptinessWhere(
        rule.field,
        shape,
        {
          empty: rule.operator === Operator.isEmpty,
          emptyString: acceptsEmptyString(rule.coerceType, entry),
        },
        options,
      );
  }

  // A column compared with a column: a Prisma field reference, NULL rows kept on a negation.
  if (hasPath(rule)) return buildColumnCompareRule(rule, map, options);

  // Nothing to compare against (see hasNoOperand): no row matches; a negation keeps the absent
  // rows only.
  const value = resolveRuleValue(rule, options);
  if (hasNoOperand(rule, value)) {
    return orWhere(NEGATED_OPERATORS.includes(rule.operator) ? arms() : []);
  }
  // A null read from a bind or a path is the same test as a literal one.
  if (value === null && EQUALITY_OPERATORS.includes(rule.operator)) {
    const present = presenceOfRequired();
    if (present) return requiredPresenceWhere(rule, present, shape, entry, options);
  }

  if (shape === 'list' && SET_OPERATORS.includes(rule.operator) && Array.isArray(value)) {
    return buildCondition(listMembership(rule, value), options);
  }
  // Prisma's list filters take no null element or case-insensitive mode.
  if (shape === 'list' && Array.isArray(value) && value.includes(null)) {
    throw noCompiledForm('toPrisma', `A list holding null in '${rule.field}'`);
  }
  if (
    shape === 'list' &&
    resolveCaseInsensitive(rule.caseInsensitive) &&
    comparesText('text', value)
  ) {
    throw noCompiledForm('toPrisma', `A case-insensitive comparison on the list '${rule.field}'`);
  }

  // An enum compares against its declared values (see enumMatches).
  const enumEntry = shape === 'enum' ? entry : undefined;
  const matched = enumEntry ? enumMatches(rule, value, enumEntry, map) : null;
  if (matched) {
    const listed = at({ in: matched.values });
    return matched.matchesNull ? orWhere([listed, ...arms()]) : listed;
  }

  // Prisma's `not` / `notIn` compile to SQL `<>` / `NOT IN`, which drop NULL rows under
  // three-valued logic; a negation is the complement of its positive form in check(), so it
  // carries the absent arms.
  if (SET_OPERATORS.includes(rule.operator)) {
    const { values, hasNull } = splitNull(value);
    // Json and Boolean filters have no `in` in Prisma: expand to one `equals`/`not` per value.
    const isBoolean =
      (entry?.kind === 'scalar' && entry.type === 'Boolean') ||
      (!entry && values.length > 0 && values.every((v) => typeof v === 'boolean'));
    let listed: PrismaWhere;
    if (isJson(shape) || isBoolean) {
      const key = rule.operator === Operator.in ? 'equals' : 'not';
      const perValue = values.map((v) =>
        at(equalityFilter(key, v, queryMode(rule, options, shape, v), shape)),
      );
      listed = rule.operator === Operator.in ? orWhere(perValue) : andWhere(perValue);
    } else {
      listed = at({ [rule.operator]: values, ...queryMode(rule, options, shape, values) });
    }
    if (rule.operator === Operator.in) return hasNull ? orWhere([listed, ...arms()]) : listed;
    if (hasNull) return andWhere([listed, presenceOfRequired() ?? at({ not: nullOf(shape) })]);
    return orWhere([listed, ...arms()]);
  }

  // A string operator's positive form; a Json value contains a string's substring, or a
  // member of an array.
  const positive = (operator: string): PrismaWhere => {
    const targetRule =
      operator === rule.operator ? rule : { ...rule, operator: operator as Operator };
    const leafFilter = at(comparisonFilterWithValue(targetRule, options, shape, value));
    if (!isJson(shape) || operator !== Operator.contains) return leafFilter;
    const member = at({ array_contains: [jsonMember(rule, value, options, shape)] });
    return typeof value === 'string' ? orWhere([leafFilter, member]) : member;
  };
  if (rule.operator === Operator.contains) return positive(Operator.contains);

  // A negated string operator or range negates its positive form at the WHERE level: no field
  // filter carries it on Json or a list.
  let complemented: string | undefined;
  if (NEGATED_STRING_OPERATORS.includes(rule.operator)) {
    complemented = COMPLEMENT_OPERATORS[rule.operator];
  } else if (NEGATED_RANGE_OPERATORS.includes(rule.operator)) {
    complemented = Operator.between;
  }
  if (complemented) {
    if (isJson(shape)) {
      throw noCompiledForm(
        'toPrisma',
        `'${rule.operator}' on the Json value '${rule.field}'`,
        `it keeps values of other types`,
      );
    }
    return orWhere([notLeaf(positive(complemented)), ...arms()]);
  }

  const filter = at(comparisonFilterWithValue(rule, options, shape, value));
  // `equals null` is the is-null sentinel: a path through an absent relation is null too.
  if (rule.operator === Operator.equals && value === null) {
    return orWhere([filter, ...hopArms(rule.field, options)]);
  }
  if (rule.operator === Operator.notEquals && shape === 'list') {
    if (value === null) return notLeaf(at({ equals: null }));
    return orWhere([notLeaf(at({ equals: value })), ...arms()]);
  }
  if (rule.operator === Operator.notEquals && value !== null) {
    return orWhere([filter, ...arms()]);
  }
  return filter;
};
