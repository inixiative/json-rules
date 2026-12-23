import { isDateExpr, rollingShift } from '../dateExpr';
import { OFFSET_OPERATORS } from '../operatorCatalog';
import type { RawWhereTerminal } from '../toPrisma/rawWhere/terminal';
import { rowRef, SOURCE_KEYS } from '../valueSource';
import { pushIssue, refuseUnknownKeys } from './context';
import { validateRelativeUnits } from './dateExpr';
import { isPlainObject } from './plainObject';
import { canRawWherePath } from './rawWhere';
import type { ValidationContext } from './types';
import { validateSource } from './valueSource';

// An offset moves the comparison value by what its own value source reads: a number on a field
export const validateOffsetSource = (
  offset: unknown,
  kind: 'field' | 'date' | 'value',
  at: string,
  context: ValidationContext,
  depth: number,
  terminal: RawWhereTerminal | null = null,
): void => {
  if (!isPlainObject(offset)) {
    pushIssue(context, at, 'invalid_offset', 'An offset is one of { value }, { path } or { bind }');
    return;
  }
  refuseUnknownKeys(offset, SOURCE_KEYS, 'an offset', at, context);
  const allowPath =
    kind === 'field' &&
    typeof offset.path === 'string' &&
    canRawWherePath(offset.path, terminal, context, depth, true);
  const form = validateSource(offset, at, context, depth, allowPath);
  if (form === 'path') {
    const ref = offset.path as string;
    const scoped = rowRef(offset);
    if (kind === 'date' && scoped && scoped.depth <= 1 && context.target === 'toSql')
      pushIssue(
        context,
        `${at}.path`,
        'unsupported_sql_path',
        `A row path on a date offset ('${ref}') is not supported by toSql()`,
      );
    return;
  }
  if (form !== 'value') return;
  const value = offset.value;
  if (kind === 'field' || (kind === 'value' && typeof value === 'number')) {
    if (typeof value !== 'number' || !Number.isFinite(value))
      pushIssue(
        context,
        `${at}.value`,
        'invalid_offset',
        kind === 'field'
          ? 'A field offset value is a number'
          : 'A numeric offset value must be finite',
      );
    return;
  }
  const rolling =
    isPlainObject(value) && Object.keys(value).length === 1 && isDateExpr(value)
      ? rollingShift(value)
      : null;
  if (!rolling) {
    pushIssue(
      context,
      `${at}.value`,
      'invalid_offset',
      kind === 'date'
        ? 'A date offset value is { ago } or { ahead }'
        : 'An offset value is a finite number or { ago } / { ahead }',
    );
    return;
  }
  validateRelativeUnits(
    rolling[0],
    `${at}.value.${Object.keys(value as object)[0]}`,
    context,
    depth,
    terminal,
  );
};

// rule, a rolling `{ ago }` / `{ ahead }` on a date rule. A date offset read per row is check-only.
export const validateOffset = (
  rule: Record<string, unknown>,
  kind: 'field' | 'date',
  operator: string,
  path: string,
  context: ValidationContext,
  depth: number,
  terminal: RawWhereTerminal | null = null,
): void => {
  const { offset } = rule;
  if (offset === undefined) return;
  const at = `${path}.offset`;
  if (!OFFSET_OPERATORS.includes(operator)) {
    pushIssue(
      context,
      at,
      'unsupported_offset_operator',
      `Operator '${operator}' has no comparison point to offset`,
    );
    return;
  }
  validateOffsetSource(offset, kind, at, context, depth, terminal);
};
