import { KEY_SEPARATOR } from '@inixiative/field-map';
import { isPlainObject } from 'es-toolkit';
import type { LensFieldMap } from '../../fieldMap/types';
import { escapeIdentifier } from '../../toSql/escape';
import type { BuilderState } from '../../toSql/types';
import type { RawWhereParam, RawWherePayload, ToPrismaOptions } from '../types';
import type { RawWhereTerminal } from './terminal';

const hasMarker = (value: unknown, marker: string): boolean => {
  if (typeof value === 'string') return value.includes(marker);
  if (value instanceof RegExp) return value.source.includes(marker);
  if (Array.isArray(value)) return value.some((item) => hasMarker(item, marker));
  if (isPlainObject(value)) {
    return Object.entries(value as Record<string, unknown>).some(
      ([k, v]) => k.includes(marker) || hasMarker(v, marker),
    );
  }
  return false;
};

const chooseDelimiter = (seed: unknown): string => {
  let delimiter = KEY_SEPARATOR;
  while (hasMarker(seed, delimiter)) delimiter += KEY_SEPARATOR;
  return delimiter;
};

export const buildRawWherePayload = (
  map: LensFieldMap,
  terminal: RawWhereTerminal,
  options: ToPrismaOptions,
  seed: unknown,
  render: (state: BuilderState) => string,
): RawWherePayload => {
  const delim = chooseDelimiter(seed);
  const selfToken = `${delim}S${delim}`;
  const quotedSelfToken = escapeIdentifier(selfToken);
  const paramPrefix = `${delim}P:`;
  const paramSuffix = delim;

  const state: BuilderState = {
    params: [],
    paramIndex: 0,
    dateConfig: { now: options.now, timeZone: options.timeZone, weekStart: options.weekStart },
    map,
    currentModel: terminal.model,
    currentAlias: selfToken,
    joinCounter: { n: 0 },
    joins: [],
    joinRegistry: new Map(),
    rawWhereParam: (index) => `${paramPrefix}${index}${paramSuffix}`,
  };

  const sql = render(state);
  if ((state.joins?.length ?? 0) > 0) {
    throw new Error(
      `toPrisma (rawWhere): refusing fragment on '${terminal.model}.${terminal.field}' that required outer JOINs`,
    );
  }

  const strings: string[] = [];
  const params: RawWhereParam[] = [];
  let cursor = 0;

  while (cursor <= sql.length) {
    const nextSelf = sql.indexOf(quotedSelfToken, cursor);
    const nextParam = sql.indexOf(paramPrefix, cursor);
    if (nextSelf === -1 && nextParam === -1) {
      strings.push(sql.slice(cursor));
      break;
    }
    if (nextSelf !== -1 && (nextParam === -1 || nextSelf < nextParam)) {
      strings.push(sql.slice(cursor, nextSelf));
      params.push({ kind: 'self' });
      cursor = nextSelf + quotedSelfToken.length;
    } else {
      const end = sql.indexOf(paramSuffix, nextParam + paramPrefix.length);
      if (end === -1) {
        throw new Error('toPrisma (rawWhere): malformed parameter placeholder in SQL fragment');
      }
      const index = Number.parseInt(sql.slice(nextParam + paramPrefix.length, end), 10);
      strings.push(sql.slice(cursor, nextParam));
      params.push({ kind: 'value', value: state.params[index] });
      cursor = end + paramSuffix.length;
    }
  }

  return { v: 1, strings, params, anchorField: terminal.anchorField };
};
