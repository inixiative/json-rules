# FEAT-010: a Json column whose type is known

**Status:** built in 4.16.0, with `@inixiative/field-map` 0.4.0.

## Intent

A multi-select value is stored as a list in a Json column. `contains` there has to allow for text and
for a list, so it compiles to both searches, and an index on the list can't answer both.

Aron, 2026-12-23 (R-2026-12-23-13): "the issue is sometimes you wont know or it willd be mixed / we
should support prisma map tagging w/ type or an identifier key?", and then "field map might need
this?".

## What was built

- `/// @jsonArray(type: String)`: every row holds a list of that type.
- `/// @json(typeBy: key)`: another column decides, one value or a list, and the map's `jsonTypes`
  lists what each of its values means.
- `/// @jsonArray(typeBy: key)`: every row holds a list, and the other column decides of what.
- With none, both searches, as before.

Aron, 2026-12-23, on the final form: "JSON would only have `keyBy`, and JSON array would have `type`
and `keyBy`. I think we should probably only support one type, right? Not the piped version." (He then
chose the name `typeBy`.) On null and dates: "Do we support nulls in a boolean array? I would say let's
build that. We should probably throw an error if it's an array of dates".

## Why this way

- **field-map reads and checks the tag,** so every library that reads a map gets one answer.
- **The key is read in the lens layer, not in the core.** The core evaluates one rule at a time and
  never looks at the rule beside it. `stampJsonTypes` finds the `equals` and stamps the type on the
  rule. Every `toPrisma` and `toSql` goes through it, a clamp's included, so a rule and a clamp get one answer.
- **The stamp is `coerceType`,** which already says what type a rule reads a value as, so a rule has
  one key for its type and not two.
- **No `containsAny` / `containsAll`.** An `any` or an `all` of `contains` says the same.
- **`equals` on a list still compares the whole list.** An app whose saved rules use `equals` to
  mean "has" rewrites them to `contains`; the gate's message says so.

- **No index settings in the tag.** Prisma drops any plain-column index its schema doesn't declare,
  so a tag could not create one. An index is an `@@index` line, and the engine reads only the type.

## Measured

An attribute table in Postgres (PGlite): 400,000 values of mixed types under 4 keys, searched through
`toPrisma`.

| `contains` search | index on the key only | GIN on lists and trigram GIN on text, each led by the key |
|---|---|---|
| key given, value known to be a list | 28 ms | 2 ms |
| key given, value known to be text | 33 ms | 1 ms |
| key given, value may be either | 44–52 ms | 4 ms |
| no key | 119 ms | 3 ms |

With one plain GIN index on the value, a known list takes 1.8 ms and an unknown type 52 ms: the index
goes unused. So the tag is what makes a list index enough on its own. A search over both needs a
trigram index as well, about 32 MB here against about 2 MB for the lists.

With an index over the numbers alone (`WHERE jsonb_typeof(value) = 'number'`), "equals 93" through
Prisma took 25 ms as `equals` and 0.7 ms as `gte: 93, lte: 93`. One index over all lists found a
string, a number or a date in 0.5 to 0.7 ms; one per item type, 0.4 to 0.5 ms.

## Not built

- Whether some item of a list is greater than a number. The lists index finds exact items only; an
  index over each list's biggest number would serve it.
- Dates compared in the database. That needs one stored format the app holds every write to.

- On MySQL, a case-insensitive search for a list member is case-sensitive, while `check()` folds case.
- `startsWith` / `endsWith` with a number on an untagged Json column: `toSql` reads the number as text
  and `check()` doesn't. Older than this ticket.
- A value of the wrong type for a native list (`tags contains 5`) passes the gate, as before; on a
  typed Json list it is refused.
- A layer that holds a key can make a rule in a layer above it misfit. The lower layer is the one
  refused, and the message names the field above.
- A clamp that holds the key on a to-one relation (`author.kind`) doesn't type a negated rule through
  that relation: Prisma refuses it, as on an untagged column. Holding the key in the rule works.
