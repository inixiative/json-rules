import { RANGE_OPERATORS } from '../operatorCatalog';
import { holdsReservedKey } from '../toPrisma/sentinels';
import { rowRef, SOURCE_FORMS } from '../valueSource';
import { pushIssue } from './context';
import { validateRef } from './ref';
import type { ValidationContext } from './types';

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
  if (holdsReservedKey(source.value)) {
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
export const refuseSqlRowRange = (
  rule: Record<string, unknown>,
  operator: string,
  path: string,
  context: ValidationContext,
): void => {
  if (context.target !== 'toSql' || !RANGE_OPERATORS.includes(operator) || !rowRef(rule)) return;
  pushIssue(
    context,
    `${path}.path`,
    'unsupported_sql_path',
    `A range read from the row ('${rule.path}') is not supported by toSql()`,
  );
};

export const refuseValueSource = (
  rule: Record<string, unknown>,
  path: string,
  context: ValidationContext,
): void => {
  for (const form of SOURCE_FORMS)
    if (rule[form] !== undefined)
      pushIssue(context, `${path}.${form}`, `unexpected_${form}`, `Rule does not accept ${form}`);
};
