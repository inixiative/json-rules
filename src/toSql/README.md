# toSql - PostgreSQL WHERE Clause Generator

Converts json-rules conditions to parameterized PostgreSQL WHERE clauses.

## Usage

```typescript
import { toSql, Operator } from '@inixiative/json-rules';

const rule = { field: 'status', operator: Operator.equals, value: 'active' };
const { sql, params } = toSql(rule);
// sql: '"status" = $1'
// params: ['active']

// Use in a query
await db.query(`SELECT * FROM users WHERE ${sql}`, params);
```

With `{ map, model }` (a LensFieldMap, or a FieldMapSet with `mapName`), columns are qualified by the
root alias (`t0`, or `alias`) and relation paths emit `LEFT JOIN`s, returned in `joins`. With
`{ lens }`, the rule is gated by the lens (a rule it refuses throws) and compiles narrowed by
it against its base lens; passing `lens` with
`map` / `mapName` / `model` throws.

## Supported Features

`toSql` agrees with `check()`: where it can't express a rule as `check()` reads it, it throws
rather than compile something else.

### Field Operators
- `equals`, `notEquals` — a negation keeps NULL rows
- `lessThan`, `lessThanEquals`, `greaterThan`, `greaterThanEquals`
- `in`, `notIn` (`= ANY($1)` / `<> ALL($1)`, with the NULL arm)
- `contains`, `notContains`, `startsWith`, `endsWith`, `notStartsWith`, `notEndsWith` (LIKE,
  escaped)
- `matches`, `notMatches` — the pattern runs in RE2's dialect, translated for Postgres (`.` stops
  at a newline, classes and word boundaries are ASCII); what Postgres can't express is refused
- `between`, `notBetween`
- `isEmpty`, `notEmpty`, `exists`, `notExists`
- `caseInsensitive` lowers text, `in` / `notIn` members and list members

### Json
A Json column, or a dotted path into one, compares as JSON — by type, as `check()` does:
```typescript
{ field: 'settings.theme', operator: Operator.equals, value: 'dark' }
// → NULLIF("settings"->'theme', 'null'::jsonb) = $1::jsonb   params: ['"dark"']
```

### Date Operators
- `before`, `after`, `onOrBefore`, `onOrAfter`
- `notBefore`, `notAfter` (NULL-keeping complements)
- `within`, `notWithin` (a period or a rolling window)
- `between`, `notBetween`
- `dayIn`, `dayNotIn` (day of week)

A date in Json or text reads as `check()` reads it: a number is epoch milliseconds, a zoned string
that instant, a zoneless one wall time in the evaluation's zone.

### Array Operators
The storage (a native list or a Json array) comes from the LensFieldMap when `map` and `model` are
given; Json otherwise. `all`, `any`, `none`, `atLeast`, `atMost` and `exactly` test the items
themselves (`field: '$'`); over a relation's rows every array operator throws.

```typescript
{ field: 'tags', arrayOperator: ArrayOperator.empty }
// native → ("t0"."tags" IS NULL OR cardinality("t0"."tags") = 0)
// Json   → (CASE WHEN jsonb_typeof("tags") = 'array' THEN jsonb_array_length("tags") = 0 ELSE TRUE END)
//          (NULL, a JSON null and a non-array read as empty)

{ field: 'tags', arrayOperator: ArrayOperator.any, condition: { field: '$', operator: Operator.startsWith, value: 'a' } }
// native → EXISTS (SELECT 1 FROM unnest("t0"."tags") AS item1(value) WHERE item1.value LIKE $1)
```

### Aggregate Rules

`sum` or `avg` over a stored array, compared as a scalar. The sum of nothing is 0; the average of nothing is NULL, compared as a NULL column is.

```typescript
{ field: 'scores', aggregate: { mode: 'sum' }, operator: Operator.greaterThan, value: 200 }
// native → (SELECT COALESCE(SUM(elem), 0) FROM unnest("t0"."scores") AS elem) > $1

{ field: 'items', aggregate: { mode: 'sum', field: 'total' }, operator: Operator.greaterThan, value: 1000 }
// Json → (SELECT COALESCE(SUM((elem->>'total')::numeric), 0)
//          FROM jsonb_array_elements((CASE WHEN jsonb_typeof("items") = 'array' THEN "items" END)) AS elem) > $1
```

