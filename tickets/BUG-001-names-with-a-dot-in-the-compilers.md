# BUG-001: names with a dot in `toSql` and `toPrisma`

**Status:** done (4.15.7). Fixing it found three more wrong answers of the same kind: `meta.list[0]`
read nothing in `toSql`, the SQL written for `rawWhere` had both Json bugs, and `org["code"]` with
`exists` matched every row in `toPrisma`.

Found 2026-12-23 while splitting `src/lens/policy.ts` (#94). A key with a dot in its name is written
in brackets: `settings["billing.closed"]`, `["full.name"]`, `["home.org"].name`. `check()` reads all
three by their keys. The compilers split some of them at the dot.

## What each rail does

| Rule field | `check()` | `toSql` | `toPrisma` |
| --- | --- | --- | --- |
| Json key, `settings["billing.closed"]` | right | reads `settings->'billing'->'closed'`: **wrong key, no error** | right |
| column, `["full.name"]` | right | `"full"->>'name'`: no such column, the query fails | `{ '["full': { 'name"]': … } }`: no such field, the query fails |
| relation, `["home.org"].name` | right | right | `{ '["home': { 'org"]': … } }`: no such field, the query fails |

The first is a leak through a lens. With the clamp

```ts
{ field: 'settings["billing.closed"]', operator: 'notEquals', value: true }
```

`check()` hides an org whose `settings` is `{ 'billing.closed': true }`. `toSql(true, { lens })` reads
a key that isn't there, which is NULL, and a negation keeps NULL: the row comes back.

## Where

- `nestUnderPath` (`src/toPrisma/utils.ts`) splits the path on `.`.
- `quoteField` (`src/toSql/quoting.ts`), and its callers in `src/toSql/join.ts`.

`pathSegments` and `formatPathSegments` (`src/scope.ts`) are the one reader and the one writer of a
path; each of these should use them.

## Done when

- A PGlite test runs each field in the table against `check()`, positive and negated, on a Json key,
  a column, a relation and a foreign key.
- A lens clamp on a dotted Json key hides the same rows on every rail.
