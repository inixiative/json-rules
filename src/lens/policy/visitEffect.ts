import type { Condition } from '../../types.ts';
import type { VisitRules, VisitSurface } from './types.ts';

/** Whether some layer omits a field at a visit. */
export const isOmitted = ({ hiding }: VisitSurface, field: string): boolean =>
  hiding.some(({ omits }) => omits?.includes(field));

/** Whether a visit shows a field: a relation when it is turned on there, a column when every layer's
 *  picks keep it and none omits it. `exceptLayerIndex`: a column as the other layers show it. */
export const isFieldShown = (
  { declaredRelations, shownRelations, hiding }: VisitSurface,
  field: string,
  exceptLayerIndex?: number,
): boolean => {
  if (declaredRelations.has(field)) return shownRelations.has(field);
  return hiding.every(
    ({ picks, omits, layerIndex }) =>
      layerIndex === exceptLayerIndex ||
      ((!picks || picks.includes(field)) && !omits?.includes(field)),
  );
};

/** The conditions a visit's rows must meet, as they read; `exceptLayerIndex` leaves one layer's
 *  out. */
export const clampConditions = ({ clamps }: VisitRules, exceptLayerIndex?: number): Condition[] =>
  clamps
    .filter(({ layerIndex }) => layerIndex !== exceptLayerIndex)
    .map(({ narrowed }) => narrowed);
