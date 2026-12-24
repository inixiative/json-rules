# BUG-002: found while splitting the lens policy

**Status:** open. Found 2026-12-23 in review of #94, in files that change doesn't split. Main behaves
the same in each.

- **`materializeSourceQuery` accepts a lens that doesn't reach the query's path.** It checks the last
  visit the path's walk reached, even when the walk stopped early, so a query at `User.manager` with a
  lens that has no `manager` returns options. `relationHops(…).end` is null there
  (`src/lens/materializeSourceQuery.ts`).
- **`projectLens(lens, { by: 'model' })` accepts a `from: 'mapDefaults'` source no layer declares.**
  By path, `projectLens` refuses it.
- **`materializeSources` needs every binding a visit's clamps name, even for a row an earlier clamp
  drops.** It checks them as one `allOf`; `projectRows` and `readLensValue` check them in turn.
- **`validateNarrowing` throws a TypeError where a stored layer holds `null`** for `mapDefaults`, a
  map's defaults, `models`, `enums` or a model default's `relations` (these two on a parent), a node,
  an enum's narrowing, or a list in `enumPicks` / `enumOmits`; and where a value has the wrong type
  (`omits: 'name'`, `label: 5`, `groupBy: 5`). It should report an issue.
- **`validateNarrowing` accepts a key no node has.** `root: { omit: ['password'] }` is valid and hides
  nothing: `omits` was meant. Refusing it changes what a lens allows, so it takes a ruling.
- **A later layer can widen a source's options.** A `label` or `groupBy` that crosses a clamped
  relation drops the rows the clamp hides. A later layer that sets a `label` on the row itself, or
  omits the relation, takes that filter away: its reader is offered values the parent's isn't. "Layers
  only get darker" says the filter should stay. The fix changes what a lens shows, so it takes a ruling.
- **The Prisma compile refuses some lenses `check()` runs:** an ordered or negated operator on a Json
  value, and a relation count inside a clamp carried across a bridge.
