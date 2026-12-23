import type { Condition } from '../../types.ts';
import type { VisitEffect } from './types.ts';

/** Whether some layer omits a field at a visit. */
export const isOmitted = (effect: VisitEffect, field: string): boolean =>
  effect.hiding.some(({ omits }) => omits?.includes(field));

/** Whether a visit shows a field: a relation when it is turned on there, a column when every layer's
 *  picks keep it and none omits it. `exceptLayer`: a column as the other layers show it. */
export const isFieldVisible = (
  effect: VisitEffect,
  field: string,
  exceptLayer?: number,
): boolean => {
  if (effect.relationFields.has(field)) return effect.relations.has(field);
  return effect.hiding.every(
    ({ picks, omits, layer }) =>
      layer === exceptLayer || ((!picks || picks.includes(field)) && !omits?.includes(field)),
  );
};

/** The conditions a visit's rows must meet, as they read; `exceptLayer` leaves one layer's out. */
export const clampsOf = (effect: VisitEffect, exceptLayer?: number): Condition[] =>
  effect.clamps.filter(({ layer }) => layer !== exceptLayer).map(({ narrowed }) => narrowed);
