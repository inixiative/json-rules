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

## Not built

- Searching a list for null. A first version had it: about 80 lines, and most of its review bugs.
- Checking `jsonTypes` in `validateFieldMaps`. A type JSON doesn't hold throws when a rule uses it.
- Whether some item of a list is greater than a number.
- Dates compared in the database. That needs one stored format the app holds every write to.
