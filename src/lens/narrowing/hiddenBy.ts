import type { ModelDefaultNarrowing, ModelNarrowing } from '../types.ts';

// Why a field a layer names is already hidden: an ancestor's picks leave a column out or its omits
// drop the field, or a path node's own-layer defaults do. Picks never govern a relation.
export const hiddenBy = (
  field: string,
  isRelation: boolean,
  ancestors: readonly ModelNarrowing[],
  defaults: ModelDefaultNarrowing | undefined,
): string | null => {
  for (const anc of ancestors) {
    if (!isRelation && anc.picks && !anc.picks.includes(field)) return "not in ancestor's picks";
    if (anc.omits?.includes(field)) return 'was omitted by ancestor';
  }
  if (!isRelation && defaults?.picks && !defaults.picks.includes(field))
    return 'not visible from defaults.picks';
  if (defaults?.omits?.includes(field)) return 'already excluded by defaults';
  return null;
};
