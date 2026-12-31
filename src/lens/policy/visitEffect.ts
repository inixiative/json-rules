import type { Condition } from '../../types.ts';
import type { VisitDataNarrowing, VisitSurface } from './types.ts';

/** Whether one narrowing's picks and omits keep a name: a field, or a value of an enum. */
export const keeps = (
  { picks, omits }: { picks?: readonly string[] | null; omits?: readonly string[] | null },
  name: string,
): boolean => (!picks || picks.includes(name)) && !omits?.includes(name);

/** Whether a visit shows a field: a relation when it is turned on there, a column when every layer's
 *  picks keep it and none omits it. */
export const isFieldShown = (
  { declaredRelations, shownRelations, hiding }: VisitSurface,
  field: string,
): boolean =>
  declaredRelations.has(field)
    ? shownRelations.has(field)
    : hiding.every((node) => keeps(node, field));

/** The conditions a visit's rows must meet, as they read; `exceptLayerIndex` leaves one layer's
 *  out. */
export const clampConditions = (
  { clamps }: VisitDataNarrowing,
  exceptLayerIndex?: number,
): Condition[] =>
  clamps
    .filter(({ layerIndex }) => layerIndex !== exceptLayerIndex)
    .map(({ narrowed }) => narrowed);
