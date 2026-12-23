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

export const canRawWherePath = (
  ref: string,
  terminal: RawWhereTerminal | null,
  context: ValidationContext,
  depth: number,
  rejectTextLhs = false,
): boolean =>
  canRawWhereOffsetPath(
    ref,
    terminal,
    context.map,
    context.scopeModels[depth - 1],
    depth > 1,
    rejectTextLhs,
  );
