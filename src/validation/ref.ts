import { noCompiledForm } from '../errors';
import type { FieldMapEntry } from '../fieldMap/types';
import { fieldEntry } from '../fieldMap/walk';
import { ITEM, parseScopeRef, scopeOutOfBounds } from '../scope';
import { pushIssue } from './context';
import type { ValidationContext } from './types';

export const validateRef = (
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
  const isItem = context.itemScopes[depth - 1] !== undefined;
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
  } else if (
    context.target === 'toSql' &&
    (key === 'field' ? !isItem || ref !== ITEM : isItem || parsed.depth > 1 || parsed.path === '')
  ) {
    pushIssue(
      context,
      issuePath,
      `unsupported_sql_${key}`,
      `${label} '${ref}' is not supported by toSql()`,
    );
  }
};

// `missingMessage` is null where a rule may leave its field out.
export const validateFieldRef = (
  rule: Record<string, unknown>,
  missingMessage: string | null,
  path: string,
  context: ValidationContext,
  depth: number,
): void => {
  if (typeof rule.field === 'string') {
    validateRef(rule.field, 'field', `${path}.field`, context, depth);
    if (context.itemScopes[depth - 1] && !parseScopeRef(rule.field))
      pushIssue(
        context,
        `${path}.field`,
        'unsupported_sql_field',
        noCompiledForm('toSql', `'${rule.field}', a field of a list item,`).message,
      );
  } else if (missingMessage) pushIssue(context, `${path}.field`, 'field_required', missingMessage);
};

/** The entry a rule's field ends on, an item's own for `$`; undefined where the map doesn't say. */
export const ruleFieldEntry = (
  { field }: Record<string, unknown>,
  context: ValidationContext,
  depth: number,
): FieldMapEntry | undefined => {
  if (typeof field !== 'string') return undefined;
  const item = field === ITEM ? context.itemScopes[depth - 1] : undefined;
  return item ?? fieldEntry(field, context.map, context.scopeModels[depth - 1]);
};
