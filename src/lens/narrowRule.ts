import { check } from '../check';
import type { MapVisit } from '../fieldMap/walk';
import { ArrayOperator } from '../operator.ts';
import { parseScopeRef, readScopeRef } from '../scope';
import {
  allOf,
  anyOf,
  elementRefs,
  isLogicalNode,
  isRelationNode,
  mapCondition,
  mapLeafSources,
  valueRefs,
} from '../traverse';
import type { Condition, WindowFields } from '../types.ts';
import { hasPath } from '../valueSource';
import { hasWindow } from '../window.ts';
import type { Policy } from './policy.ts';
import {
  clampRefs,
  LensRefusal,
  lensRootScope,
  outerLensScopes,
  type RelationHop,
  relationHops,
  resolvePolicy,
  resolveVisit,
} from './policy.ts';
import type { Lens, LensNarrowing, LensRuleOptions } from './types.ts';

// Composes a user rule with the lens's narrowing where-clauses, injecting each
// `where` at its proper anchor in the rule tree (not blindly AND-ing at root).
//
// Anchoring rules (2.2.0):
//   - root.where → AND at root (path-specific at lens anchor)
//   - mapDefaults[M].models[X].where → injected wherever rule visits X in map M
//   - root.relations[R]...relations[R].where → injected when rule descends through R
//
// Operator-specific injection inside an arrayRule:
//   - any/none/atLeast/atMost/exactly/aggregate.condition: AND with original condition
//   - all and windowed rules: filter-first via the array rule's window `filter` (drops out-of-scope rows before
//     order/take/skip and before the all-check) — never a per-row negate implication

const wrapWithWheres = (rule: Condition, wheres: Condition[]): Condition =>
  wheres.length ? allOf([...wheres, rule]) : rule;

// Whether a node holds with its field absent — check() answers. A node reading a value ref (or
// one check() can't settle without options) keeps the plain AND, which only narrows.
const holdsWhenAbsent = (node: Condition): boolean => {
  if (valueRefs(node as Record<string, unknown>).length) return false;
  // A `$`-scoped field reads the same way at its own scope.
  const field = (node as { field?: unknown }).field;
  const scoped = typeof field === 'string' ? parseScopeRef(field) : null;
  try {
    return (
      check(scoped ? ({ ...(node as object), field: scoped.path } as Condition) : node, {}) === true
    );
  } catch {
    return false;
  }
};

// A node read through clamped hops: each hop's clamp AND-ed with it, so a related row outside its
// clamp fails the node. A missing related row is not a hidden one — where the node holds with its
// path absent (a negation, notExists), a hop that isn't there satisfies it without the clamp.
const underHopClamps = (node: Condition, hops: HopClamp[]): Condition => {
  if (!hops.length) return node;
  if (!holdsWhenAbsent(node)) return allOf([...hops.flatMap((hop) => hop.clamps), node]);
  const [hop, ...deeper] = hops;
  return anyOf([
    allOf([...hop.clamps, underHopClamps(node, deeper)]),
    allOf([{ field: hop.prefix, operator: 'notExists' } as Condition, node]),
  ]);
};

// Re-roots a related-model `where` clamp so its field refs resolve from the current
// anchor through the relation path (e.g. a User clamp `tenantId` reached via `author`
// becomes `author.tenantId`, and `users any …` on an Org becomes `org.users any …` — a relation
// node's condition reads its elements, so only its field moves). Fails closed on shapes that
// can't be re-rooted unambiguously — a `path` ref (root/current-element semantics don't survive
// re-rooting), or a ref inside a relation node that climbs to the row being re-rooted — rather
// than silently emitting a wrong or unenforced clamp.
export const prefixConditionFields = (
  cond: Condition,
  prefix: string,
  { paths = false }: { paths?: boolean } = {},
): Condition =>
  mapCondition(cond, {
    rewrite: (node) => {
      if (isLogicalNode(node)) return node;
      if (typeof node.field !== 'string' || node.field === '')
        throw new LensRefusal(
          `narrowRule: cannot re-root a relation clamp of unknown shape under '${prefix}'`,
          'unsupported_clamp',
        );
      const refs = valueRefs(node);
      const scoped = refs.find((ref) => parseScopeRef(ref));
      if (paths && scoped)
        throw new LensRefusal(
          `prefixConditionFields: cannot re-root a scope ref ('${scoped}') under '${prefix}'`,
          'unsupported_clamp',
        );
      if (refs.length && !paths) {
        throw new LensRefusal(
          `narrowRule: cannot re-root a relation clamp with a path reference ('${refs[0]}') ` +
            `under '${prefix}'. Author the clamp without 'path', or anchor it at the relation itself.`,
          'unsupported_clamp',
        );
      }
      if (parseScopeRef(node.field)) {
        throw new LensRefusal(
          `narrowRule: cannot re-root a relation clamp with a scope ref field ('${node.field}') ` +
            `under '${prefix}'. Author the clamp against the model's own columns.`,
          'unsupported_clamp',
        );
      }
      if (isRelationNode(node))
        for (const inner of [node.condition, node.filter] as (Condition | undefined)[])
          if (inner !== undefined && clampRefs(inner).escaping !== null)
            throw new LensRefusal(
              `narrowRule: cannot re-root a relation clamp on '${node.field}' under '${prefix}': ` +
                `'${clampRefs(inner).escaping}' inside it reads the row being re-rooted. Anchor such clamps at the relation's own model.`,
              'unsupported_clamp',
            );
      const moved = paths
        ? mapLeafSources(node, (source) =>
            hasPath(source) ? { ...source, path: `${prefix}.${source.path}` } : source,
          )
        : node;
      return { ...moved, field: `${prefix}.${node.field}` };
    },
    // A relation node's `filter` is relative to its elements, not to the anchor.
    below: () => false,
  });

