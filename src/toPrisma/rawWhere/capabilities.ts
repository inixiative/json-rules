import { columnCompareProblem } from '../../columnCompare';
import { resolveCaseInsensitive } from '../../engineGlobals';
import { fieldShape, isJsonShape, readsText } from '../../fieldMap/shape';
import type { LensFieldMap } from '../../fieldMap/types';
import { walkWith } from '../../fieldMap/walk';
import {
  CONTAINS_OPERATORS,
  getValueShape,
  isOperatorSupportedForTarget,
  RANGE_OPERATORS,
} from '../../operatorCatalog';
import { readsDate } from '../../toSql/date';
import { holdsObject } from '../../toSql/json';
import { type RawWhereTerminal, rewriteSameModelPath } from './terminal';

export const canRawWhereOffsetPath = (
  ref: string,
  terminal: RawWhereTerminal | null,
  map: LensFieldMap | undefined,
  rootModel: string | undefined,
  nested: boolean,
  rejectTextLhs = false,
): boolean => {
  if (!terminal || !map || !rootModel) return false;
  if (rejectTextLhs && fieldShape(walkWith(terminal.field, map, terminal.model)) === 'text') {
    return false;
  }
  const col = rewriteSameModelPath(ref, terminal, map, rootModel, nested);
  if (col === null) return false;
  return !isJsonShape(fieldShape(walkWith(col, map, terminal.model)));
};

export const canRawWhereDateField = (
  terminal: RawWhereTerminal | null,
  map: LensFieldMap | undefined,
): boolean =>
  terminal !== null &&
  map !== undefined &&
  readsDate(fieldShape(walkWith(terminal.field, map, terminal.model)));

export const canRawWhereFieldColumnCompare = (
  rule: Record<string, unknown>,
  terminal: RawWhereTerminal | null,
  map: LensFieldMap | undefined,
  rootModel: string | undefined,
  nested: boolean,
): boolean => {
  if (!terminal || !map || !rootModel || typeof rule.path !== 'string') return false;
  const operator = rule.operator as string;
  if (!isOperatorSupportedForTarget(operator, 'field', 'toSql')) return false;
  if (RANGE_OPERATORS.includes(operator)) return false;

  const rawWhereRhs = rewriteSameModelPath(rule.path, terminal, map, rootModel, nested);
  if (rawWhereRhs === null) return false;

  const lhsWalk = walkWith(terminal.field, map, terminal.model);
  const rhsWalk = walkWith(rawWhereRhs, map, terminal.model);
  const lhsShape = fieldShape(lhsWalk);
  const rhsShape = fieldShape(rhsWalk);
  if (isJsonShape(lhsShape) || isJsonShape(rhsShape)) return false;

  const lhsEntry = lhsWalk?.kind === 'direct' ? lhsWalk.entry : undefined;
  const rhsEntry = rhsWalk?.kind === 'direct' ? rhsWalk.entry : undefined;
  if (columnCompareProblem(lhsEntry, rhsEntry, operator) !== null) return false;
  if (rule.offset !== undefined && lhsShape === 'text') return false;

  const valueShape = getValueShape(operator, 'field');
  if (['array', 'pattern', 'string'].includes(valueShape)) {
    return (
      lhsEntry?.isList === true &&
      lhsEntry.type === 'String' &&
      CONTAINS_OPERATORS.includes(operator) &&
      readsText(rhsShape)
    );
  }
  return true;
};

export const canRawWhereDateColumnCompare = (
  rule: Record<string, unknown>,
  terminal: RawWhereTerminal | null,
  map: LensFieldMap | undefined,
  rootModel: string | undefined,
  nested: boolean,
): boolean => {
  if (!terminal || !map || !rootModel || typeof rule.path !== 'string') return false;
  const rawWhereRhs = rewriteSameModelPath(rule.path, terminal, map, rootModel, nested);
  if (rawWhereRhs === null) return false;
  return (
    readsDate(fieldShape(walkWith(terminal.field, map, terminal.model))) &&
    readsDate(fieldShape(walkWith(rawWhereRhs, map, terminal.model)))
  );
};

export const canRawWhereLiteral = (
  rule: Record<string, unknown>,
  terminal: RawWhereTerminal | null,
  map: LensFieldMap | undefined,
): boolean => {
  if (!terminal || !map) return false;
  const shape = fieldShape(walkWith(terminal.field, map, terminal.model));
  if (
    isJsonShape(shape) &&
    resolveCaseInsensitive(rule.caseInsensitive as boolean | undefined) &&
    Array.isArray(rule.value) &&
    holdsObject(rule.value)
  ) {
    return false;
  }
  return true;
};
