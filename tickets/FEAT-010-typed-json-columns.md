# FEAT-010: a Json column whose type is known

**Status:** built in 4.16.0, with `@inixiative/field-map` 0.4.0.

## Intent

A multi-select value is stored as a list in a Json column. `contains` there has to allow for text and
for a list, so it compiles to both searches, and the text half can't use an index.

Aron, 2026-12-23 (R-2026-12-23-13): "the issue is sometimes you wont know or it willd be mixed / we
should support prisma map tagging w/ type or an identifier key?", and then "field map might need
this?".

## What was built

- `/// @json(type: "String[]")`: every row holds that type.
- `/// @json(typeBy: key)`: another column decides, and the map's `jsonTypes` lists what each of its
  values means.
- With neither, both searches, as before.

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

## Measured (Postgres, 60,000 rows of mixed types, GIN index)

| search | time |
|---|---|
| member only (`@>`) | under 0.1 ms, by the index |
| text or member | about 12 ms, a full scan |

## Not built

- On MySQL, a case-insensitive search for a list member is case-sensitive, while `check()` folds case.
- `startsWith` / `endsWith` with a number on an untagged Json column: `toSql` reads the number as text
  and `check()` doesn't. Older than this ticket.
- A value of the wrong type for a native list (`tags contains 5`) passes the gate, as before; on a
  typed Json list it is refused.
- A layer that holds a key can make a rule in a layer above it misfit. The lower layer is the one
  refused, and the message names the field above.
- A clamp that holds the key on a to-one relation (`author.kind`) doesn't type a negated rule through
  that relation: Prisma refuses it, as on an untagged column. Holding the key in the rule works.