// Gathers the (re-rooted) wheres for each traversed relation hop so they can be AND-ed
// with the rule at the current anchor. To-many hops have no scalar path to AND against —
// their clamp must be row-scoped via an arrayOperator condition — so reaching one here
// (a to-many with a clamp but no condition anchor) fails closed rather than dropping it.
type HopClamp = { prefix: string; clamps: Condition[] };

const hopClamps = (policy: Policy | null, hops: RelationHop[]): HopClamp[] => {
  if (!policy) return [];
  return hops.flatMap((hop) => {
    const effect = resolveVisit(policy, hop.map, hop.model, hop.relPath);
    if (effect.whereClauses.length === 0) return [];
    if (hop.isList) {
      throw new LensRefusal(
        `narrowRule: cannot enforce a to-many relation clamp on '${hop.prefix}' without an ` +
          `arrayOperator condition to anchor it (row-scoped). Traverse '${hop.prefix}' via an ` +
          `array operator (any/all/none/...) so the clamp can be injected safely.`,
        'unsupported_clamp',
      );
    }
    return [
      {
        prefix: hop.prefix,
        clamps: effect.whereClauses.map((where) => prefixConditionFields(where, hop.prefix)),
      },
    ];
  });
};

const collectHopWheres = (policy: Policy | null, hops: RelationHop[]): Condition[] =>
  hopClamps(policy, hops).flatMap((hop) => hop.clamps);

// A scope is a visit the walk reached (carrying its own policy), or null inside a Json value.
type Scope = (MapVisit & { policy: Policy }) | null;

// The relation hops a ref crosses from the scope it names, and the visit it ends on. Clamps
// re-root under the ref's own scope prefix (`$.` is the node's own scope, so none).
const hopsAt = (
  ref: string,
  scopes: readonly Scope[],
): { hops: RelationHop[]; end: Scope; policy: Policy | null } => {
  const target = readScopeRef(ref, scopes);
  if ('outOfBounds' in target)
    throw new LensRefusal(`narrowRule: ${target.outOfBounds}`, 'scope_out_of_bounds');
  if (!target.scope) return { hops: [], end: null, policy: null };
  const prefix = ref.slice(0, ref.length - target.path.length);
  const walked = relationHops(
    target.scope.policy.lens.maps,
    target.scope,
    target.path,
    prefix === '$.' ? '' : prefix,
  );
  return {
    hops: walked.hops,
    end: walked.end ? { ...walked.end, policy: target.scope.policy } : null,
    policy: target.scope.policy,
  };
};

// A value ref's hop clamps. A bare one reads the outermost scope (`scopes[0]`), equivalent to
// `${'$'.repeat(scopes.length)}.${ref}`.
const refHopWheres = (ref: string, scopes: readonly Scope[]): Condition[] => {
  const walked = hopsAt(parseScopeRef(ref) ? ref : `${'$'.repeat(scopes.length)}.${ref}`, scopes);
  return collectHopWheres(walked.policy, walked.hops);
};

// Where a node's field leads: every relation hop it crosses (each may carry a clamp), and the
// scope its `condition` / `filter` read at — the relation's visit when its last segment is one,
// an open scope for a relation node over a Json array.
const anchorOf = (
  node: Record<string, unknown>,
  scopes: readonly Scope[],
): { hops: RelationHop[]; below: Scope; policy: Policy | null } | null => {
  if (isLogicalNode(node) || typeof node.field !== 'string' || node.field === '') return null;
  const { hops, end, policy } = hopsAt(node.field, scopes);
  return { hops, below: end, policy };
};

