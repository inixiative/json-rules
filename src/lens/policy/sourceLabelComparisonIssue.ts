import { isEqualValue } from '../../equal.ts';
import { formatPathSegments, isWholeScope, parseScopeRef, pathSegments } from '../../scope';
import type { ValidationIssue } from '../../validation';
import type { LensPathEnd } from './lensPath.ts';
import { visitsOnPath } from './relationHops.ts';
import { resolveVisit } from './resolveVisit.ts';
import { isRelPathAtOrBelow } from './subLensAnchor.ts';
import type { Policy } from './types.ts';
import { isFieldShown } from './visitEffect.ts';

type BlockedSourceLabel = {
  /** The source's key column at the visit that declared the label. */
  key: string;
  /** Dotted key path from the rule's start scope when the key is shown; null when hidden. */
  keyPath: string | null;
};

/** Whether a resolved path lands on a column that labels a source at some hop along it.
 *  Checks every layer's accumulated `blockedLabels` so hiding the key, shutting the source or
 *  relabelling it never reopens an earlier label. Prefers a matching source whose key is shown. */
const blockedSourceLabel = (policy: Policy, end: LensPathEnd): BlockedSourceLabel | null => {
  let fallback: BlockedSourceLabel | null = null;
  for (let i = 0; i < end.hops.length; i++) {
    const hop = end.hops[i];
    const effect = resolveVisit(policy, {
      mapName: hop.mapName,
      modelName: hop.model,
      relPath: hop.relPath,
    });
    if (effect.sources.size === 0) continue;
    const tail = end.hops.slice(i).map((h) => h.field);
    for (const [key, source] of effect.sources) {
      if (tail.length === 1 && key === tail[0]) continue;
      if (!source.blockedLabels.some((label) => isEqualValue(pathSegments(label), tail))) continue;
      if (isFieldShown(effect, key)) {
        const keyPath = formatPathSegments([...end.hops.slice(0, i).map((h) => h.field), key]);
        return { key, keyPath };
      }
      fallback ??= { key, keyPath: null };
    }
  }
  const first = end.hops[0];
  if (
    first &&
    policy.anchor.relPath.length > 0 &&
    isRelPathAtOrBelow(first.relPath, policy.anchor.relPath)
  ) {
    const ancestors = visitsOnPath(policy.lens, policy.anchor.relPath).slice(0, -1);
    const ruleFields = end.hops.map((h) => h.field);
    for (const [depth, ancestor] of ancestors.entries()) {
      const effect = resolveVisit(policy, ancestor);
      if (effect.sources.size === 0) continue;
      const tail = [...first.relPath.slice(depth), ...ruleFields];
      for (const [key, source] of effect.sources) {
        if (source.blockedLabels.some((label) => isEqualValue(pathSegments(label), tail)))
          fallback ??= { key, keyPath: null };
      }
    }
  }
  return fallback;
};

/** Refusal when a rule compares a column that labels a source; null when the path is not one. */
export const sourceLabelComparisonIssue = (
  policy: Policy,
  end: LensPathEnd,
  ref: string,
): ValidationIssue | null => {
  const blocked = blockedSourceLabel(policy, end);
  if (!blocked) return null;
  const parsed = parseScopeRef(ref);
  const prefix = parsed ? `${'$'.repeat(parsed.depth)}.` : '';
  // When `ref` is a whole-scope item ref (`$`/`$$`), `end` is anchored above the item scope, so
  // omit the replacement path rather than emitting a scope ref the compilers cannot run.
  const target = !isWholeScope(ref) && blocked.keyPath ? `${prefix}${blocked.keyPath}` : null;
  const message = target
    ? `'${ref}' labels '${target}' and cannot be compared in a rule: compare '${target}' instead`
    : `'${ref}' labels '${blocked.key}' and cannot be compared in a rule`;
  return { path: ref, code: 'source_label_not_comparable', message };
};
