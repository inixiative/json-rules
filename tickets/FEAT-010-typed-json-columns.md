# FEAT-010: a Json column whose type is known

**Status:** built in 4.16.0, with `@inixiative/field-map` 0.4.0.

## Intent

A multi-select value is stored as a list in a Json column. `contains` there has to allow for text and
for a list, so it compiles to both searches, and an index on the list can't answer both.

Aron, 2026-12-24: "if it's a multi-select, then we only allow it to do array operators on it. We treat
it like an array. If it's type by, we type by that, and if it's type by array, a little bit more. Those
things should be really straightforward."

## Why this way

- **field-map reads the tag,** so every library that reads a map gets one answer.
- **One pass reads the type** (`src/lens/typeJsonRules.ts`): it finds the key's `equals`, checks the
  operator and value, and marks the rule. The core never looks at the rule beside the one it compiles.
- **Only a list changes the search.** Text has no index to win, and "is a number and equals 7" finds the
  same rows whether or not the type is known.
- **The key must be held in the same `all`, or one around it.** Anywhere else the search finds the same
  rows, slower.
- **Prisma sends a number as a range.** Over 400,000 rows with an index on the numbers, "equals 93" took
  25 ms as `equals` and 0.7 ms as `gte: 93, lte: 93`.
- **No index settings in the tag.** An index is an `@@index` line in the schema.

## Conditions on an item (4.16.1)

Aron, 2026-12-24: "I think plain dollar for the item itself seems totally fine." `field: '$'` in an
array rule's `condition` is the item, on a Json list and a native one. It follows from `$.name`, and a
rule that forgets its `field` is still an error, which leaving `field` out would have lost. Prisma has no
filter for it, so `toPrisma` sends it through `rawWhere` (Aron: "For the things that we can't do in
Prisma, we should be using Prisma Raw, no?").

## Not built

- An item compared with another column (`{ field: '$', operator: 'equals', path: 'age' }`) in the
  database. `check()` runs it. The unnested list sits in a subquery on the row, so raw SQL can read the
  row's other columns. Aron, 2026-12-24: "we can come back to that later."
- Checking `jsonTypes` in `validateFieldMaps`. A type JSON doesn't hold throws when a rule uses it.
- Dates compared in the database. That needs one stored format the app holds every write to.