// Re-anchor a lens's root `where` when `narrowRule` runs with `outerLenses`: its root row sits at
// `scopeDepth` (1 for the inner lens, 2 for the immediate outer, ...) instead of `scopes[0]`.
// Bare value `{ path }` refs (which read the clamp's own root row), top-level fields of an outer
// clamp, and `$`-refs targeting the clamp's root shift to `${'$'.repeat(d + scopeDepth)}.`.
const reanchorRootClamp = (cond: Condition, scopeDepth: number): Condition => {
  const reanchor = (ref: string, d: number, isField: boolean): string => {
    const parsed = parseScopeRef(ref);
    if (!parsed) {
      if (isField) return d === 0 && scopeDepth > 1 ? `${'$'.repeat(scopeDepth)}.${ref}` : ref;
      return `${'$'.repeat(d + scopeDepth)}.${ref}`;
    }
    return parsed.depth === d + 1 ? `${'$'.repeat(d + scopeDepth)}.${parsed.path}` : ref;
  };
  return mapCondition<number>(
    cond,
    {
      rewrite: (node, d) => {
        if (isLogicalNode(node)) return node;
        const withSources = mapLeafSources(node, (source) =>
          hasPath(source) ? { ...source, path: reanchor(source.path, d, false) } : source,
        );
        if (typeof withSources.field !== 'string' || withSources.field === '') return withSources;
        const field = reanchor(withSources.field, d, true);
        return field === withSources.field ? withSources : { ...withSources, field };
      },
      below: (_node, d) => d + 1,
    },
    0,
  );
};

// Injects each clamp at its anchor. A relation node (array or aggregate) whose field ends on a
// relation gets that relation's clamps row-scoped: AND-ed into its `condition`, or — for `all`, a
// window, or a node with no `condition` (a count, an aggregate, emptiness) — into its `filter`,
// which drops out-of-scope rows before anything else reads them; relations its `orderBy` or
// `aggregate.field` cross add their clamps there too. Every other hop's clamp — on the field, or
// on a value-side ref (`path`, an offset, an amount) — is re-rooted under the hop and AND-ed with
// the node.
/** A rule's clamps injected at their anchors, the rule read from `root` under `policy`. */
export const narrowAt = (
  rule: Condition,
  policy: Policy,
  root: MapVisit,
  outerScopes: readonly Scope[] = [],
): Condition =>
  mapCondition<readonly Scope[]>(
    rule,
    {
      below: (node, scopes) => {
        const anchor = anchorOf(node, scopes);
        if (!anchor) return false;
        if (anchor.below) return [...scopes, anchor.below];
        return isRelationNode(node) ? [...scopes, null] : false;
      },
      after: (node, scopes) => {
        const anchor = anchorOf(node, scopes);
        if (!anchor) return node as Condition;
        const valueWheres = valueRefs(node).flatMap((ref) => refHopWheres(ref, scopes));
        const below = anchor.below;
        if (!below || !isRelationNode(node))
          return wrapWithWheres(
            underHopClamps(node as Condition, hopClamps(anchor.policy, anchor.hops)),
            valueWheres,
          );
        const clamps = [
          ...resolveVisit(below.policy, below.mapName, below.modelName, below.relPath).whereClauses,
          ...collectHopWheres(
            below.policy,
            elementRefs(node).flatMap(
              (ref) => relationHops(below.policy.lens.maps, below, ref).hops,
            ),
          ),
        ];
        const filterFirst =
          node.condition === undefined ||
          node.arrayOperator === ArrayOperator.all ||
          hasWindow(node as WindowFields);
        const out: Record<string, unknown> = { ...node };
        if (clamps.length && filterFirst)
          out.filter = allOf([
            ...(node.filter !== undefined ? [node.filter as Condition] : []),
            ...clamps,
          ]);
        else if (clamps.length) out.condition = allOf([...clamps, node.condition as Condition]);
        return wrapWithWheres(
          underHopClamps(out as Condition, hopClamps(anchor.policy, anchor.hops.slice(0, -1))),
          valueWheres,
        );
      },
    },
    [...outerScopes, { ...root, policy }],
  );

/** A rule with the lens's clamps (`where`s) injected at their anchors: each outer lens's and the
 *  inner lens's root clamps around it (re-anchored when `outerLenses` is given), each relation's
 *  where the rule descends into it — under an `all`, into its window `filter`. */
export const narrowRule = (
  rule: Condition,
  lensOrNarrowing: Lens | LensNarrowing,
  options?: LensRuleOptions,
): Condition => {
  const policy = resolvePolicy(lensOrNarrowing);
  const root = lensRootScope(policy);
  const rootEffect = resolveVisit(policy, root.mapName, root.modelName, []);
  const outerScopes = outerLensScopes(options?.outerLenses);

  // First rewrite the rule, injecting where clauses at their anchors.
  const rewritten = narrowAt(rule, policy, root, outerScopes);

  // Then wrap with root-anchored where clauses (root.where +
  // mapDefaults[lens.mapName].models[lens.model].where) for every outer lens and the inner lens.
  if (outerScopes.length === 0) return wrapWithWheres(rewritten, rootEffect.whereClauses);
  const outerRootWheres = outerScopes.flatMap((outer, index) => {
    const scopeDepth = outerScopes.length - index + 1;
    return resolveVisit(outer.policy, outer.mapName, outer.modelName, []).whereClauses.map(
      (where) => reanchorRootClamp(where, scopeDepth),
    );
  });
  const innerRootWheres = rootEffect.whereClauses.map((where) => reanchorRootClamp(where, 1));
  return wrapWithWheres(rewritten, [...outerRootWheres, ...innerRootWheres]);
};
