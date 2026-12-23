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
- **`validateNarrowing` throws a TypeError on some malformed stored layers** (`enumOmits:
  { role: null }`, a `null` enum narrowing). It should report an issue.
- **The Prisma compile refuses some lenses `check()` runs:** an ordered or negated operator on a Json
  value, and a relation count inside a clamp carried across a bridge.
