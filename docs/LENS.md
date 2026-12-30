# Lens deep-dive guide

> The Lens primitive. For library basics (operators, `check()`,
> `toPrisma()`, `toSql()`, bridges, multi-source data evaluation), see the
> [README](../README.md).

## 1. Why Lens exists

AI-authored rules over multi-tenant data need a safety boundary that's
*declarative*, not application code. If the SDK or the model can see every
field on every model and write a `where: tenantId = "other-tenant"` predicate,
no amount of code review will stop the next prompt from doing it. Lens is that
boundary: a schema-aware view layer that says, declaratively, "this is what's
visible, and these are the rows in scope, *anywhere this model is reached.*"
`validateRuleInLens` is the gatekeeper. `narrowRule` is the composer that
injects the scope where clauses at the *right anchor points* in the rule tree
so the resulting query/check operates only on rows the lens admits.

### Layers only get darker

A lens is a stack of filters. Each layer may only narrow what the layers above it show, never
widen it, so layers compose and the result is monotonic: adding a layer can only take away.
Stacking layers is the point. A layer's `where` is a **clamp**: a row is hidden unless it
holds, so a clamp only ever narrows; it never grants access.

**A layer has everything the layer above gave it. What it takes away binds whoever reads through
it — the layer's own user and every layer below — never the layer's own definitions.** Everything
a layer writes — a `where`, an `orderBy`, a source's `where`, `label` or `groupBy` — reads its
parent's surface in full, untouched by the same layer's own clamps and hiding. So a layer may
clamp on, or order by, a column or relation it hides or clamps itself. Its user's rules, and the
layer after it, may not: for them it is gone.

For clamps that means: layer
k's `where` reads through the clamps of layers 1…k−1, as a user rule reads through every layer.
A clamp means "the readers below me can't see these rows", not "I can't". Carrying a later clamp
into an earlier `where` would break the rule above: hiding rows inside a `none` or an `empty` makes
more parents pass, so the later layer would widen what the earlier one admitted.

A caller's SQL join has no layers: its ON holds every clamp on the relation at once. So in
`toLensWhereSql(lens, { columns, tables? })`, when a to-many relation is absent from `tables` and
the root's `where` reads it on the caller's LEFT JOIN (`notEmpty` and `any` only — see the README),
compiling throws when one of that relation's clamps (its path `where` or its model's default) sits
in the `where`'s own layer or a later one. Put the relation's clamps in a narrowing above the
`where` that reads them (or name the relation in `tables` for a subquery); then the ON is exactly
what `check()` reads that `where` through.

One stack answers every posture, and every layer filters every posture:

| Posture | Calls |
| --- | --- |
| reason | the gate: `validateRuleInLens`, and `toPrisma` / `toSql` with `{ lens }` |
| fetch | `toPrisma(true, { lens })` + `toLensSelect` + `projectRows` |
| read | `readLensValue` |

Postures may differ in what they see: clamps reason over columns a viewer never gets back, and
`projectRows({ keepClampColumns: true })` output is for an in-memory re-check only.

Each layer works on its parent's projection: it may only mention — pick, omit, restate, clamp
on — what its parent shows. The base lens is the menu: every column and relation its maps declare;
a relation stays off until the first narrowing turns it on.

What one layer may do, given the layers above it (layer 1 is the first narrowing over the base):

| Part | Composes | A layer may |
| --- | --- | --- |
| `picks` / `omits` / `enumPicks` / `enumOmits` | intersect (omits union) | only hide more; naming what an ancestor hid is an error. `picks` names columns only (a relation in it is `wrong_kind`); `omits` may name a relation, beside `picks` too |
| `relations` (turning on) | exposed₁ = layer 1 turns it on ∧ ¬ layer 1 hides it; exposedₖ = exposedₖ₋₁ ∧ ¬ layer k hides it | layer 1: turn on any relation, along the path (`root.relations`) or at a model default (`mapDefaults…models.M.relations`). Later layers: hide it with `omits`, or restate one the parent shows to narrow that hop (else `not_visible`); a restatement hides nothing else |
| model-default relations | a tree under each spelled node: each model once, at its nearest reach (ties: earlier parent, then field order) | spell under `root.relations` to reach a model another way; every posture walks the same tree |
| `where` clamps | AND at their anchor | only add. A later layer's clamp is checked by one function — the gate over its parent's surface, every hop and the column at its end — at every visit it applies to (the shown visits, and the ones a layer-1 clamp or source crosses), by `validateNarrowing` and by every runtime posture alike. Layer 1's may read any relation on the schema; a later layer's only what its parent shows — refused by `validateNarrowing`; at runtime the gate refuses it and every other posture throws rather than apply it. A bare value `path` reads the root row, so only `root.where` may hold one; a relation clamp or a model default uses a literal, a bind, or a `$` scope ref (`invalid_value_source`, and a runtime throw) |
| `sources` `where` / `label` / `groupBy` | `where` ANDs; a later `label` wins; a later `groupBy` restates the axes in force (others are `not_visible`: they would regroup the options the parent shows) | the `where` is a clamp (as above); a layer declaring a labelled source (on a path, via `mapDefaults`, or via a new `from: 'mapDefaults'` pointer) shows both the key and its label, or neither (`invalid_source`), and shows every `groupBy` axis whenever the key is shown. A later layer that hides a label shuts the source; hiding an axis drops grouping alone |
| `from: 'mapDefaults'` pointers | — | escape only their own layer's path clamps; every other layer's still apply |

`clampLens(lens, clamps)` puts clamps where they may read the whole schema: it ANDs a
`root` where, and per-map model-default wheres and source wheres, into the first narrowing over
the base lens (adding one over a bare lens) and keeps every later layer as it was.

```ts
// A delivery clamp on columns the caller's viewer layer hides
const deliverable = clampLens(lens, { root: { where: { field: 'deletedAt', operator: 'notExists' } } });
```

## 2. Two kinds of narrowing

The most important thing to internalize: a `LensNarrowing` contains two distinct
kinds of narrowing, with different concerns. Mixing them up is the fastest way
to write a lens that "works" but leaks scope.

### Schema narrowing — what's *visible*

`picks` / `omits` / `enumPicks` / `enumOmits` control the **type surface**. The
SDK, the AI, the OpenAPI emission — none of them can *mention* a narrowed-away
field or enum value. `projectLens(lens)` produces the path-keyed projection
that reflects this surface, with each shown path getting its own resolved
narrowing.

### Data narrowing — which *rows* are in scope

`where` is a SQL-like filter clause. The field stays visible in the type
surface, but only rows satisfying the `where` are admitted into evaluation.
Filter-first semantic: the rule runs against the filtered set, not the raw
table.

### Same model, different concerns

```ts
import type { LensNarrowing } from '@inixiative/json-rules';
import { Operator } from '@inixiative/json-rules';

// SCHEMA narrowing — `deletedAt` is gone from the visible surface
const surfaceNarrowing: LensNarrowing = {
  parent: lens,
  root: { omits: ['deletedAt'] },
};

// DATA narrowing — `deletedAt` is still visible, but only rows with
// deletedAt = null are in scope
const scopeNarrowing: LensNarrowing = {
  parent: lens,
  mapDefaults: {
    prisma: {
      models: {
        User: { where: { field: 'deletedAt', operator: Operator.isEmpty } },
      },
    },
  },
};
```

The surface narrowing means a rule like `{ field: 'deletedAt', operator: 'exists' }`
will be rejected by `validateRuleInLens` (the field isn't in the projected
surface). The scope narrowing leaves the field visible but guarantees that every
rule executed against the lens runs over non-deleted rows.

### Sources — how a *shown* field is filled

`sources` is the third thing a node says, and it is neither of the two above: it hides nothing
and scopes no row a rule reads. It decorates a field the lens already shows with where its values
come from — the option set a picker offers, each with a display `label` — and, on a key, it is how
a rule names a row. Schema narrowing puts a field on the surface; the source says how to hydrate
it. They are two answers, never two ways of doing the same thing:

```ts
const narrowing: LensNarrowing = {
  parent: lens,
  root: {
    relations: {
      tag: {
        picks: ['id', 'name'],               // on the surface: a rule may read both
        sources: { id: { label: 'name' } },  // how `id` is offered: shown by name, stored by id
      },
    },
  },
};
```

- **A source is offered only on a field the lens shows.** A source declared on a hidden field
  does nothing: `toSourceQueries` returns no query for it, `projectLens` lists neither the field nor
  the source, and `validateRuleInLens` refuses a rule on the field (`not_in_lens`). An unlabelled
  source (`sources: { id: true }`) needs only its own column. To let a rule name a row, show the
  key *and* declare its source.
