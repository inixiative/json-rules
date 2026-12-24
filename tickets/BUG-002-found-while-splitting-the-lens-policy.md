# BUG-002: found while splitting the lens policy

**Status:** open. Found 2026-12-23 in review of #94, in files that change doesn't split. Main behaves
the same in each. The last eight were found fixing BUG-001.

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
- **`check()` reads a character of a string by index.** `meta.name[0]` is `"A"` for `"Ann"`; `toSql`
  and `toPrisma` read nothing there. A string's `length` is read on purpose; its characters may not be.
- **`toPrisma` reads the Json keys `-1` and `01` of an array** as the last element and as element 1:
  Prisma's `path` counts that way. `check()` and `toSql` read nothing.
- **`toPrisma` misses a whole Json column that holds a string** with `startsWith` and `endsWith`:
  `meta startsWith 'y'` skips a row whose `meta` is `"yes"`. `check()` and `toSql` match it.
- **`check()` reads a Json array's `length`** (`meta.list.length`); `toSql` and `toPrisma` read nothing.
- **`notWithin` with a per-row amount fails in Postgres** when `rawWhere` writes it:
  `{ field: 'createdAt', dateOperator: 'notWithin', value: { ago: { days: { path: 'age' } } } }` gives
  `could not determine data type of parameter`. `within` and the other date operators run.
- **`validateRule` accepts a field that names no column** (`.`, `[]`) for `toSql` and `toPrisma`,
  which both refuse it.
- **`posts.id` with `exists`, through a to-many relation, compiles to `{ posts: { is: {} } }`**, which
  Prisma rejects. `toPrisma` should refuse it, as it does other paths through a list.
- **Prisma cuts a fractional number to fit an Int column.** `{ field: 'age', operator: 'equals', value:
  30.5 }` matches the row whose `age` is 30, and a `sum` over an Int field does the same. `check()`
  matches nothing, and Postgres refuses `toSql`'s query (`invalid input syntax for type integer`).
