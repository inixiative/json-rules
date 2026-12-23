import { RANGE_OPERATORS } from '../operatorCatalog';
import { parseScopeRef, scopeOutOfBounds } from '../scope';
import { holdsReservedKey } from '../toPrisma/sentinels';
import { rowRef, SOURCE_FORMS } from '../valueSource';
import { pushIssue } from './context';
import type { ValidationContext } from './types';

export const validateField = (
  rule: Record<string, unknown>,
  path: string,
  context: ValidationContext,
  depth: number,
): void => {
  if (typeof rule.field === 'string')
    validateRef(rule.field, 'field', `${path}.field`, context, depth);
};

const validateRef = (
  ref: string,
  key: 'field' | 'path',
  issuePath: string,
  context: ValidationContext,
  depth: number,
  columnCompare = false,
): void => {
  // A bare value path reads the root row: the scope `depth` levels out.
  const parsed = parseScopeRef(ref) ?? (key === 'path' ? { depth, path: ref } : null);
  if (!parsed) return;
  const label = key === 'field' ? 'Field' : 'Path';
  if (parsed.depth > depth) {
    pushIssue(
      context,
      issuePath,
      'scope_out_of_bounds',
      scopeOutOfBounds(ref, parsed.depth, depth),
    );
  }
  // A field rule's comparison column is the Prisma rail's to judge (validateFieldRule).
  if (context.target === 'toPrisma' && !columnCompare) {
    pushIssue(
      context,
      issuePath,
      `unsupported_prisma_${key}`,
      key === 'path'
        ? `Path '${ref}' compares to a column, which isn't supported on the Prisma rail; use toSql() or check()`
        : `${label} '${ref}' is not supported by toPrisma()`,
    );
  } else if (context.target === 'toSql' && (key === 'field' || parsed.depth > 1)) {
    pushIssue(
      context,
      issuePath,
      `unsupported_sql_${key}`,
      `${label} '${ref}' is not supported by toSql()`,
    );
  }
};

type SourceForm = (typeof SOURCE_FORMS)[number];

// One value source — `{ value } | { path } | { bind }` — wherever it appears: a rule's comparison
// value, an offset, a unit amount. Exactly one form; `bindOptional` only beside `bind`; a path is
// gated like any ref. Returns the form, or null when it is malformed.
export const validateSource = (
  source: Record<string, unknown>,
  at: string,
  context: ValidationContext,
  depth: number,
  columnCompare = false,
): SourceForm | null => {
  const forms = SOURCE_FORMS.filter((form) => source[form] !== undefined);
  if (forms.length > 1) {
    pushIssue(context, at, 'ambiguous_value_source', 'Takes one of value, path or bind');
    return null;
  }
  if (forms.length === 0) {
    pushIssue(context, at, 'missing_value_source', 'Requires value, path or bind');
    return null;
  }
  const [form] = forms;
  if (form !== 'value' && (typeof source[form] !== 'string' || source[form] === '')) {
    pushIssue(context, `${at}.${form}`, 'invalid_value_source', `${form} is a non-empty string`);
    return null;
  }
  if (
    source.bindOptional !== undefined &&
    (form !== 'bind' || typeof source.bindOptional !== 'boolean')
  )
    pushIssue(
      context,
      `${at}.bindOptional`,
      'invalid_value_source',
      'bindOptional is a boolean beside bind',
    );
  if (form === 'value' && holdsReservedKey(source.value)) {
    pushIssue(
      context,
      `${at}.value`,
      'reserved_key',
      "A value holding a '__'-prefixed key is reserved for internal plan references",
    );
  }
  if (form === 'path')
    validateRef(source.path as string, 'path', `${at}.path`, context, depth, columnCompare);
  return form;
};

// A range read from a row column is a scalar, not a pair: toSql has no form for it.
export const rejectSqlRowRange = (
  rule: Record<string, unknown>,
  operator: string,
  path: string,
  context: ValidationContext,
): void => {
  if (context.target !== 'toSql' || !RANGE_OPERATORS.includes(operator)) return;
  if (!rowRef(rule)) return;
  pushIssue(
    context,
    `${path}.path`,
    'unsupported_sql_path',
    `A range read from the row ('${rule.path}') is not supported by toSql()`,
  );
};

export const forbidValueAndPath = (
  rule: Record<string, unknown>,
  path: string,
  context: ValidationContext,
): void => {
  if ('value' in rule && rule.value !== undefined) {
    pushIssue(context, `${path}.value`, 'unexpected_value', 'Rule does not accept value');
  }
  if ('path' in rule && rule.path !== undefined) {
    pushIssue(context, `${path}.path`, 'unexpected_path', 'Rule does not accept path');
  }
  if ('bind' in rule && rule.bind !== undefined) {
    pushIssue(context, `${path}.bind`, 'unexpected_bind', 'Rule does not accept bind');
  }
};