- **A shown key with no source can be read, and nothing more.** A rule may compare it, but the
  lens offers no values for it and no label, and `describeRuleSources` reports nothing the rule
  names there.
- **A labelled source moves as a pair.** The layer that declares a labelled source (on a path, via
  `mapDefaults`, or by pointing at `mapDefaults` for the first time) must show both the key and its
  label, or neither (`invalid_source`). Declared `groupBy` axes on a shown sourced column must also
  be shown.
- **Rules compare the key, not the label (`jsonRules.lens.strictSources`, default `true`).**
  `validateRuleInLens` and the `{ lens }` compilers refuse rules that compare a source's label
  (`source_label_not_comparable`) — on either side (LHS, RHS `path` / `offset` / magnitude refs,
  aggregate comparisons, scalar-list array rules, and dotted labels) — so stored rules always carry
  ids that `describeRuleSources` tracks and renames never break them:

  | Expression | Under `strictSources: true` | Why |
  | --- | --- | --- |
  | `{ field: 'tag.id', operator: 'equals', value: 't1' }` | allowed | compares the key (`describeRuleSources` reports `'t1'`) |
  | `{ field: 'tag.name', operator: 'exists' }` (or `notExists`, `isEmpty`, `notEmpty`, literal `null`) | allowed | presence check, no row identity |
  | `{ field: 'tag.name', operator: 'equals', value: 'vip' }` | refused (`source_label_not_comparable`) | tells the caller to compare `tag.id` instead |
  | lens or source `where` on `tag.name`, window `orderBy` on `tag.name`, `describeValue` path/aggregate reads | allowed | defines a surface, orders rows, or reads display text |

  Once a layer with a shown key declares a label, that label stays blocked in every layer below —
  even if a later layer hides the key, shuts the source, or relabels it. Ephemeral one-off filters
  (never saved rules) may relax the check with
  `engineGlobals.with({ 'jsonRules.lens.strictSources': false }, fn)`.
- **A later layer that hides the label shuts the source,** as `false` does (below). It offers
  nothing, never keys with no label. The key stays readable, and `describeRuleSources` still reports
  what a rule names there. A layer below may offer the key again, under a label its parent shows
  (`invalid_source`). Hiding the key drops the source and leaves the label readable. Hiding a
  `groupBy` column drops the grouping alone. None of these is a narrowing error, unless the layer
  that hides the column also declares that label or axis again (`invalid_source`).
- **A later layer narrows a source away; the caller never does.** It may AND a `where` onto the
  source, shut it (`sources: { id: false }`, an eligibility no row meets), hide its field, or add
  a source to a field its parent shows and did not source. "Selectable above, not selectable
  here" is a layer, never a flag or a filter beside the lens. Shutting a source closes the picker,
  not the field: a rule still reads it, as it reads any shown key with no source. To close the
  field to rules, hide it (`omits`, on the path or on the model default for every visit).
- **A stored key is shown back through the same source.** `projectLens(lens, { sourceValues })`
  attaches each sourced field's `{ value, label }` options, so a screen that shows the keys a rule
  or a draft holds reads their labels from the source that offered them, not from a second query.
  Options fetched under a wider lens don't reopen a shut source, or bring back a label, an axis or
  an enum value a later layer hides; in the `by: 'model'` form each path adds only what it offers.
  A later `where` is not applied to them: it needs the rows, so fetch again under that lens.
- **A consumer that needs a column the lens hides widens the lens, from the top layer down.** A
  later layer cannot pick what its parent hides (`not_visible`). A rule validated under a second,
  wider lens built beside the one a surface serves is not valid under the lens everything else
  reads through.

The option-set functions (`toSourceQueries`, `materializeSources`, the two kinds of source) are in
the README, "Option Sources".

### Relations — fields, off by default

A relation is a field, and it is off until the first narrowing over the base lens turns it on.
A bare lens reads its anchor model's own columns and nothing else. Without this, a lens that
shows `org` would hand a rule the full map any model reaches — `org.parent.users.org…`, back and
forth through every relation.

Two ways to turn one on, both through the relation object, never `picks`:

```ts
const n: LensNarrowing = {
  parent: lens, // anchor: User
  // along the path: org at the root, parent at org
  root: { relations: { org: { relations: { parent: {} } } } },
  // at the model default: users wherever Org is visited, unless User is already on the path
  mapDefaults: { prisma: { models: { Org: { relations: { users: {} } } } } },
};
// accepted: org.name, org.parent.name, { field: 'org', operator: 'exists' }
// refused (not_in_lens, walkLensPath 'hidden'): posts.title, org.parent.parent.name,
//   org.users.name (User, the anchor, is already on the path; spell it to reach it)
```

The relation object carries that hop's narrowing — `where`, `picks` / `omits` of the target's
columns, further `relations`. On a model default it narrows the hop wherever the model is
visited, and may nest (`Org.relations.users.relations.posts` turns posts on below Org.users only).

**The model defaults grow a tree.** From each spelled node — the anchor, and every path spelled
under `root.relations` — the first narrowing's model-default turn-ons are followed breadth-first,
and each model is included at most once: at its nearest reach (fewest hops), ties going to the
earlier parent and then to the relation declared first in the map. A model already on the
spelled path, or earlier in that tree, is not entered again. Anything outside the tree is reached
by spelling it under `root.relations`; a spelled node is always followed and grows its own tree.
A model default's nested relation object (`A.relations.m.relations.r`) applies wherever the edge
it hangs from is crossed — along a tree edge or a spelled one — and nowhere else.

```ts
// A has p → P and q → Q; both P and Q have t → T. All turned on at the defaults:
mapDefaults: { app: { models: { A: { relations: { p: {}, q: {} } },
                                 P: { relations: { t: {} } }, Q: { relations: { t: {} } } } } }
// T is reached once, by p (declared before q): 'p.t.id' resolves, 'q.t.id' is hidden.
// Spell it to reach it another way:
root: { relations: { q: { relations: { t: {} } } } }      // now 'q.t.id' resolves too
```

