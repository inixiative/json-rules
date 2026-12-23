import { type JsonType, type JsonTypeName, parseJsonType } from '@inixiative/field-map';
import { instantMs } from '../compileLiteral';
import { listCoerceTypeMisplaced, listNotValue } from '../errors';
import { applyCoercion } from '../field';
import { isJsonEntry, isRelationEntry, jsonTypeOf } from '../fieldMap/entry.ts';
import { entryKind } from '../fieldMap/shape';
import type { FieldMapEntry } from '../fieldMap/types';
import {
  CONTAINS_OPERATORS,
  FieldKind,
  isListKind,
  LIST_OPERATORS,
  leafCatalogEntry,
  memberKind,
  NUMERIC_KINDS,
  SET_OPERATORS,
  SINGLE_VALUE_SHAPES,
} from '../operatorCatalog';
import type { DateRule, Rule } from '../types';
import type { ValidationIssue } from '../validation';

const flatten = (value: unknown): unknown[] =>
  Array.isArray(value) ? value.flatMap(flatten) : [value];

/** A leaf's literal operands, lists flattened. Null when the comparison value is read at
 *  evaluation (a `path` or `bind`), unknown at gate time. */
export const ruleLiterals = (cond: { value?: unknown }): readonly unknown[] | null =>
  cond.value === undefined ? null : flatten(cond.value);

// A date the compilers can turn into an instant — the seam compileFieldLiteral emits from, so the
// gate accepts exactly what compiles.
const isDate = (v: unknown): boolean => instantMs(v) !== undefined;

const NUMERIC_STRING = /^-?\d+(\.\d+)?$/;

// What a literal must be to compare against a column of each kind — JSON values only, the
// ones every rail accepts. Json and Bytes carry no value-taking
// operator the catalog allows, so any passes.
const LITERAL_FIT: Record<FieldKind, { expected: string; fits: (v: unknown) => boolean }> = {
  String: { expected: 'a string', fits: (v) => typeof v === 'string' },
  Enum: { expected: 'a string', fits: (v) => typeof v === 'string' },
  Int: { expected: 'an integer', fits: Number.isSafeInteger },
  // BigInt compares as Int; a stamped digit string fits after coercion, like any Int literal.
  BigInt: { expected: 'an integer', fits: Number.isSafeInteger },
  Float: { expected: 'a number', fits: Number.isFinite },
  // A numeric string is the lossless JSON spelling of a Decimal (what a builder keeps, since
  // Number() would round it); Prisma and Postgres take it as written.
  Decimal: {
    expected: 'a number or a numeric string',
    fits: (v) => Number.isFinite(v) || (typeof v === 'string' && NUMERIC_STRING.test(v)),
  },
  Boolean: { expected: 'a boolean', fits: (v) => typeof v === 'boolean' },
  DateTime: { expected: 'a date', fits: isDate },
  Json: { expected: 'a value', fits: () => true },
  Bytes: { expected: 'a value', fits: () => true },
};

const show = (v: unknown): string =>
  typeof v === 'string'
    ? `'${v}'`
    : typeof v === 'object' && v !== null
      ? JSON.stringify(v)
      : String(v);

/**
 * Operator ⇄ kind, then literal ⇄ kind, for a field or date leaf. The kind is the rule's
 * `coerceType` when set, else the declared entry's; unknown means nothing to gate. With a
 * `coerceType` the literal fits as written or after check()'s own coercion — the coercion
 * compileFieldLiteral applies too, so every rail compares the same value.
 */
export const leafFitViolations = (
  cond: Rule | DateRule,
  declared: FieldKind | undefined,
): ValidationIssue[] => {
  const coerceType = 'coerceType' in cond ? memberKind(cond.coerceType) : undefined;
  const kind = coerceType ?? declared;
  if (kind === undefined || kind === FieldKind.Json) return [];

  const op = 'operator' in cond ? cond.operator : cond.dateOperator;
  const entry = leafCatalogEntry(cond);
  if (!entry) return [];

  const coerced = coerceType !== undefined && coerceType !== declared;
  const label = coerced
    ? `field '${cond.field}' coerced to ${kind}`
    : `${kind} field '${cond.field}'`;

  if (!entry.kinds.includes(kind)) {
    return [
      {
        path: cond.field,
        code: 'operator_kind_mismatch',
        message: `operator '${op}' does not apply to ${label} (applies to: ${entry.kinds.join(', ')})`,
      },
    ];
  }

  // An offset is arithmetic on the field's kind: a number on a numeric field, a rolling shift
  // on a DateTime.
  if (cond.offset !== undefined) {
    const shiftable =
      'dateOperator' in cond ? kind === FieldKind.DateTime : NUMERIC_KINDS.includes(kind);
    if (!shiftable)
      return [
        {
          path: cond.field,
          code: 'invalid_offset',
          message: `an offset does not apply to ${label}`,
        },
      ];
  }

  // Date-rule values are validateRule's (grammar-level, kind-independent); a regex pattern is
  // not a column value.
  if ('dateOperator' in cond || entry.valueShape === 'none' || entry.valueShape === 'pattern')
    return [];

  if (SINGLE_VALUE_SHAPES.includes(entry.valueShape) && Array.isArray(cond.value)) {
    return [
      {
        path: cond.field,
        code: 'invalid_value_shape',
        message: `operator '${op}' compares one value, but ${label} was given a list`,
      },
    ];
  }

  const { expected, fits } = LITERAL_FIT[kind];
  // A coercion that refuses its input (a BigInt past ±2^53) is a misfit, reported — never thrown.
  const coercedFits = (v: unknown): boolean => {
    try {
      return fits(applyCoercion(v, kind));
    } catch {
      return false;
    }
  };
  const fitsAsCompiled = (v: unknown): boolean =>
    fits(v) || (coerceType !== undefined && coercedFits(v));
  return (ruleLiterals(cond) ?? [])
    .filter((v) => v !== null && !fitsAsCompiled(v))
    .map((v) => ({
      path: cond.field,
      code: 'invalid_value',
      message: `value ${show(v)} does not fit ${label} (expected ${expected})`,
    }));
};

