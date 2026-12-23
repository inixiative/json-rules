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
// rule, a rolling `{ ago }` / `{ ahead }` on a date rule, either on a value expression's source. A
// date offset read per row is check-only.
export const validateOffsetSource = (
  offset: unknown,
  kind: 'field' | 'date' | 'value',
  at: string,
  context: ValidationContext,
  depth: number,
  terminal: RawWhereTerminal | null,
): void => {
  if (!isPlainObject(offset)) {
    pushIssue(context, at, 'invalid_offset', 'An offset is one of { value }, { path } or { bind }');
    return;
  }
  refuseUnknownKeys(offset, SOURCE_KEYS, 'an offset', at, context);
  const allowPath = kind === 'field' && canRawWherePath(offset, terminal, context, depth, true);
  const form = validateSource(offset, at, context, depth, allowPath);
  // validateSource refuses a path further out than one scope itself.
  if (
    form === 'path' &&
    kind === 'date' &&
    context.target === 'toSql' &&
    (rowRef(offset)?.depth ?? 0) <= 1
  )
    pushIssue(
      context,
      `${at}.path`,
      'unsupported_sql_path',
      `A row path on a date offset ('${offset.path}') is not supported by toSql()`,
    );
  if (form !== 'value') return;

  const { value } = offset;
  if (kind === 'field' || (kind === 'value' && typeof value === 'number')) {
    if (!Number.isFinite(value))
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
  const rolling = isDateExpr(value) && Object.keys(value).length === 1 ? rollingShift(value) : null;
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
  const [units, direction] = rolling;
  const unitsAt = `${at}.value.${direction === -1 ? 'ago' : 'ahead'}`;
  validateRelativeUnits(units, unitsAt, context, depth, terminal);
};

export const validateOffset = (
  rule: Record<string, unknown>,
  kind: 'field' | 'date',
  operator: string,
  path: string,
  context: ValidationContext,
  depth: number,
  terminal: RawWhereTerminal | null,
): void => {
  const { offset } = rule;
  if (offset === undefined) return;
  const at = `${path}.offset`;
  if (OFFSET_OPERATORS.includes(operator)) {
    validateOffsetSource(offset, kind, at, context, depth, terminal);
    return;
  }
  pushIssue(
    context,
    at,
    'unsupported_offset_operator',
    `Operator '${operator}' has no comparison point to offset`,
  );
};