Anchored at User with `User.org`, `User.posts`, `Org.users`, `Org.parent` and `Post.author` on at
the defaults: `org.name` and `posts.title` resolve (`posts.title` addresses through the to-many
`posts`; a rule reads it under an array rule on `posts`, see
[Address vs cross](#address-vs-cross-to-many-relations)); `org.users`, `org.parent` and `posts.author`
do not (User and Org are already in the tree). `org: { relations: { users: {} } }` spells
`org.users`, and below it the defaults grow again (`org.users.posts`). Every posture walks this
same tree — the gate, `walkLensPath`, `readLensValue`, `lensVisit`, `narrowRule`, `{ lens }`
compiles, `projectLens` (both modes), the sources, `validateNarrowing` and `toLensSelect` — so
they agree exactly, and each stays within (spelled nodes × models) visits. Nothing is kept from one
call to the next, so a lens or narrowing edited in place reads fresh.

What turning on governs:

- **Everything a rule reads.** A `field`, a value-side `path` or `$` ref, an offset or magnitude
  ref, an `orderBy` / aggregate field, and presence tests (`exists` / `notExists`) on the relation
  itself. A relation that is off is `hidden` — `walkLensPath` reports it, `readLensValue` refuses
  with reason `hidden`, the gate with `not_in_lens`, and `toPrisma` / `toSql` `{ lens }` throw.
- **What a lens exposes and fetches.** `projectLens` lists a relation field only where it is on and
  follows only those; `toLensSelect` opens only those, and `projectRows` keeps only those.
- **Source labels and axes.** A dotted `label` or `groupBy` crosses only relations shown at every
  visit where the source is projected — a model source in `mapDefaults` included.
  Crossing a clamped relation also drops the options whose related row the clamp hides. That is the
  label's own effect, so it goes when a later layer sets its own `label`: the clamp hides the
  related row, never the row that offers the value, which every layer still shows. Omitting the
  relation hides the label, and shuts the source.

Later layers:

- **Narrow, never turn on.** A later layer may `omits: ['org']` (the next layer can't turn it back
  on), or restate `relations.org = { where }` to add a clamp on that hop — a restatement hides
  nothing else. Naming a relation its parent doesn't show is `not_visible`, and does nothing at
  runtime.
- **Clamp on what the parent shows.** A later layer's `where` (and source eligibility `where`)
  may cross only relations its parent shows; otherwise a delegate's clamp would probe what it
  can't see. Layer 1's clamps read the schema: a column layer 1 itself hides, a Json key and any
  relation are fine, a path the maps don't have is refused. `validateNarrowing` reports a clamp that crosses
  more; at runtime the gate refuses it (`not_in_lens`), and every other posture (`narrowRule`,
  `{ lens }` compiles, `toLensSelect`, `projectRows`, `readLensValue`, the sources) throws
  instead of applying it.
- **A source `where` narrows as a rule.** It is a clamp on the options and a surface a viewer
  reasons over, so each one is narrowed under the whole lens as `narrowRule` narrows a rule: an
  option never comes through a row any layer hides. A later layer's clamp on a relation a source
  reads thereby applies there — and is checked there, like any other.
- **Sources across a bridge over-fetch and re-check.** An in-memory check must over-fetch, never
  pre-filter, or the rules break. A source whose path, `where`, `label` or an axis reads across a
  bridge gets a real query for the local side, with what reads across the bridge folded to TRUE —
  its rows are a superset, candidates rather than options — and a `recheck`: the conjuncts the
  database couldn't decide (`true` when only the label or an axis crosses). Every bridged query
  carries one; no other query does. The query selects local columns and each bridge's local `on`
  key; the caller loads the far side onto each candidate under its bridge field, and
  `materializeSourceQuery(query, rows, { lens })` re-checks them and reads a bridged label or axis
  from the far side. A source past a bridge carries the clamps above it back across through the
  far model's bridge field. Candidates without the far side throw a `UsageError`.
  `materializeSources` still materializes a path source across a bridge from root rows holding
  the far side; a pointer goes through the query.
- **One posture code path.** `validateNarrowing` runs the postures the runtime runs — the
  projection by path and by model, `lensVisit` at every shown path, the source plans, the fetch
  select, and a rule reaching each shown visit narrowed — and reports each `LensRefusal` they
  raise as an issue. Nothing compiles there, so no binding, clock or literal is read: an unbound
  lens validates exactly as its bound runtime refuses (`ok` ⇔ no posture refuses).
- **A clamp reads its own row.** A scope ref that climbs out of the clamp (`$$.` at its top,
  `$$$.` one array down) is `scope_out_of_bounds` in `validateNarrowing`, and every posture throws.
- **A bare `path` in a clamp reads the root row.** Only `root.where` stands on it; in a relation
  clamp, a model default or a source's eligibility `where`, use a literal, a bind, or a `$` scope
  ref — otherwise `validateNarrowing` reports `invalid_value_source` and every posture throws.

## 3. The three anchor layers for `where`

The point of anchored composition is that a `where` does not
always belong at the *root* of the rule. It belongs anchored to the model it
describes — and `narrowRule` finds that anchor point and injects it there.

| Layer | Where it lives | Semantic |
| --- | --- | --- |
| Root | `root.where` | AND at the lens anchor visit. The path-specific home for "scope this lens's root model." |
| Model-intrinsic | `mapDefaults[X].models[M].where` | "Wherever model M appears in map X." Injected at every visit of M. |
| Path-specific descent | `root.relations[R]...where` | Only when the rule descends through R via the path-specific narrowings tree. |

A worked example. Lens root is `User`, with a `posts` relation to `Post`,
each of which has `comments` to `Comment`.

```ts
// Layer 1 — root-anchored, scopes the lens's anchor visit
const n1: LensNarrowing = {
  parent: lens,
  root: { where: { field: 'id', operator: Operator.equals, value: 'u1' } },
};

// Layer 2 — Comment-intrinsic: anywhere a comment is reached, only the
// non-deleted ones are in scope
const n2: LensNarrowing = {
  parent: lens,
  mapDefaults: {
    prisma: {
      models: {
        Comment: { where: { field: 'deletedAt', operator: Operator.isEmpty } },
      },
    },
  },
};

// Layer 3 — only the comments reached *via User.posts.comments* are scoped
const n3: LensNarrowing = {
  parent: lens,
  root: {
    relations: {
      posts: {
        relations: {
          comments: { where: { field: 'deletedAt', operator: Operator.isEmpty } },
        },
      },
    },
  },
};
```

`n2` is usually what you want for "soft-delete everywhere." `n3` is what you
want when a different path to the same model has different visibility rules.
For "scope the lens itself" use `n1` (`root.where`).

## 4. The `all` operator filter-first trick

This is the case anchored composition exists for. Consider:

- Schema: `User { comments: Comment[] }`, `Comment { body, deletedAt }`.
- Lens scope: `root.relations.comments` declared, `mapDefaults.prisma.models.Comment.where = { deletedAt isEmpty }`.
- User rule: `comments.all(body matches /foo/)`.

**The intent**: "Every comment that the user can see matches `foo`." The
deleted comments are not "what the user can see," so they should be filtered
out before the `all` check.

### Naive AND injection — wrong

Same setup, but the lens-level scope is `mapDefaults.prisma.models.Comment.where = { deletedAt isEmpty }`.

```ts
// `{ all: [scope, original] }` inside the comments arrayRule.condition:
{
  field: 'comments',
  arrayOperator: 'all',
  condition: {
    all: [
      { field: 'deletedAt', operator: 'isEmpty' },     // scope
      { field: 'body', operator: 'matches', value: 'foo' }, // user
    ],
  },
}
```

This reads: "every comment is both non-deleted AND matches foo." A single
deleted comment fails the `all` — even though deleted comments are explicitly
out of scope. The scope semantic is broken.

### Filter-first via the window `filter` — right

`narrowRule` injects the `all` clamp into the array rule's window `filter`, not its condition:

```ts
{
  field: 'comments',
  arrayOperator: 'all',
  filter: { field: 'deletedAt', operator: 'isEmpty' },            // scope → window filter
  condition: { field: 'body', operator: 'matches', value: 'foo' }, // untouched user condition
}
```

`check` applies the window (`filter`, then any `orderBy`/`take`/`skip`) to the array **before**
evaluating the `all` condition, so out-of-scope rows are dropped first and never participate — the
intuitive "every *in-scope* comment matches foo." The scope *is* the filter.

### Truth table

For a single row, `comments.all(body matches foo)` with
`Comment.where = deletedAt isEmpty`:

| `deletedAt` | in the filtered set? | `body matches foo` | result |
| --- | --- | --- | --- |
| empty (in scope) | yes | match | participates, passes |
| empty (in scope) | yes | no match | participates, fails → `all` fails |
| non-empty (deleted) | no (dropped by `filter`) | — | does not participate |

Deleted rows simply don't participate. A naive `all(scope ∧ user)` instead rejects
the user's data over rows they weren't even asking about.

`toPrisma` compiles a window that is only a `filter` (no `orderBy` / `take` / `skip`) by folding
it into the rule: `all` becomes "no row in scope breaks the condition", through the exact
complement of the condition (with the NULL arm where the map declares the column
`isRequired: false`); `any`, `none`, counts and aggregates take
`filter AND condition`. A `filter` beside `orderBy` / `take` / `skip` stays check-only, and
`toSql` compiles no relation arrays.

### Why not a per-row implication?

A previous approach realized the clamp as a per-row implication *inside the condition* —
`all(¬scope ∨ user)`, via an internal `negate()`. It was unsound two ways:

- **Under a window** (`orderBy`/`take`/`skip`): `check` applies the window to the *raw* array
  first, so an out-of-scope row could occupy the `take` slot and then be exempted by `¬scope` — a
  **clamp bypass** (the lens narrowing silently leaks).
- **Under partial comparison semantics**: `negate` of an ordered comparator (`score > 0` →
  `score <= 0`) is not a true complement when the field is missing — both return false — so an
  out-of-scope row is wrongly forced through the user condition.

Injecting into the `filter` avoids both: there is no `negate`, so no operator needs an inverse (a
`startsWith` clamp just works), and the window can't reorder around the scope. The trade-off is
that the clamp rides a window `filter`: `toPrisma` folds a filter-only window into the rule (see
above), and `toSql`, which compiles no relation arrays, refuses it — `describeRule` reports
`['check', 'toPrisma']` (`['check']` for a clamp with no Prisma form, such as `matches`).

The same `filter` injection serves any relation node that has a window (`filter`, `orderBy`,
`take` or `skip`) or no `condition` (a count, an aggregate, an emptiness check). The other array
operators (`any`, `none`, `atLeast`, `atMost`, `exactly`) with a `condition` and no window, and
`aggregate.condition`, use plain AND injection — filter-first is already preserved by the
operator's own meaning.

## 5. Composition rules

Composition across narrowing layers is **pure intersection**. Each layer can
only further restrict what the layers above admit.

- `picks`: intersected — a field has to survive *every* layer's picks to remain visible
- `omits`: union — anything any layer omits is gone
- `enumPicks`: per-field intersection
- `enumOmits`: per-field union
- `where`: collected and AND'd at the anchor (across all layers contributing a where to the same anchor)
- `mapDefaults` + path-specific intersect cleanly: both apply, both narrow
- `relations`: turned on by the first narrowing only (its path tree and model defaults); every
  layer's `omits` hides one. A later layer's relation object restates a relation its parent shows
  to narrow that hop, and hides nothing else.

`validateNarrowing()` enforces strict inheritance at construction time. Each
layer can mention only items still visible from layers above *plus same-layer
defaults*. A chained narrowing that re-picks an ancestor-omitted field is an
error:

```ts
validateNarrowing(child);
// { ok: false, errors: [{ path: 'root.picks', code: 'not_visible', message: "'password' was omitted by ancestor" }] }

assertValidNarrowing(child);
// throws:
// validateNarrowing:
// root.picks: 'password' was omitted by ancestor
```

Relations work the same way: a later layer that names a relation its parent doesn't show is an
error, and `picks` naming a relation is one too.

```ts
// withOrg = { parent: lens, root: { relations: { org: {} } } }
validateNarrowing({ parent: withOrg, root: { relations: { org: { relations: { parent: {} } } } } });
// { ok: false, errors: [{ path: 'root.relations.org.relations', code: 'not_visible', ... }] }
validateNarrowing({ parent: lens, root: { picks: ['id', 'org'] } });
// { ok: false, errors: [{ path: 'root.picks', code: 'wrong_kind', ... }] }
```

A name that would narrow nothing is an error too: a key no layer, node or source takes, and
`enumPicks` / `enumOmits` on an enum whose values the map doesn't list.

```ts
validateNarrowing({ parent: lens, root: { omit: ['password'] } }); // `omits` was meant
// { ok: false, errors: [{ path: 'root.omit', code: 'unknown_key', ... }] }
```

The codes are `unknown_key`, `not_in_lens`, `not_visible`, `conflicting_selection`, `wrong_kind`,
`value_not_allowed`, `invalid_source`, `invalid_order_by` and `invalid_binding`, plus the lens gate's
own codes for a `where`.

The strict check means you find bad lens code at construction, not at query
time with a silently empty result.

`projectLens()` is the projection primitive. A model-keyed projection can't
represent "User looks different at `sourceUser` vs `targetUser`": two sibling
relation paths targeting the same model collapse into one entry. `projectLens`
returns a plain `Record<dottedPath, ProjectedVisit>`, so each shown path keeps
its own resolved narrowing. See section 10 for the API.

## 6. Defaults vs path-specific

`mapDefaults` applies *wherever* a model or enum appears. Path-specific applies
*only* on the path you declared. The examples assume the lens's first narrowing turned on
`manager`, `posts` and `posts.author` (relations are off by default, §2); a relation that is off
has no visit at all.

```ts
// Schema: User has manager (User) and posts (Post[]); Post.author is User
const map: FieldMap = {
  models: {
    User: {
      fields: {
        id: { kind: 'scalar', type: 'String' },
        password: { kind: 'scalar', type: 'String' },
        manager: { kind: 'object', type: 'User' },
        posts: { kind: 'object', type: 'Post', isList: true },
      },
    },
    Post: {
      fields: {
        id: { kind: 'scalar', type: 'String' },
        author: { kind: 'object', type: 'User' },
      },
    },
  },
};
```

### `mapDefaults[X].models[M]` — everywhere M appears in map X

```ts
const n: LensNarrowing = {
  parent: lens,
  mapDefaults: {
    prisma: {
      models: { User: { omits: ['password'] } },
    },
  },
};
// password is invisible at the root visit (User),
// at User.manager (User again), AND at User.posts.author (User again).
```

### `root` — only at the lens anchor visit

```ts
const n: LensNarrowing = {
  parent: lens, // anchor model = User
  root: { omits: ['password'] },
};
// Hides password only on the lens's root User visit. User reached via
// .manager or .posts.author still has password visible.
// (Use mapDefaults.prisma.models.User for "everywhere" semantics.)
```

### `root.relations[R]...` — only when descending into R

```ts
const n: LensNarrowing = {
  parent: lens,
  root: {
    relations: {
      posts: {
        relations: {
          author: { omits: ['password'] }, // only on the .posts.author User visit
        },
      },
    },
  },
};
// User.manager still has password visible. User.posts.author does not.
```

## 7. Per-model and per-type enum narrowing

Enum value visibility composes from up to five sources, intersected per field (the first
two are one base set: a field's own `values` replaces the registry, it is not intersected
with it):

1. The registry — `FieldMap.enums[enumType]` (declared once per source)
2. The per-field override — `FieldMapEntry.values` (when set, it is the field's base set
   in place of its type's registry — useful for narrow-purpose fields)
3. `mapDefaults[X].enums[enumType]` — narrow the enum *type* (applies to every
   field of that type in map X)
4. `mapDefaults[X].models[Y].enumPicks/enumOmits[field]` — per-field on a default
   model (applies wherever Y appears in map X)
5. `enumPicks` / `enumOmits` on `root` or `root.relations[...]` — per-field
   path-specific

```ts
const map: FieldMap = {
  models: {
    User: { fields: { role: { kind: 'enum', type: 'UserRole' } } },
    Audit: { fields: { targetRole: { kind: 'enum', type: 'UserRole' } } },
  },
  enums: {
    UserRole: ['admin', 'member', 'owner', 'guest'], // registry: source of truth
  },
};

// (3) mapDefaults.prisma.enums.UserRole.omits=[guest] — narrows the registry to
// admin/member/owner everywhere in this map.
// (4) mapDefaults.prisma.models.User.enumOmits.role=[owner] — drops owner from
// User.role wherever User appears.
// (5) root.enumPicks.role=['admin'] — at the lens anchor's User visit, picks admin only.
const n: LensNarrowing = {
  parent: lens,
  root: { enumPicks: { role: ['admin'] } },
  mapDefaults: {
    prisma: {
      enums: { UserRole: { omits: ['guest'] } },
      models: { User: { enumOmits: { role: ['owner'] } } },
    },
  },
};
// User.role allowed at root visit = registry ∩ mapDefaults.enums ∩ mapDefaults.models.User.enumOmits ∩ root.enumPicks
//   = ['admin','member','owner','guest'] ∩ ['admin','member','owner'] ∩ ['admin','member'] ∩ ['admin']
//   = ['admin']
// Audit.targetRole is untouched by layers 4 & 5; gets registry ∩ mapDefaults.enums
//   = ['admin','member','owner'].
```

Validation enforces this layering at construction time (`validateNarrowing`):
layer 5 picks can't reference values omitted by layer 4 or 3 or by ancestor's
same-position layer-5 narrowing. Layer 4 picks can't reference values an ancestor
narrowing's layer 3 or 4 omitted; within one narrowing, a layer-4 pick of a value its own
layer 3 omits is not reported, and the value is intersected away. `v2_1.validateNarrowing.test.ts`
covers the root-level picks.

### Surfacing the narrowed enum to a builder/SDK

`projectLens` materializes the per-field allowed set onto `FieldMapEntry.values`
on each visited field at each path, with every enum source above
composed. The consumer reads it directly:

```ts
const projection = projectLens(lens);
const allowed = projection.User?.fields.role?.values ?? [];
```

Each path key gets its own resolved field set, so path-specific enum divergence
is preserved (e.g. `User.role` picks `['admin']` at root and `['member']` via
`posts.author` — each path's allowed values stand on their own, no leakage).

`validateRuleInLens` rejects rule values not in the resolved set — leaf
rules, plus inside `all`/`any`/`if`/`arrayRule.condition` (it recurses with
model-context awareness so a value like `users.any(role equals 'GHOST')`
correctly resolves against `User.role`, not the lens root).

## 8. The complete type shape

```ts
import type { Condition } from '@inixiative/json-rules';

/** A schema map: models keyed by name, plus an optional enum registry
 *  scoped to this source. In multi-source setups (Prisma + Salesforce + CRM)
 *  each FieldMap carries its own enums so namespaces don't collide. */
type FieldMap = {
  models: Record<string, ModelEntry>;
  enums?: Record<string, readonly string[]>;
};

/** Per-source set of FieldMaps + cross-source bridges. */
type FieldMapSet = {
  maps: Record<string, FieldMap>;
  bridges?: Bridge[];
};

/** A Lens anchors a FieldMapSet at a specific (mapName, model). */
type Lens = FieldMapSet & {
  mapName: string;
  model: string;
};

/** Narrowing applied wherever a model appears (intrinsic to the model). Its `relations` turn
 *  relations on wherever the model is visited (first narrowing only). */
type ModelDefaultNarrowing = {
  picks?: string[];                                       // schema: keep only these fields
  omits?: string[];                                       // schema: drop these fields
  enumPicks?: Record<string, readonly string[]>;          // schema: per-field enum allow-list
  enumOmits?: Record<string, readonly string[]>;          // schema: per-field enum deny-list
  where?: Condition;                                      // data: row-level filter (filter-first)
  sources?: Record<string, SourceEntry>;                  // per-field option sources (see README)
  relations?: Record<string, ModelNarrowing>;             // turn these on wherever the model is visited
  orderBy?: { field: string; dir: 'asc' | 'desc' }[];     // the order of the rows read here: own columns or to-one paths (numbers, dates)
};

/** A `sources` entry: a bare eligibility Condition, a spec with a label and/or groupBy, or —
 *  on a path — a pointer to the model's own source in mapDefaults (see README, "Two kinds of
 *  source"). */
type SourceEntry =
  | Condition
  | { where?: Condition; label?: string; groupBy?: string | string[] } // at least one key
  | { from: 'mapDefaults'; where?: Condition };                         // offers the model source

/** Narrowing for a model at a specific traversal path: the same shape as a model default
 *  (`relations` lives on ModelDefaultNarrowing). */
type ModelNarrowing = ModelDefaultNarrowing;

/** Narrowing for an enum *type* (anywhere the enum is referenced in this map). */
type EnumNarrowing = {
  picks?: readonly string[];
  omits?: readonly string[];
};

/** Applies-everywhere narrowings for one map — per-model + per-enum-type. */
type NarrowingDefaults = {
  models?: Record<string, ModelDefaultNarrowing>;
  enums?: Record<string, EnumNarrowing>;
};

/** A narrowing in a chain. Children only narrow further. */
type LensNarrowing = {
  parent: Lens | LensNarrowing;
  /** Path-specific narrowing anchored at (lens.mapName, lens.model). Descends
   *  via .relations and may cross maps through bridge relations. */
  root?: ModelNarrowing;
  /** Per-map applies-everywhere narrowings, keyed by map name. */
  mapDefaults?: Record<string, NarrowingDefaults>;
};
```

## 9. Building a lens

```ts
import { createLens } from '@inixiative/json-rules';
import type { FieldMap, Bridge } from '@inixiative/json-rules';

const prismaMap: FieldMap = {
  models: {
    User: {
      fields: {
        id:        { kind: 'scalar', type: 'String' },
        tenantId:  { kind: 'scalar', type: 'String' },
        crmId:     { kind: 'scalar', type: 'String' },
        deletedAt: { kind: 'scalar', type: 'DateTime' },
        role:      { kind: 'enum',   type: 'UserRole' },
        posts:     { kind: 'object', type: 'Post', isList: true },
      },
    },
    Post: {
      fields: {
        id:        { kind: 'scalar', type: 'String' },
        title:     { kind: 'scalar', type: 'String' },
        published: { kind: 'scalar', type: 'Boolean' },
        deletedAt: { kind: 'scalar', type: 'DateTime' },
        author:    { kind: 'object', type: 'User' },
      },
    },
  },
  enums: { UserRole: ['admin', 'member', 'owner', 'guest'] },
};

const salesforceMap: FieldMap = {
  models: {
    Contact: {
      fields: {
        id:       { kind: 'scalar', type: 'String' },
        industry: { kind: 'scalar', type: 'String' },
      },
    },
  },
};

const bridges: Bridge[] = [
  {
    endpoints: [
      { fieldMap: 'salesforce', model: 'Contact', on: 'id' },    // "one" side
      { fieldMap: 'prisma',     model: 'User',    on: 'crmId' }, // "many" side
    ],
    cardinality: 'oneToMany',
  },
];

const lens = createLens({
  maps: { prisma: prismaMap, salesforce: salesforceMap },
  bridges,
  mapName: 'prisma',
  model: 'User',
});
```

A typical narrowing — server-side scope + soft-delete + a schema trim:

```ts
import type { LensNarrowing } from '@inixiative/json-rules';
import { Operator } from '@inixiative/json-rules';

const narrowing: LensNarrowing = {
  parent: lens,
  root: { relations: { posts: {} } }, // rules may cross User.posts, and nothing else
  mapDefaults: {
    prisma: {
      models: {
        // every User row visited, anywhere, must match tenantId
        User: {
          omits: ['deletedAt'], // schema: hide the field too
          where: { field: 'tenantId', operator: Operator.equals, bind: 'tenantId' },
        },
        // every Post: not deleted
        Post: {
          omits: ['deletedAt'],
          where: { field: 'deletedAt', operator: Operator.isEmpty },
        },
      },
    },
  },
};
```

### Storing a lens

A composed lens holds its layers as nested objects; a database holds them as records.
`storeLens(lens, ids)` writes one `StoredLens` per layer — its `id`, `parents` (every layer it
composes with, the base lens first) and its own part; the base lens is a record with no parents.
To use one, fetch its record and the ids it lists, and `composeLens(id, records)` nests them from
the base down, validating each layer against the ones above it (`validateNarrowing`). A missing
record, a base anywhere but first, or a parent whose own `parents` disagree with the list fails
closed. Re-parenting a stored layer means rewriting the layers below it, whose lists name it.

## 10. Using the lens

### `validateRuleInLens(rule, lens)` — validate at the API boundary

This is the *gatekeeper*. Call it on every user-authored rule before doing
anything else with it.

```ts
import { validateRuleInLens } from '@inixiative/json-rules';

const userRule = {
  field: 'posts',
  arrayOperator: 'all',
  condition: { field: 'published', operator: Operator.equals, value: true },
};

const check = validateRuleInLens(userRule, narrowing);
// { ok: boolean, errors: Array<{ path, message, code }> }

if (!check.ok) {
  return res.status(400).json({ errors: check.errors });
}
```

It walks the rule AST per-path, resolves every field against the projected
surface at the right visit, and reports:

- field paths that don't resolve through the narrowed lens
- relations a path crosses that the lens doesn't turn on (`not_in_lens`)
- a rule path that crosses a to-many relation outside an iterator (`messages.authorId`,
  `not_in_lens`, with the compilers' message); see [Address vs cross](#address-vs-cross-to-many-relations)
- enum values not in the allowed set
- nested-condition fields validated against the *relation target*, not the
  lens root

#### Address vs cross: to-many relations

**A path may address through a to-many relation; a rule may only cross one under an iterator.**

| | What it is | Through a to-many relation |
|---|---|---|
| **Address** | Naming which rows, or which value on them, without comparing: what a template's `{{#each}}` iterates, a token path, `walkLensPath` / `resolvePolicyPath`, an array rule's own `field` | allowed |
| **Cross** | A rule's `field`, value `path`, `$` ref, `orderBy` or aggregate field that continues past the relation | only under an array operator (or an aggregate or window over the relation) |

Why: a to-many relation holds many rows, so `messages.authorId` has no single value to compare
until something says which element. The array operator says it (`any`, `all`, `none`, a count),
and inside it the condition reads the element directly (`status`, `author.name`). The field map's
`isList` says which relations are to-many; the lens carries no notation of its own.

A consumer validating a rule written inside a loop, say an email template's
`{{#each recipient.bookings as=m}}` with a rule on `m.status`, hands the gate the wrapped form and
pins the list to the current element when it evaluates:

```ts
validateRuleInLens(
  { field: 'recipient.bookings', arrayOperator: 'any', condition: { field: 'status', operator: 'equals', value: 'live' } },
  lens,
); // ok
validateRuleInLens({ field: 'recipient.bookings.status', operator: 'equals', value: 'live' }, lens);
// not_in_lens: 'recipient.bookings.status' reads through the to-many relation 'recipient.bookings'; …
```

#### The Json boundary

A `Json` field declares no sub-fields, so a dotted sub-path into one is
open-ended: `check`/`toPrisma`/`toSql` resolve the remaining segments against
the JSON value at evaluation time. Path resolution therefore **stops at the Json
column** and everything below it is accepted as-is.

```ts
validateRuleInLens({ field: 'metadata.theme.color', operator: 'equals', value: 'red' }, lens);
// ok — resolution stops at the visible `metadata` column
validateRuleInLens({ field: 'firstName.foo', operator: 'equals', value: 'x' }, lens);
// rejected — open-endedness is exclusively a Json-boundary property
```

What follows from that:

- **Narrowing governs the column, not the sub-path.** Omit or pick away
  `metadata` and every `metadata.*` rule is rejected with it; keep the column
  and every sub-path under it is reachable.
- **No relation traversal resumes below the boundary.** A JSON key that happens
  to share a name with a declared relation is still just a JSON key.
- **The column's own value set does not gate its sub-paths.** `values`,
  `options`, `enumPicks`/`enumOmits` describe the column; a rule on
  `metadata.theme` compares an undeclared value and is not checked against them.
  A rule on the bare `metadata` column still is.
- **Nested scopes below the boundary are open,** except `$` in a tagged list (`@jsonArray`), which is
  held to the type its items have. An `arrayOperator` or
  `aggregate` over a JSON array iterates undeclared elements, so its
  `condition`, `filter`, `orderBy` and `aggregate.field` — and any `$.`
  comparison ref inside them — are accepted without resolution. A root-anchored
  `path` ref is still gated: it resolves at the lens anchor, not in the JSON. So
  is a `$$.` ref that climbs back out to a declared ancestor: it is gated at the
  scope it names, exactly as it would be outside the boundary.
- **No kind-specific narrowing applies.** The value kind below the boundary is
  unknown, so the generic operator set is allowed and `coerceRule` leaves
  the rule unstamped. This mirrors `check`, which compares the traversed JSON
  value untyped — a type mismatch fails the comparison rather than throwing.

`describeRule` follows the same boundary, so a Json sub-path is never reported
as an error.

### `narrowRule(rule, narrowing)` — compose with scope

Once a rule has passed the gate, run it through `narrowRule` to get the
**composed rule** with all where clauses injected at their proper anchors. Pass
the result to `check()`, `toPrisma()`, or `toSql()`.

```ts
import { check, narrowRule } from '@inixiative/json-rules';

const composed = narrowRule(userRule, narrowing);
// composed now contains the user rule + tenantId/deletedAt wheres anchored
// at every User and Post visit. Under the `all`, the Post clamp is the
// array rule's window `filter`, which toPrisma folds into the rule.

check(composed, userWithPosts);
```

The composed rule compiles like any other:

```ts
import { executePrismaPlan, toPrisma } from '@inixiative/json-rules';

const composed = narrowRule(anyPublishedRule, narrowing);
const plan = toPrisma(composed, { map: lens, mapName: 'prisma', model: 'User' });
const where = await executePrismaPlan(plan, { post: prisma.post });
```

`{ lens }` does all of it in one call: the rule gated by the lens (a rule it refuses throws; a
bare value `path` is a root-row column, gated like a field), narrowed by it, and
compiled against its base lens (`getLensRoot`) and that lens's `mapName` / `model`. `toSql` takes it the same way. Passing `lens`
with `map`, `mapName` or `model` throws.

```ts
const plan = toPrisma(anyPublishedRule, { lens: narrowing });
```

### Fetching rows under a lens

`toLensSelect(narrowing, options?)` gives the `findMany` `select` (and the root's `orderBy`, when the lens gives one) for the rows a lens shows: each
shown visit's visible columns and the relations turned on, and every column a `where` on the way
reads, and every column a declared source reads (hidden or not). A relation that is off is not fetched. A to-many
relation carries its clamps as its `where`, unless a clamp reads that list — a clamp reads a list
whole, as the database does. `projectRows(narrowing, rows, options?)` cuts fetched rows to what the
lens shows: hidden columns, and relations that are off or omitted, removed, a row a `where` hides
dropped (a to-one row becomes `null`). With
`keepClampColumns: true` it keeps the columns those `where`s read, and a hidden to-one row, or a hidden row of a list a clamp reads, as
those columns alone, so `check(narrowRule(rule, narrowing), row)` re-tests the clamps as the
database does, for any rule the lens admits; that output carries hidden values and is never for a viewer. See the README,
"Fetching Under a Lens".

Wherever a lens reads many rows they come back in the node's `orderBy`: the root's rows
(`root.orderBy`) and a to-many relation's (on the relation object), or a model default's for the
root and every to-many visit of its model. `toLensSelect` writes it as Prisma's `orderBy` (a
nullable column `{ sort, nulls: 'last' }`), the root's beside `select` so `findMany` takes both,
and `projectRows` sorts the rows and each list by it, so rows fetched
in any order project as the database returns them. The select carries the order's own columns even
when the visit hides them, and `projectRows` cuts them after ordering, so it takes rows as fetched
(or fuller), not rows it already projected. Each key is `{ field, dir }`, applied in turn: a
column of the node's model, or a path to one through to-one relations (`org.seats`,
`org.parent.seats`), written to Prisma nested under them and fetched even where the relation is off
or hidden. A row with no related one orders last, as a NULL does. It is a window's order: each key in turn, a NULL
last either way, ties kept as fetched: the database breaks a tie its own way, so give a total order
(end with the key column) where the order of equal rows matters. Ordering narrows nothing, so a later layer's replaces an
earlier one's (and, in one layer, the path's the model default's); like a `where`, its columns must
be ones its parent shows at every visit of the node, whether it sits on the path or on a model
default (a model default is checked at every visit of its model, to-one ones included, as its
`where` is), and a layer may order by a column it hides itself. An empty `orderBy` states no order
and leaves an earlier layer's in place. An `orderBy` written on a to-one
relation is refused: it is one row, with nothing to order (a model default's applies at the root and
wherever its model is reached to-many). A key `validateNarrowing` refuses to order by (hidden, not a number or date, unknown, a path
it may not cross, or a malformed `orderBy`) is refused by every posture too (`LensRefusal`), never applied. An `orderBy`
on a to-one relation orders nothing on any posture: over valid columns it is reported by
`validateNarrowing` alone. Rows order as they carry each column: a number or
date held as a string orders as a string, so coerce the rows first. A path crosses to-one relations only (a to-many
relation, a bridge or a path into a Json column is `wrong_kind`), and in a later layer none its
parent clamps (`not_visible`: the order would follow rows the clamp hides, which a `where` never
reads). A layer's own clamp on a relation does not narrow its own order (section 1: what a layer takes
away binds its readers, never its own definitions): a layer that clamps `org` and orders by `org.seats` orders by
every org, and the layers below it inherit that order with the clamped rows shown as null. A key is its dotted names
and nothing else (`org..seats` or `org["seats"]` is `invalid_order_by`). A required column behind an optional relation is refused too (`wrong_kind`): a row with no
related one has no value, and Prisma takes `nulls: 'last'` only on a nullable column, so order by a
nullable one (the key on the row itself, as `orgId` for `org.id`). Only number and date columns order rows: a string
column is refused (`wrong_kind`), as `min` / `max` refuse one, since code-unit order in memory would
disagree with the database's collation. A rule's own window (`orderBy` / `take`) is the rule's, not
the lens's.

```ts
const where = await executePrismaPlan(toPrisma(true, { lens: narrowing, now }), prisma);
const rows = await prisma.user.findMany({ where, ...toLensSelect(narrowing, { now }) });
const shown = projectRows(narrowing, rows, { now });
const forRecheck = projectRows(narrowing, rows, { keepClampColumns: true, now });
```

### `projectLens(lens)` — path-keyed projection

```ts
import { projectLens } from '@inixiative/json-rules';

const projection = projectLens(narrowing);
// Record<dottedPath, ProjectedVisit> — a plain object
//   key:   dotted path from the lens anchor, e.g. "Post", "Post.author", "Post.editor"
//          (a relation with a dot in its name in brackets: 'Org.["crm:Event.payload"]')
//   value: { mapName, model, fields, whereClauses, sources, sourceLabels, sourceGroupBys, sourceFrom }
```

Pass `{ sourceValues }` (from `materializeSources` / `materializeSourceQuery`) to attach
each sourced field's fetched `options`.

`ProjectedVisit.fields` contains only the fields visible at *this specific
visit*. Composition at each visit: path-specific picks/omits/enumPicks/enumOmits
(chain-intersected across narrowing layers) ∩ `mapDefaults[X].models[Y]` for
the target model (chain-intersected) ∩ `mapDefaults[X].enums` registry
narrowing. Enum allowed values are inlined into each field entry's `.values`.

Sibling paths to the same model are independent — `Post.author` and
`Post.editor` each carry their own narrowing, no leakage. This is the
foundation for any path-aware consumer: validation whitelists, SDK schema
generation, search-field enumeration.

Example — enumerate every scalar/enum path the lens declares:

```ts
const projection = projectLens(lens);
const lensAnchor = lens.model;
const paths: string[] = [];
for (const [dottedPath, visit] of Object.entries(projection)) {
  const prefix = dottedPath === lensAnchor ? '' : `${dottedPath.slice(lensAnchor.length + 1)}.`;
  for (const [field, entry] of Object.entries(visit.fields)) {
    if (entry.kind === 'scalar' || entry.kind === 'enum') paths.push(`${prefix}${field}`);
  }
}
```

For one path without materializing the whole projection, use `walkLensPath`
(below). It runs the same per-visit composition `validateRuleInLens` gates with.

### `walkLensPath(lens, path)` — one path, verified hop by hop

```ts
import { walkLensPath } from '@inixiative/json-rules';

const walk = walkLensPath(narrowing, 'posts.author.name');
// { outcome: 'resolved', hops: [...], terminal: LensPathHop, jsonSubPath: [] }
// { outcome: 'hidden' | 'missing' | 'pastScalar', index: number, hops: [...] }
```

The per-path counterpart of `projectLens`: the walk `validateRuleInLens`
gates a rule's `field` with, exposed for consumers that resolve paths of their
own — template tokens, loop bindings, presence guards. It verifies as it walks:
every hop is checked against the narrowing at that visit, so `hidden` is a
column the model has but the narrowing does not expose there (or a relation it
doesn't turn on there), `missing` a column (or model) the map does not have, `pastScalar` a segment after a scalar.
A path that continues below a Json column resolves at the column with the
remainder in `jsonSubPath`, the same boundary `check`/`toPrisma`/`toSql`
resolve at evaluation time. Each hop carries its `FieldMapEntry`, so a consumer
reads kind, list-ness and requiredness off the walk instead of re-walking the
map.

`toManyHop` says whether a path crosses a to-many relation on its way, which no
order key and no plain comparison can read through:

```ts
import { toManyHop, walkLensPath } from '@inixiative/json-rules';

toManyHop(walkLensPath(narrowing, 'posts.title').hops.slice(0, -1))?.field; // 'posts'
```

The last hop is the field the path ends on, so it is left out: a list column is
not a relation crossed.

### `projectLens(lens, { by: 'model' })` — the leak-safe surface, as a Lens

`projectLens` returns a path-keyed *view* — the graph is flattened away. When
you need the narrowed schema *as a navigable graph* (maps intact) — e.g. to hand
a builder the total set of models/fields/enum values it may draw from —
`projectLens(…, { by: 'model' })` returns a **Lens**, not a projection:

```ts
import { projectLens } from '@inixiative/json-rules';

const surface = projectLens(narrowing, { by: 'model' }); // a Lens — maps intact, navigable
```

It is the **leak-safe server→client surface**. A field appears on a model iff
it is visible on *at least one* shown path — root applied at the anchor,
path-specific narrowing and `mapDefaults` along each relation turned on,
unioned per model — and a relation field only where it is on. A model no
relation reaches is absent. A bare lens projects its anchor model's columns
alone; a surface spanning several models (a synthetic root whose relations lead
to each slot) turns each slot on under `root.relations`. Fields hidden on every path (including those
hidden only by `root`) are absent, so it never exposes the raw, un-narrowed lens.
`where` (data scope) is dropped, and the emitted enum registry carries only
exposed values. The model defaults grow a tree (each model once), so recursive
schemas (`User → Org → members(User) → …`) project only as deep as that, or as a
spelled path goes.

> **Lens vs Projection.** Both derive from a lens, but they are different shapes:
> a **Lens** keeps its maps (the model→field→model graph) and is navigable; a
> **Projection** (`projectLens`) is a path-keyed read that has flattened the
> graph away. `projectLens(lens, { by: 'model' }): Lens`; `projectLens(lens): Projection`.
> Pair them when both navigation *and* per-path divergence matter.
>
> **A surface is not a gate.** The Lens `by: 'model'` returns carries maps, not narrowing: used as a
> lens itself it is a bare lens, which declares no relation, so `validateRuleInLens`, `coerceRule`,
> `describeRule` and `{ lens }` compiles against it refuse or skip every relation path. Gate, coerce
> and describe against the narrowing the surface was projected from.

> **Trust boundaries.** `projectLens(…, { by: 'model' })` strips `where` because the client never
> executes the rule. A server→subtenant handoff is different: the subtenant *does*
> execute and must inherit the tenant's `where` scope floor and per-path narrowing,
> narrowing only further (never widening). Do not use `projectLens(…, { by: 'model' })`
> for it. (A where-preserving `seal` primitive was planned and dropped in 2.11.0: the
> server is the sole executor.)

## 11. Describe-and-validate vs deny-at-execution

The lens is your **SDK contract**. The narrowing is the description of what the
caller may say. The flow is:

1. **Validate** the incoming rule with `validateRuleInLens`. Reject anything
   that touches a narrowed-away field, a denied enum value, or an
   unresolvable path. This is the security boundary.
2. **Apply** the lens with `narrowRule` to inject the where clauses at their
   proper anchors.
3. **Execute** the composed rule with `toPrisma` / `toSql` / `check`. `toPrisma(rule, { lens })`
   and `toSql(rule, { lens })` do all three in one call: a rule the gate refuses throws.

To *classify* a rule before executing — which sources it touches, whether it
crosses a bridge, and which targets can run it — use `describeRule(rule, lens)`.
It returns `{ sources, bridgesCrossed, supportedTargets, errors }`, where `errors`
is the lens gate's `ValidationIssue[]` (`{ path, message, code }`). A
bridge-crossing rule is `check()`-only (no cross-source joins), and windowing
(including a narrowed `all`'s `filter`) restricts targets further. `describeRule` is for routing/UX (pick an executor,
badge a rule); `validateRuleInLens` remains the security gate.

```ts
import {
  describeRule,
  executePrismaPlan,
  narrowRule,
  toPrisma,
  validateRuleInLens,
} from '@inixiative/json-rules';

const gate = validateRuleInLens(userRule, narrowing);
if (!gate.ok) throw new HttpError(400, gate.errors);

const composed = narrowRule(userRule, narrowing);
if (!describeRule(composed, narrowing).supportedTargets.includes('toPrisma')) {
  // e.g. a window beyond the extremal case: fetch under the lens and evaluate with check()
}
const plan = toPrisma(composed, { map: lens, mapName: 'prisma', model: 'User' });
const where = await executePrismaPlan(plan, { post: prisma.post });
return prisma.user.findMany({ where });
```

`toPrisma` / `toSql` / `check` are *not* the security boundary. Given a `map`,
they run against the base FieldMap and see only the rule they're given: skip
`narrowRule` and the executor runs an unnarrowed rule. `{ lens }` gates and
narrows for you; with a bare `map`, nothing does. Treat validate → apply (or
`{ lens }`) as the bottleneck for every rule entering execution.

## 12. Migration

### To 3.4

**Relations are off until turned on.** Turn on every relation you cross — in rules, value refs,
source labels and axes, reads and fetches — with `relations`, on the first narrowing over the base
lens: along the path (`root.relations`, one level per hop) or at the model default
(`mapDefaults…models.M.relations`, a tree under each spelled node, each model once at its nearest reach).
Remove
relation names from `picks` (`wrong_kind` now):

```ts
// before: picking org made org.parent.name reachable whenever Org's fields were visible
{ parent: lens, root: { picks: ['id', 'org'] } }
// 3.4
{ parent: lens, root: { picks: ['id'], relations: { org: { relations: { parent: {} } } } } }
```

A later layer can't turn a relation on — move turn-ons to the first narrowing — and its clamps
read only what its parent shows. `toLensSelect` and `projectRows` no longer take `rules`, and no
longer fetch or keep a relation that is off.

**`context` is gone.** Caller values are binds (`{ bind }`; `check(…, { bindings })`, `bindRule`
before compiling). A bare `path` is a root-row column on every rail: `check()` reads the row,
`toSql` compiles a column, `toPrisma` a Prisma field reference between columns of the same model
and type, else it throws. `timeZone` is a string or a `{ bind }`.

### To 3.0

3.0 renamed the lens API (`applyLens` is `narrowRule`, `checkRuleAgainstLens` is
`validateRuleInLens`, `projectByPath` is `projectLens`, and so on). The full table is
in the [CHANGELOG](../CHANGELOG.md) under 3.0.0.

### From v2.1 to v2.2

The shape changed; composition didn't. `LensNarrowing.where` and the
dual-purpose `maps` dictionary are gone. Two top-level siblings replace them:
`root` (path-specific anchor tree) and `mapDefaults` (per-map applies-everywhere).
Side-by-side:

```ts
// 2.1
{
  parent: lens,
  where: rootWhere,
  maps: {
    prisma: {
      models: { Inquiry: { picks, relations: { ... } } },
      defaults: { enums: { Status: { omits: ['draft'] } } },
    },
  },
}

// 2.2
{
  parent: lens,
  root: { picks, where: rootWhere, relations: { ... } },
  mapDefaults: {
    prisma: { enums: { Status: { omits: ['draft'] } } },
  },
}
```

`MapNarrowing` was removed from public exports. `validateNarrowing` also tightens
enum strictness — same monotonic-restriction rule that already applied to
picks/omits now applies to per-field `enumPicks/enumOmits` across same-layer +
ancestor model-wide defaults and ancestor's same-position narrowing.

### From v2.0 to v2.1

Two breaking changes at the type level. Code changes are mechanical.

### `FieldMap` shape: now `{ models, enums? }`

Old:

```ts
// v2.0 — FieldMap was Record<string, ModelEntry>
type FieldMap = Record<string, ModelEntry>;

const map: FieldMap = {
  User: { fields: { ... } },
  Post: { fields: { ... } },
};
map['User'];        // works
map.User.fields;    // works
```

New:

```ts
// v2.1 — FieldMap is { models, enums? }
type FieldMap = {
  models: Record<string, ModelEntry>;
  enums?: Record<string, readonly string[]>;
};

const map: FieldMap = {
  models: {
    User: { fields: { ... } },
    Post: { fields: { ... } },
  },
  enums: { UserRole: ['admin', 'member'] },
};
map.models['User'];      // access via .models
map.models.User.fields;  // access via .models
```

Find/replace pattern: anywhere you accessed `map[X]` or `map[mapName][X]`,
change to `map.models[X]` / `map.models[X]`. `FieldMapSet`'s outer shape
(`{ maps, bridges? }`) is unchanged.

This was required to give each `FieldMap` its own enum registry (multi-source
schemas can't share an enum namespace), and to leave room for future
schema-level additions.

### `LensNarrowing.constrains` → `LensNarrowing.where`

Same shape, renamed. The name reflects the filter-first semantic explicitly:
it's a SQL-like `where` clause that scopes which rows are in scope, not a
generic constraint. (Note: in 2.2 this moved again to `root.where` — see the
2.1→2.2 migration above.)

Old (2.0):

```ts
const n: LensNarrowing = {
  parent: lens,
  maps: { prisma: { models: { ... } } },
  constrains: { field: 'deletedAt', operator: Operator.isEmpty },
};
```

New (2.1):

```ts
const n: LensNarrowing = {
  parent: lens,
  maps: { prisma: { models: { ... } } },
  where: { field: 'deletedAt', operator: Operator.isEmpty },
};
```

Find/replace pattern (for the 2.0→2.1 step): `constrains:` → `where:` in
narrowing declarations.

While you're touching narrowings, this is the right time to move
single-purpose scopes from the root-anchored `where` to
`mapDefaults[X].models[M].where` (anchors at every visit of M in map X) —
*unless* you specifically want root-only behavior. Most "soft-delete
everywhere" scopes were getting root anchoring under v2.0 and silently
producing wrong queries under nested array operators. v2.1+'s anchored
composition makes the right behavior available; you have to opt in by
putting the where on the right anchor layer.

## 13. End-to-end worked example

A multi-tenant SaaS. `User` has `Post`s. Server policy: every read scoped to
the current tenant; soft-deleted posts never visible. AI authors a rule and
the server runs it.

### Lens

```ts
import { createLens } from '@inixiative/json-rules';
import type { FieldMap } from '@inixiative/json-rules';

const map: FieldMap = {
  models: {
    User: {
      fields: {
        id:        { kind: 'scalar', type: 'String' },
        tenantId:  { kind: 'scalar', type: 'String' },
        posts:     { kind: 'object', type: 'Post', isList: true },
      },
    },
    Post: {
      fields: {
        id:        { kind: 'scalar', type: 'String' },
        tenantId:  { kind: 'scalar', type: 'String' },
        published: { kind: 'scalar', type: 'Boolean' },
        deletedAt: { kind: 'scalar', type: 'DateTime' },
        authorId:  { kind: 'scalar', type: 'String' },
      },
    },
  },
};

const lens = createLens({
  maps: { prisma: map },
  mapName: 'prisma',
  model: 'User',
});
```

### Server-side narrowing

```ts
import type { LensNarrowing } from '@inixiative/json-rules';
import { Operator } from '@inixiative/json-rules';

const buildNarrowing = (currentTenantId: string): LensNarrowing => ({
  parent: lens,
  root: { relations: { posts: {} } },
  mapDefaults: {
    prisma: {
      models: {
        User: {
          where: { field: 'tenantId', operator: Operator.equals, value: currentTenantId },
        },
        Post: {
          where: {
            all: [
              { field: 'tenantId', operator: Operator.equals, value: currentTenantId },
              { field: 'deletedAt', operator: Operator.isEmpty },
            ],
          },
        },
      },
    },
  },
});
```

### AI-authored rule

"Users with at least one published post":

```ts
const userRule = {
  field: 'posts',
  arrayOperator: 'any',
  condition: { field: 'published', operator: Operator.equals, value: true },
};
```

### Validate

```ts
import { validateRuleInLens } from '@inixiative/json-rules';

const narrowing = buildNarrowing('tenant-42');
const gate = validateRuleInLens(userRule, narrowing);
// { ok: true, errors: [] }
```

### Apply

```ts
import { narrowRule } from '@inixiative/json-rules';

const composed = narrowRule(userRule, narrowing);
// {
//   all: [
//     { field: 'tenantId', operator: 'equals', value: 'tenant-42' },  // root User where
//     {
//       field: 'posts',
//       arrayOperator: 'any',
//       condition: {
//         all: [
//           // Post.where, ANDed in
//           {
//             all: [
//               { field: 'tenantId', operator: 'equals', value: 'tenant-42' },
//               { field: 'deletedAt', operator: 'isEmpty' },
//             ],
//           },
//           // original user condition
//           { field: 'published', operator: 'equals', value: true },
//         ],
//       },
//     },
//   ],
// }
```

The inner condition reads: "some post is in scope (this tenant, not deleted)
*and* published", the intent the AI was expressing, applied to the rows the
lens admits.

### Execute

```ts
import { executePrismaPlan, toPrisma } from '@inixiative/json-rules';

const plan = toPrisma(composed, { map: lens, mapName: 'prisma', model: 'User' });
// or, narrowing and compiling in one call: toPrisma(userRule, { lens: narrowing })
const where = await executePrismaPlan(plan, { post: prisma.post });
// { AND: [
//   { tenantId: { equals: 'tenant-42' } },
//   { posts: { some: { AND: [
//     { AND: [{ tenantId: { equals: 'tenant-42' } }, { deletedAt: { equals: null } }] },
//     { published: { equals: true } },
//   ] } } },
// ] }

const users = await prisma.user.findMany({ where });
```

The Prisma `where` carries the tenant predicate at the root and the Post clamp
inside `posts.some`, so the database returns only users with a published post
that is in scope.

### The same rule with `all`

"Every post is published" (`arrayOperator: 'all'`) narrows differently: the
Post clamp becomes the array rule's window `filter` (section 4), so deleted and
cross-tenant posts are dropped before the `all` runs. `toPrisma` folds that
filter into the rule — "no post in scope is unpublished" — and `toSql` compiles
no relation arrays, so `describeRule(composedAll, narrowing).supportedTargets` is
`['check', 'toPrisma']`:

```ts
import { check, toPrisma } from '@inixiative/json-rules';

const composedAll = narrowRule({ ...userRule, arrayOperator: 'all' }, narrowing);
toPrisma(composedAll, { map: lens, mapName: 'prisma', model: 'User' }).steps[0].where;
// { AND: [
//   { tenantId: { equals: 'tenant-42' } },
//   { posts: { none: { AND: [
//     { AND: [{ tenantId: { equals: 'tenant-42' } }, { deletedAt: { equals: null } }] },
//     { published: { not: true } },
//   ] } } },
// ] }

check(composedAll, {
  tenantId: 'tenant-42',
  posts: [
    { tenantId: 'tenant-42', published: true, deletedAt: null },
    { tenantId: 'tenant-42', published: false, deletedAt: '2026-01-01' }, // deleted: filtered out
  ],
}); // true
```

### Re-anchoring with `subLens(lens, path)`

`subLens(lens, path)` hands a consumer a sub-lens rooted at a shown relation path (e.g. `subLens(userLens, 'posts')`) as a serializable layer `{ parent, at }`. It returns the same lens on `''` and `null` wherever `lensVisit` returns `null`.

- **No widening:** the sub-lens stays inside the original policy stack rather than minting a new base lens, so model-default trees, omits, clamps, and `strictSources` dotted-label restrictions from above carry through intact.
- **Stacking narrowings:** a holder of a sub-lens can stack further narrowings (`root`, `mapDefaults`) or deeper `subLens` calls below it, writing paths relative to the new anchor. `validateNarrowing`, `storeLens`/`composeLens`, `bindLens`, `validateRuleInLens`, `coerceRule`, `narrowRule`, `describeRule`, `describeRuleSources`, `lensVisit`, `projectLens`, `walkLensPath`, `readLensValue`, and value expressions all operate from the new anchor.
- **Element-row & compile contract:** `narrowRule` and `readLensValue` enforce the sub-lens anchor's own clamps and everything below it, assuming element rows were already admitted through the parent lens (ancestor clamps above the anchor cannot run on a detached element row). Compile, fetch, source-materialization, and `clampLens` postures refuse a sub-lens with `LensRefusal` (`unsupported_sub_lens`); to compile a sub-lens rule against the database, embed it in an array/relation rule under the parent lens (avoiding bare root-row `path` refs in clamps meant for embedding). Parent-fetched `sourceValues` attach to `lensVisit` / `projectLens` on a sub-lens without re-keying.
