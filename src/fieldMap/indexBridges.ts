import { own, ownEntry } from '@inixiative/field-map';
import { readOwnPath } from '../scope.ts';
import type { Row } from '../types';
import { endpointKey, idsToJoin, isJoinedBridge } from './endpointKey.ts';
import type { FieldMapSet } from './types.ts';

export type BridgeDictionary = Record<
  string, // map name
  Record<
    string, // model name
    Record<string, Record<string, Row | Row[]>> // on field → identifier → row(s)
  >
>;

const keyByUnique = (
  rows: Row[],
  on: string,
  endpointLabel: string,
  side: 'one' | 'oneToOne',
): Record<string, Row> => {
  const out: Record<string, Row> = {};
  for (const row of rows) {
    const k = readOwnPath(row, on) as string | number | undefined;
    if (k === undefined || k === null) continue;
    const key = String(k);
    if (Object.hasOwn(out, key)) {
      const hint =
        side === 'one'
          ? `endpoint[0] must be the "one" side of a oneToMany bridge — swap endpoints if '${endpointLabel}' is the "many" side`
          : `oneToOne bridges require unique '${on}' on both endpoints`;
      throw new Error(
        `indexBridges: duplicate '${on}' value '${key}' on '${endpointLabel}' — ${hint}.`,
      );
    }
    out[key] = row;
  }
  return out;
};

/** Rows grouped by their own `on` value, or by each in a list of them; a null one joins nothing. */
const groupByKey = (rows: Row[], on: string): Record<string, Row[]> => {
  const out: Record<string, Row[]> = {};
  for (const row of rows)
    for (const key of idsToJoin(readOwnPath(row, on))) ownEntry(out, key, () => []).push(row);
  return out;
};

/** Raw rows (keyed by endpoint, `<fieldMap>:<Model>`) indexed for embedding under bridge keys:
 *  map → model → `on` field → its value → the row, or the rows on a oneToMany's "many" side.
 *  Throws on a duplicate value where a side must be unique. */
export const indexBridges = (
  set: FieldMapSet,
  rawData: Record<string, Row[]>,
): BridgeDictionary => {
  const out: BridgeDictionary = {};
  // A supplied bridge has no key to index by: recordWithBridgeData takes its one row as given.
  for (const bridge of (set.bridges ?? []).filter(isJoinedBridge)) {
    const [a, b] = bridge.endpoints;
    const aKey = endpointKey(a);
    const bKey = endpointKey(b);
    const aSide = bridge.cardinality === 'oneToMany' ? 'one' : 'oneToOne';
    const endpoint = (
      fieldMap: string,
      model: string,
    ): Record<string, Record<string, Row | Row[]>> =>
      ownEntry(
        ownEntry(out, fieldMap, () => ({})),
        model,
        () => ({}),
      );
    const aRows = own(rawData, aKey);
    if (aRows) endpoint(a.fieldMap, a.model)[a.on] = keyByUnique(aRows, a.on, aKey, aSide);
    const bRows = own(rawData, bKey);
    if (bRows) {
      if (bridge.cardinality === 'oneToMany') {
        endpoint(b.fieldMap, b.model)[b.on] = groupByKey(bRows, b.on);
      } else {
        endpoint(b.fieldMap, b.model)[b.on] = keyByUnique(bRows, b.on, bKey, 'oneToOne');
      }
    }
  }
  return out;
};
