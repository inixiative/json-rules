# BUG-003: a path inside a Json column has no Prisma form on MySQL

**Status:** open. Found 2026-12-23 while giving whole Json columns a root path (FEAT-010).

`toPrisma` writes a path inside Json as a list, `path: ['a', 'b']` (`buildMapAwareFilter`,
`src/toPrisma/mapFilter.ts`), whatever the provider. On MySQL Prisma takes a string and refuses the
list (measured: Prisma 6.19.3, MySQL 8.0.45):

| `path` | Result |
| --- | --- |
| `['a', 'b']` | `Invalid value provided. Expected String` |
| `'$."a"."b"'` | matches |
| `'$."a.b"'`, `'$."x y"'`, `'$."q\"r"'` | match keys holding a dot, a space, a quote |
| `'$."list"[0]'` | matches the first item |
| `'$."list"."0"'` | matches no item: only a key named `0` |

It throws and never returns wrong rows. SQLite takes a string path too; not measured.

**Fix:** one provider-aware writer of a Json path, used there and by `jsonRoot` in
`src/toPrisma/comparisonFilter.ts`.

**To decide:** a numeric segment. In Postgres' list form `0` reads an item or a key; in MySQL's the
two are written apart. Compile either (`OR`), or refuse.