A relation list (a to-many relation) takes no array or aggregate rule in `toSql()` — use
`toPrisma()`. Windows (`filter` / `orderBy` / `take` / `skip`) are refused.

### Logical Operators
- `all` (AND), `any` (OR)
- `if` / `then` / `else`

## Inline predicates (`whereSql.ts`, `whereSqlRelation.ts`)

`toWhereSql(condition, { columns, tables?, map, mapName?, model })` writes a condition as a predicate in
the engine's `jsonRules.sql.dialect` (`SqlDialect.postgres` by default, `mysql` the other) with values
inline and every field read from the caller's `columns` or `tables` map — no parameters, no
identifiers, no correlated `EXISTS`. It is a separate, deliberately small compiler, not a dialect of
`toSql` (which stays PostgreSQL): `equals`, `notEquals`, `in` (`IN (…)`), `notIn`, `exists`,
`notExists`, inside `all` / `any`, and `any` / `all` / `none` / `empty` / `notEmpty` on a to-many
relation of the model. Every relation (to-one and to-many alike) lives in `whereSqlRelation.ts` and
follows one rule: absent from `tables` reads the caller's join (`columns`); named in `tables`
(`RelationTable = { from, columns }`) compiles to an uncorrelated key-membership subquery
(`<here> IN (SELECT <there> FROM <from> WHERE …)` and `(<here> IN (…)) IS NOT TRUE`), keyed by the
map's `relationKeys` (composite keys use row-value `(a, b) IN (SELECT x, y …)`). For single-leaf
inner negations (`all(leaf)` and unclamped absent-holding to-one leaves), `buildNegatedInner` emits
the leaf's null-safe complement via `negate()` rather than `(leaf) IS NOT TRUE`. `buildAll`
partitions conjuncts that cross the same subqueried to-one hop into one subquery (including mixed
`all`s with root columns); `any` stays ungrouped outside.
Every other operator or node throws, naming it, as do binds, column `path`s, offsets, `coerceType`,
case-insensitivity, bridges, a field rule through a to-many relation, an array rule behind another
relation, counts, windows, anything Json (a stored JSON null is not a SQL NULL) and a DateTime /
list *value* (their existence compiles). The map is required: a value is checked against its
column's kind with `leafFitViolations`, as `validateNarrowing` checks it, and an undeclared path is
refused — MySQL casts a mistyped literal instead of erroring. Strings double `'`, and `\` on MySQL;
negations carry `IS NULL`. A path missing from `columns` throws.

`toLensWhereSql` (`src/lens/toLensWhereSql.ts`) runs `whereSql` over each visit of a lens that has
`where`s and reports them where the lens wrote them — `root`, `relations` by path, `mapDefaults` by
map and model, each as its layer wrote it (`where` of each of the visit's `clamps`, beside the
`narrowed` one; `isModelDefault` marks those that go under `mapDefaults`). Subqueried relations (`tables`) receive `RelationClamps` from layers above
the `where`'s own (`clampsFrom`), so hidden relations are allowed when subqueried. Joined relations
(absent from `tables`) are vetted by `RelationReads.vetJoined`: hidden hops are refused, and a
joined to-many relation (`notEmpty` / `any(cond)` on the caller's `LEFT JOIN`) enforces the root
guards (positive operators only, root `where` only, no untabled relation inside a joined `any`, at
most one `any` per joined relation, one alias per model default, and every ON clamp above the
`where`'s layer). See the root README for absent-vs-hidden semantics and the collation caveat.
`test/whereSql.mysql.test.ts` and `test/whereSql.postgres.test.ts` run one matrix against a real
`mysqld` (mysql-memory-server) and PGlite.

## Security

- Identifiers quoted inline (no `pg` runtime dependency)
- LIKE patterns escaped (`%`, `_`, `\`)
- Json keys escaped
- Every value a parameter (`$1`, `$2`, …)
