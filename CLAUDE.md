# json-rules — Agent Guide

Standing rulings from Aron. These are architectural law, not suggestions; the git history
(#8, #9, #10, 2.19.x) is the case law behind them.

## The engine is an evaluator. Full stop.

The CORE evaluates ONE rule against data; rules are blind to each other at evaluation.

- **Introspection is fine in principle — at the right layer.** The rejected shape (#9/#10:
  `referencedFieldValues` / `transformFieldValues`, built, reworked, and ripped out the
  same day) was a free-floating grammar walk in the core, keyed by a caller-supplied
  dotted path, with no named consumer. The sanctioned home for "which values does a rule
  use at field X" is the LENS, keyed by its own source declarations (the
  `describeRuleSources(rule, lens)` shape) — the lens owns the vocabulary, so it answers
  questions about it. Callers never pass magic dot-strings.
- **Cross-rule GRAPH concerns stay with the caller.** Reference graphs, reconcile
  ordering, cycle detection, and what to do about an unmappable reference in a clone are
  decisions of the system that authors the rules — the engine/lens can report what a rule
  names; it never orders, freezes, or remaps on anyone's behalf.

## One structural walk

`src/traverse.ts` (`visitCondition` internal; `mapCondition`, `conditionShape`, `andCondition`, `orCondition` exported) lists the grammar's child
slots — `all`/`any`, `if`/`then`/`else`, `condition` + windowing `filter` — exactly once.
Never hand-roll a condition-tree descent; a walk written elsewhere goes blind the day the
grammar grows a node type (that exact bug shipped: bindings were blind to `filter` until
2.19.3). Evaluators/compilers (`check`, `toSql`, `toPrisma`, `validate`) keep their own
recursion — their descent IS their semantics — and are guarded by differential tests
(check vs executed SQL via PGlite), not structural sharing.

## Semantics rulings

- **The clock is an input.** Relative date expressions require `now` in options; there is
  no wall-clock fallback, deliberately — one evaluation pass = one instant on every rail.
- **Negation keeps NULL rows** (2.19.0–2.19.2), on all rails: negated operators AND the
  negative-flavored date operators (`notBetween`, `dayNotIn`) match a NULL column; positive
  operators don't. `check()`, `toSql`, and `toPrisma` must always agree — a rail
  divergence is a bug even when each rail is individually defensible.
- **Own-property lookups only.** `Object.hasOwn(map, key)`, never `key in map` — a bind
  or mapping key named `toString` must not resolve from `Object.prototype`.
- **Everything serializable.** Public API inputs and outputs are plain JSON data — no
  Sets, no callbacks, no functions in results.

## Value-expression rulings (Aron, 2026-11-04 / 05)

- **Rules are predicates; values are computed.** A value expression (`evaluateValue`) uses the
  rule grammar's own shapes — a value source, an aggregate rule without its comparison, `if` /
  `then` / `else`, a list — never new keys. Long term the rule evaluator should dogfood it: an
  aggregate rule computes its number with the value evaluator, then compares.
- **Values compare as stored, kind by kind.** `1`, `Decimal('1')`, `1n` and `'1'` are four values to
  `distinct`: mixed kinds are data to see and fix, not to hide. `coerceType` (the field rule's own
  key) is the parsed mode that reads them as one kind. A value `coerceType` can't read stays as it
  is — `distinct` shows it, `min` / `max` throw.
- **`min` / `max` order numbers and dates only**, never raw strings (character-code order would
  disagree with a database collation); a string column orders through `coerceType`. A Decimal
  orders by value and comes back as stored. A DateTime column is stamped `coerceType: 'DateTime'`
  by `coerceValue`, from the lens, never guessed from values at evaluation.
- **`distinct`** lists strings, enums, dates, booleans and numbers; it skips NULLs as every
  aggregate mode does, and `[]` is no rows. `caseInsensitive` folds strings, defaulting to the
  engine's `jsonRules.string.caseInsensitive`. It is a value, never a comparison.
- **`avg` over no values is NULL, in a value and in a rule, on every rail** (`tickets/FEAT-007`,
  3.21.0). A positive comparison fails on it, a negated one holds, and `negate()` adds a
  "no values" arm to opposite-operator flips — the aggregate's `notExists`. Shipped as a minor:
  Aron ruled it not a major change (2026-11-06).

- **`pick` returns the window's values; a take over nothing is absent** (Aron, 2026-11-13 and
  2026-11-20). "A pick-N aggregate on the existing window… one value for take 1, a list otherwise."
  A `take: 1` pick over no row, or over a row that doesn't carry the field, is absent and reads
  through `check()`'s `absent` option like any path the row doesn't carry (null by default, unknown
  under `'unknown'`); a row holding NULL is null. `evaluateValue` returns null. check() only: both
  compilers refuse it when the rule is validated.
- **A window orders values as the rows carry them** (Aron, 2026-11-20): "If you order by things
  that you haven't touched, expect it to be weird." Order keys are never normalised; numbers or
  dates held as strings are the caller's to coerce first. No mode has its own "needs an orderBy"
  rule: a cut window with no order reads the rows in the order they are in.

## Lens rulings (Aron, 2026-10-08)

- **Layers only get darker.** A lens is a stack of filters: each layer can only narrow what the
  layer above exposes, never widen it. Composable, monotonic, stacking is the point of the lens.
- **Each delegate works on its parent's projection**, never the full schema: a layer may only
  mention (pick, omit, turn on, clamp on) what its parent exposes. The base lens is the menu.
- **Postures share one stack.** Reason (the gate: `validateRuleInLens`, `{ lens }` compiles),
  fetch (`toPrisma(true, { lens })` + `toLensSelect` + `projectRows`), read (`readLensValue`), and
  checking what someone can do or see all pass through every layer. Postures can differ in what
  they let through: clamps reason over columns a viewer never gets back.