/** Operator ⇄ list: a list of plain values has no order, prefix or pattern. */
const listOperatorViolations = ({ field, operator }: Rule): ValidationIssue[] =>
  LIST_OPERATORS.includes(operator)
    ? []
    : [
        {
          path: field,
          code: 'operator_kind_mismatch',
          message: listNotValue(operator, field).message,
        },
      ];

/** Literal ⇄ a Json column's declared list: `contains` takes a member, a whole comparison a list
 *  (or null). `kind` is the members' kind. */
const listLiteralViolations = (cond: Rule, kind: FieldKind): ValidationIssue[] => {
  const { field, operator } = cond;
  const { value } = cond as { value?: unknown };
  if (value === undefined) return [];
  const { expected, fits: fitsKind } = LITERAL_FIT[kind];
  // As written, or read as the rule's own coerceType reads it.
  const fits = (v: unknown) =>
    fitsKind(v) || (cond.coerceType !== undefined && fitsKind(applyCoercion(v, kind)));
  const isMember = CONTAINS_OPERATORS.includes(operator);
  const fitsList = (v: unknown) => v === null || (Array.isArray(v) && v.every(fits));
  const operands = SET_OPERATORS.includes(operator) && Array.isArray(value) ? value : [value];
  return operands
    .filter((v) => !(isMember ? v === null || fits(v) : fitsList(v)))
    .map((v) => ({
      path: field,
      code: 'invalid_value',
      message: isMember
        ? `value ${show(v)} does not fit a member of the list '${field}' (expected ${expected})`
        : `'${operator}' compares the whole list '${field}', but was given ${show(v)}; test a member with 'contains'`,
    }));
};

/** Operator and literal ⇄ the type a Json column holds in the rows a rule reads. */
const jsonTypeViolations = (
  cond: Rule | DateRule,
  { type, isList }: JsonType,
): ValidationIssue[] => {
  if (!isList || !('operator' in cond)) return leafFitViolations(cond, type);
  const misfits = listOperatorViolations(cond);
  return misfits.length ? misfits : listLiteralViolations(cond, type);
};

/** The same, for a type by its name. */
export const jsonFitViolations = (rule: Rule, type: JsonTypeName): ValidationIssue[] =>
  jsonTypeViolations(rule, parseJsonType(type));

/** Operator and literal against what a field rule's column holds: one value, or a list of them. An
 *  undeclared field gates nothing. */
export const fieldFitViolations = (
  cond: Rule | DateRule,
  entry: FieldMapEntry | null,
): ValidationIssue[] => {
  const coerceType = 'coerceType' in cond ? cond.coerceType : undefined;
  const json = jsonTypeOf(entry ?? undefined, coerceType);
  if (isListKind(coerceType) && !json?.isList)
    return [
      {
        path: cond.field,
        code: 'invalid_coerce_type',
        message: listCoerceTypeMisplaced(coerceType).message,
      },
    ];
  if (json) return jsonTypeViolations(cond, json);
  if (!entry?.isList) return leafFitViolations(cond, entry ? entryKind(entry) : undefined);
  return 'operator' in cond && !isRelationEntry(entry) ? listOperatorViolations(cond) : [];
};

/** An array operator iterates its field, so the field must be a list: a to-many relation or
 *  bridge, a scalar list, or a Json column not declared to hold one value. */
export const arrayFitViolation = (
  field: string,
  arrayOperator: string,
  entry: FieldMapEntry,
): ValidationIssue | null => {
  const json = jsonTypeOf(entry);
  if (json ? json.isList : entry.isList === true || isJsonEntry(entry)) return null;
  const message = isRelationEntry(entry)
    ? `arrayOperator '${arrayOperator}' needs a list, but '${field}' is a to-one relation — a single related record; address its fields directly (e.g. '${field}.<field>')`
    : `arrayOperator '${arrayOperator}' needs a list, but '${field}' is a single ${json?.type ?? entryKind(entry) ?? entry.type} value`;
  return { path: field, code: 'invalid_array_operator', message };
};
