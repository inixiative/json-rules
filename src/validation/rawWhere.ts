import { isOperatorSupportedForTarget } from '../operatorCatalog';
import { canRawWhereOffsetPath } from '../toPrisma/rawWhere/capabilities';
import { type RawWhereTerminal, rawWhereTerminal } from '../toPrisma/rawWhere/terminal';
import type { ValidationContext } from './types';

export const rawWhereTerminalFor = (
  rule: Record<string, unknown>,
  context: ValidationContext,
  depth: number,
): RawWhereTerminal | null =>
  context.target === 'toPrisma' && context.rawWhere && typeof rule.field === 'string'
    ? rawWhereTerminal(rule.field, context.map, context.scopeModels[depth - 1])
    : null;

/** Whether an operator compiles on the rule's target, or as SQL in the rawWhere leaf it sits in. */
export const operatorCompiles = (
  operator: string,
  family: 'field' | 'date',
  terminal: RawWhereTerminal | null,
  context: ValidationContext,
): boolean =>
  isOperatorSupportedForTarget(operator, family, context.target) ||
  (terminal !== null && isOperatorSupportedForTarget(operator, family, 'toSql'));

/** Whether an offset's or a unit amount's `path` compiles inside the rawWhere leaf it sits in. */
export const canRawWherePath = (
  source: Record<string, unknown>,
  terminal: RawWhereTerminal | null,
  context: ValidationContext,
  depth: number,
  rejectTextLhs = false,
): boolean =>
  typeof source.path === 'string' &&
  canRawWhereOffsetPath(
    source.path,
    terminal,
    context.map,
    context.scopeModels[depth - 1],
    depth > 1,
    rejectTextLhs,
  );