- **Relations are fields, off by default, turned on through the relation object** — along the
  path (`root.relations.org`) or always-on at the model default (`mapDefaults…models.Org.relations`),
  never through `picks`. Adding a hop's narrowing never hides another relation; hiding is `omits`.
  (Spec and tests for 3.4 must match this; see docs/LENS.md.)
- **A layer has everything its parent gave it; its clamps bind whoever reads through it, never
  its own definitions** (Aron, 2026-10-26; restated 2026-11-21: "In each layer, you have access to
  everything that the above layer gave you… The clamp also affects the user of that layer. But
  within the layer itself, it can do stuff that the clamp would be removing"). The layer's user
  and every layer below are bound. What the layer itself writes, `where`, `orderBy` and sources
  alike, is not narrowed by its own clamps or hiding. Layer k's `where` reads through the clamps of layers 0…k−1 (`narrowAt(condition,
  chain.slice(0, k))`): a clamp means "the readers below me can't see these rows". Every compile
  carries that same set — a same-layer or later clamp inside a `none` / `empty` would widen what
  an earlier layer admitted.
- **Labelled sources move as a pair, and strict mode blocks rules on source labels** (Aron,
  2026-12-25, R-2026-12-25-47). The layer that declares a labelled source (directly, via
  `mapDefaults`, or by pointing at `mapDefaults` for the first time) must show both the key and its
  label, or neither (`invalid_source`); declared `groupBy` axes on a shown sourced column must also
  be shown. An unlabelled source (`sources: { id: true }`) needs only its own column. A later layer
  that hides a parent source's label shuts the source (`where: false`), keeping the source declared
  and reported by `describeRuleSources`; hiding the key drops the source and leaves the label
  readable; hiding an axis drops grouping alone. Under `jsonRules.lens.strictSources` (default
  `true`), `validateRuleInLens` and the `{ lens }` compilers refuse rules comparing a source's label
  (`source_label_not_comparable`) — on either side, across dotted labels and aggregate comparisons,
  staying blocked monotonically even if a later layer hides the key, shuts the source or relabels
  it. Presence tests (`isExistenceTest`), lens/source `where` clamps, window `orderBy`, and value
  reads stay allowed; ephemeral filters may relax via `engineGlobals.with`.
- **A to-many relation on the caller's join reads positive operators only** (Aron, 2026-10-29).
  In `toLensWhereSql`, a relation named in `tables` (`Record<string, RelationTable>`) compiles as an
  uncorrelated subquery carrying its own clamps, while one omitted from `tables` reads the caller's
  join; which relations are joined, the key and the ON clamps all come from the lens and the map
  (`relationKeys`, `relations[path]`, `mapDefaults`), never a second hand-kept list.
  `notEmpty` / `any(cond)` compile; `empty`, `none` and `all` each mean "no row of some kind", which
  takes an anti-join, and are refused — decided by the operator catalog's positive-only fact, never a
  hand list. The positive rule covers the operator on the relation, not `cond`: the `IS NOT NULL`
  guard already dropped the all-NULL row.
- **A joined relation's clamps sit in layers above the `where` that reads it** (Aron, 2026-10-29).
  The join's ON carries every clamp on the relation from every layer, while check() reads layer k's
  `where` through layers 1…k−1 only (layers count from 1, as the error message and `docs/LENS.md`
  count them) — so a joined to-many relation with a clamp in the reading `where`'s layer or later
  throws, rather than silently answer differently from check(). The fix is in the lens: move the
  clamp up a layer. The guard runs on to-many reads only; the same gap on a joined to-one relation
  is older than join mode and out of this ruling's scope.
- **A lens `orderBy` follows a `where`'s rule** (Aron, 2026-11-20 / 21: "you shouldn't be able to
  access things that you don't have access to via lens"; "I want the all-order-by to be working";
  "it should only be able to reach down into things that are to 1 across the lens… and then a
  scalar value that is a valid value"; "it's always just values and direction"). `orderBy` is a
  list of `{ field, dir }`, applied in turn, on the root, a to-many relation, or a model default:
  wherever the lens reads many rows. A field is a number or date column of the node's model, or of
  one reached through to-one relations the map declares. A later layer names only what its parent
  shows at every visit of the node, with no clamped relation on the way (the order would follow
  rows the clamp hides); a layer may order by a column it hides itself, or through a relation it clamps itself,
  as its own `where` may read one. A required column behind an optional relation is refused: no rail can be told where a
  row with no related one goes. `orderByIssues` is the one check: `validateNarrowing` reports it
  and every posture throws it as a `LensRefusal`, never applies it. `toLensSelect` returns
  `{ select, orderBy }` and fetches the order's paths even where hidden; `projectRows` orders,
  then cuts them. A to-one relation is one row: an `orderBy` written there orders nothing.
- **A semantic change gets a spec before code.** One paragraph + test cases + the original intent
  (`~/.claude/history.jsonl`, git log) — agreed with Aron first. The relations design was settled
  in May 2026; 3.4's first cut contradicted it because nobody looked.

## Working style

The primitives here are sufficient far more often than they look — they are novel, not
incomplete. Before writing machinery around one (a wrapper, a custom walk, a magic
dot-string constant, an "improved" variant), find the primitive-native spelling or extend
the primitive itself. If your change needs a new walker or registry, you have missed the
elegant path — stop and reread this file.

Verification: `bun run check` (typecheck + biome + tests). Cross-rail changes get a
PGlite differential test (see `test/nullSemantics.test.ts`, `test/date.negatedNull.test.ts`
for the pattern). Releases go through the @inixiative/config train; push to main, no PRs
for maintainers (external contributions come as PRs).
