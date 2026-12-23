import type { Condition } from '../../types.ts';
import type { ModelDefaultNarrowing, ModelNarrowing } from '../types.ts';
import { intersectStringSet } from './enumValues.ts';
import { declaredKey, normalizeGroupBy, normalizeSource } from './sourceSpec.ts';
import type { VisitEffect } from './types.ts';

const accumulatePicksOmitsInto = (
  state: { picks: Set<string> | null; omits: Set<string> },
  n: ModelDefaultNarrowing | ModelNarrowing,
): void => {
  if (n.picks) state.picks = intersectStringSet(state.picks, n.picks);
  if (n.omits) for (const f of n.omits) state.omits.add(f);
};

export const accumulateInto = (
  out: VisitEffect,
  n: ModelDefaultNarrowing | ModelNarrowing,
  narrow: (condition: Condition) => Condition,
  layer: number,
  vet: (condition: Condition, source?: boolean) => void,
  vetOrderBy: (orderBy: unknown) => boolean,
  clamps: boolean,
  hiding: boolean,
  ownDefault: boolean,
): void => {
  if (hiding) accumulatePicksOmitsInto(out, n);
  if (n.orderBy !== undefined && vetOrderBy(n.orderBy) && n.orderBy.length) out.orderBy = n.orderBy;
  if (n.where !== undefined && clamps) {
    vet(n.where);
    out.whereClauses.push(narrow(n.where));
    (ownDefault ? out.modelWheres : out.pathWheres).push({ where: n.where, layer });
  }
  if (n.sources) {
    for (const [field, entry] of Object.entries(n.sources)) {
      const spec = normalizeSource(entry);
      const clauses = out.sources.get(field) ?? [];
      const wheres = out.sourceWheres.get(field) ?? [];
      if (spec.where !== undefined && clamps) {
        vet(spec.where, true);
        clauses.push(narrow(spec.where));
        wheres.push(spec.where);
      }
      // Register the field even when only a label is set.
      out.sources.set(field, clauses);
      out.sourceWheres.set(field, wheres);
      const axes = normalizeGroupBy(spec.groupBy);
      // The layer that set the value in force is the one its reads are exempt for: restating it
      // keeps that layer, changing it moves to this one.
      for (const [kind, value, inForce] of [
        ['label', spec.label, out.sourceLabels.get(field)],
        ['groupBy', axes, out.sourceGroupBys.get(field)],
      ] as const) {
        if (value === undefined) continue;
        const key = declaredKey(field, kind, value);
        const restated = inForce !== undefined && declaredKey(field, kind, inForce) === key;
        if (!restated) out.sourceDeclaredAt.set(key, layer);
      }
      if (spec.label !== undefined) out.sourceLabels.set(field, spec.label);
      if (axes !== undefined) out.sourceGroupBys.set(field, axes);
      if (spec.from === 'mapDefaults' && !out.sourcesFromMapDefaults.has(field))
        out.sourcesFromMapDefaults.set(field, layer);
    }
  }
};
