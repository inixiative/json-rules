# @inixiative/json-rules technical reference

> Full reference manual for [`@inixiative/json-rules`](../README.md) (`v4.14.0`). Start with the [README](../README.md) for the guided overview, [COMPARISON.md](../COMPARISON.md) for the sourced engine comparison, [LENS.md](./LENS.md) for the lens deep-dive, [VERBS.md](./VERBS.md) for the verb catalog, and [TIMEZONE.md](./TIMEZONE.md) for the datetime timezone policy.

A serializable rules engine for TypeScript. You write a rule once, as JSON, and the same rule AST runs in three places:

- `check()` evaluates it against in-memory data and returns `true` or a failure message: the rule's `error` when it sets one, otherwise a generated one (`age must be greater than or equal to 18`).
- `toPrisma()` compiles it into a Prisma query plan.
- `toSql()` compiles it into a PostgreSQL `WHERE` clause. `toWhereSql()` and `toLensWhereSql()` write inline predicates for PostgreSQL or MySQL.

So a rule that validates a form can also select the matching rows, without a second implementation that has to agree with the first. Because a rule is plain data, you can store it in your database, let a tenant edit it, and validate it before you save it. Operators are enums (`Operator`, `ArrayOperator`, `DateOperator`), the rule types are generic TypeScript types (`Condition`), and `{ bind }` placeholders are filled at check time or ahead of compiling with `bindRule`. Under a lens, a rule may read only the fields and relations the lens exposes, and the compilers throw on a rule that reaches past it.

## Installation

```bash
npm install @inixiative/json-rules @inixiative/globals
# or
yarn add @inixiative/json-rules @inixiative/globals
# or
bun add @inixiative/json-rules @inixiative/globals
```

## Quick Start

```ts
import { check, Operator } from '@inixiative/json-rules';

const rule = {
  field: 'age',
  operator: Operator.greaterThanEquals,
  value: 18,
  error: 'Must be 18 or older',
};

check(rule, { age: 21 }); // true
check(rule, { age: 16 }); // "Must be 18 or older"
```

## What It Supports

- scalar comparisons
- nested logical conditions with `all` / `any`
- `if` / `then` / `else`
- array validation against nested object elements
- array aggregates: `sum` and `avg` across numeric arrays or relation lists
- value expressions: compute a value (`count`, `sum`, `avg`, `min`, `max`, `distinct`, a path, if / else) from a row with `evaluateValue`
- ordered windowing: first/last `N` with `orderBy` / `take` / `skip` (`check()`; `toPrisma()` compiles the extremal case and a `filter` alone)
- date comparisons with timezone-aware runtime evaluation
- relative & calendar date expressions ("last 30 days", "this month") via `within` and `ago`/`ahead`/`this`/`last`/`next`
- relative value references via `path`, and `$$.` scope refs up through nested arrays
- custom error messages on every rule
- compilation to Prisma, PostgreSQL (`toSql`, `toWhereSql`), and MySQL (`toWhereSql`) for supported subsets

## Operators

### Field Operators

- `equals`
- `notEquals`
- `lessThan`
- `lessThanEquals`
- `greaterThan`
- `greaterThanEquals`
- `contains`
- `notContains`
- `in`
- `notIn`
- `matches`
- `notMatches`
- `between`
- `notBetween`
- `isEmpty`
- `notEmpty`
- `exists`
- `notExists`
- `startsWith`
- `notStartsWith`
- `endsWith`
- `notEndsWith`

### Array Operators

- `all`
- `any`
- `none`
- `atLeast`
- `atMost`
- `exactly`
- `empty`
- `notEmpty`

### Aggregate Operators

Used in `aggregate.mode`:

- `sum`
- `avg`

Supported comparison operators for aggregate rules: `equals`, `notEquals`, `lessThan`, `lessThanEquals`, `greaterThan`, `greaterThanEquals`, `between`, `notBetween`, `exists`, `notExists`.

### Date Operators

- `before`
- `after`
- `onOrBefore`
- `onOrAfter`
- `notBefore`
- `notAfter`
- `within`
- `notWithin`
- `between`
- `notBetween`
- `dayIn`
- `dayNotIn`

## Rule Shapes

### Field Rule

```ts
{
  field: 'status',
  operator: Operator.equals,
  value: 'active'
}
```

### Logical Rules

```ts
{
  all: [
    { field: 'age', operator: Operator.greaterThanEquals, value: 18 },
    { field: 'hasLicense', operator: Operator.equals, value: true }
  ]
}

{
  any: [
    { field: 'role', operator: Operator.equals, value: 'admin' },
    { field: 'isOwner', operator: Operator.equals, value: true }
  ]
}
```

### Conditional Rule

```ts
{
  if: { field: 'type', operator: Operator.equals, value: 'premium' },
  then: { field: 'discount', operator: Operator.greaterThan, value: 0 },
  else: { field: 'discount', operator: Operator.equals, value: 0 }
}
```

### Array Rule

```ts
{
  field: 'orders',
  arrayOperator: ArrayOperator.all,
  condition: {
    field: 'total',
    operator: Operator.lessThanEquals,
    path: '$.maxBudget'
  }
}
```

### Aggregate Rule

Computes `sum` or `avg` of an array and compares the result to a value, or picks the window's
values (`pick`, check() only; see Value Expressions) and compares those.

```ts
// Primitive numeric array
{
  field: 'scores',
  aggregate: { mode: 'avg' },
  operator: Operator.greaterThanEquals,
  value: 80
}

// Object array: aggregate.field selects the numeric property per element
{
  field: 'orders',
  aggregate: { mode: 'sum', field: 'total' },
  operator: Operator.greaterThan,
  value: 1000
}

// Filtered aggregate: only aggregate elements matching a condition
{
  field: 'orders',
  aggregate: { mode: 'sum', field: 'total' },
  condition: { field: 'status', operator: Operator.equals, value: 'completed' },
  operator: Operator.greaterThan,
  value: 1000
}

// Dot-path field traversal: aggregate through relations
{
  field: 'department.projects',
  aggregate: { mode: 'sum', field: 'budget' },
  condition: { field: 'status', operator: Operator.equals, value: 'active' },
  operator: Operator.greaterThan,
  value: 50000
}
```

Empty-array semantics: `sum([]) = 0`, and `avg([])` is NULL, as SQL's `AVG` is: nothing has no
average. An average over no values is compared as a NULL column is: a positive operator
(`lessThan`, `equals`, `between`, …) doesn't hold, a negated one (`notEquals`, `notBetween`) does,
and the compilers' internal complement adds the "no values" arm, the aggregate's own `notExists`, as it adds `notExists`
to a field's. Ask for it directly with `operator: 'exists'` / `'notExists'` (or, as on a field,
`equals` / `notEquals` `null`); a sum always exists. An aggregate rule's `coerceType` (a numeric
kind) parses each item before it is added (`'3'` → 3), as `coerceType` does on a field; without
it the items must be numbers. To count no values as
low, say so: `any: [{ field, arrayOperator: 'empty' }, { field, aggregate: { mode: 'avg' }, operator: 'lessThan', value: 3 }]`
(or `operator: 'notExists'` on the aggregate for the first arm). A NULL or absent array is empty, and NULL items are
skipped, as SQL's `SUM` / `AVG` skip them.

### Value Expressions

A value expression computes a value from a row instead of testing it, in the grammar rules
already use. `evaluateValue(expression, row, options)` takes what `check()` takes (`bindings`,
`now`, `timeZone`, `weekStart`) and evaluates in memory.

| Shape | Returns |
| --- | --- |
| `5`, `'gold'`, `true`, `null`, a Date | the literal, as a stored value is written |
| `{ value }` | the literal (an object literal needs this form) |
| `{ path }` | the value at the path (`$.` for the row), null when absent |
| `{ bind }` | the bound value |
| `{ field, aggregate: { mode, field? }, filter?, orderBy?, take?, skip?, condition? }` | the aggregate rule's shape without `operator` / `value`: the aggregate itself |
| `{ if, then, else? }` | `then` when the condition holds, else `else` (null with no `else`) |
| `[item, …]` *(experimental)* | a list: each item's value; an `if` with no `else` that doesn't hold adds nothing |
| `{ list: [item, …], distinct? }` *(experimental)* | the same list; `distinct: true` keeps the first of equal items |

`aggregate.mode` is one of `VALUE_AGGREGATE_MODES`: `sum` (0 over no rows), `avg` (null over no
values, as SQL's `AVG`, and in an aggregate rule), `count` (the rows; with `aggregate.field`, the rows whose field has a value),
`min` and `max` (numbers or dates, the value as stored; null over no rows), and `distinct`
(strings, enums, dates, booleans or numbers: the values without repeats, first seen first, NULLs
skipped; `[]` over no rows), and `pick` (any kind: the rows' values themselves, in the window's
order, NULLs skipped: one value for `take: 1`, null over no row; a list otherwise, `[]` over none;
with no `orderBy` it picks in the order the rows are in). A window orders its keys as the rows
carry them: values in mixed forms (numbers as strings, dates as strings in differing formats) order
oddly, so coerce the rows first (`coerceValue` stamps the picked values, not the order keys).
In a rule, a `take: 1` pick over no row is absent, as a path the row doesn't carry: null by
default, unknown under `absent: 'unknown'`; a row that holds NULL is null either way.
The window runs first (filter → order → skip → take), then `condition`. An aggregate rule compares
`sum`, `avg` and `pick`.

```ts
// The highest-priority completed order's total: lowest priorityRank first
const topOrderTotal = {
  field: 'orders',
  filter: { field: 'status', operator: 'equals', value: 'completed' },
  orderBy: [{ field: 'priorityRank', dir: 'asc' }],
  take: 1,
  aggregate: { mode: 'pick', field: 'total' },
};
// As a rule: add a comparison. A take-1 pick compares as a field holding the value does;
// a list pick (any take but 1) takes contains / notContains of one value.
const topOrderOver500 = { ...topOrderTotal, operator: 'greaterThanEquals', value: 500 };
```

`pick` is check() / `evaluateValue` only: it is what its window orders, and neither compiler
compiles an ordered window: `toSql` compiles no window, and a Prisma `where` can't read "the
first row by X" of a relation. `validateRule` refuses it for `toSql` / `toPrisma`
(`unsupported_sql_aggregate_mode` / `unsupported_prisma_aggregate_mode`), and the compilers throw
the same message.

Values compare as stored, kind by kind: `distinct` keeps `1`, `Decimal('1')`, `1n` and `'1'` as
four values, which shows mixed data rather than hiding it. To read them as one kind, give
`distinct`, `min` or `max` a `coerceType` (as on a field rule; on `sum` / `avg` it parses each
item before adding it, as on an aggregate rule): `coerceType: 'Decimal'` reads all four
as 1, `'Int'` lets `min` / `max` order a string column of numbers (`'9'` before `'10'`), and
`'DateTime'` reads date strings as dates (a zoneless one in the evaluation's `timeZone`). A coercion
must be one the column can become, checked at save: a string reads as anything it parses to, a
number or date as another number, date or string, a boolean or enum as a string; Json and Bytes
read as nothing, and nothing reads as an enum. A numeric object read as a number throws past 15
significant digits, as a bigint past the safe range does. A value that won't coerce stays as it is: `distinct` returns it, so dirty data shows (`['3', 'abc']`
as `Int` gives `[3, 'abc']`), and `min` / `max` throw on it. A Decimal column orders by value without
`coerceType`; `min` / `max` return the Decimal as stored. `min` / `max` never order raw strings: character-code order
(`'Zebra'` before `'apple'`) would disagree with a database collation. `distinct` over strings
takes `caseInsensitive` (default: the engine's `jsonRules.string.caseInsensitive`), keeping the first spelling
seen; it lowers strings, which is close to, not the same as, a case- and accent-insensitive
collation such as MySQL's default.

```ts
const now = new Date('2026-12-21T00:00:00Z');
const account = {
  orders: [
    { status: 'completed', completedAt: '2026-11-10T00:00:00Z' },
    { status: 'completed', completedAt: '2026-12-01T00:00:00Z' },
    { status: 'pending', completedAt: null },
  ],
};

// How many completed orders in the last 90 days
const completedOrdersLast90Days = {
  field: 'orders',
  aggregate: { mode: 'count' },
  filter: {
    all: [
      { field: 'status', operator: Operator.equals, value: 'completed' },
      { field: 'completedAt', dateOperator: DateOperator.onOrAfter, value: { ago: { days: 90 } } },
    ],
  },
};
evaluateValue(completedOrdersLast90Days, account, { now }); // 2

// The date of the latest completed order
const lastCompletedOrderAt = {
  field: 'orders',
  aggregate: { mode: 'max', field: 'completedAt' },
  coerceType: 'DateTime', // ISO strings: without it `max` throws on non-numbers
  filter: { field: 'completedAt', operator: Operator.exists },
};

// First match is an if / else chain; the last else is the default
const tier = {
  if: { field: 'orders', arrayOperator: ArrayOperator.atLeast, count: 3, condition: true },
  then: { value: 'gold' },
  else: { value: 'none' },
};
```

What a consumer checks before saving one:

| Function | Purpose |
| --- | --- |
| `validateValue(expr)` / `assertValidValue(expr)` | The shape, without data: each node exactly one kind, known keys, a known mode, and every condition it holds valid as `validateRule` sees it. |
| `inferValueType(expr, lens?)` | `{ kind, isList, nullable }`: a literal's kind, a path's column kind through the lens, `count` → `Int`, `sum` → the column's numeric kind (`Json` → `Float`), `avg` → `Float` (`Decimal` stays `Decimal`, nullable), `min` / `max` → the column's kind (nullable), `distinct` → a list of the column's kind (never null), `pick` → the column's kind (nullable) for `take: 1`, else a list of it; with `coerceType`, that kind. Branches and list items must agree; two numeric kinds read as `Decimal` when either is, else `Float`. Throws on an expression with no type. The lens is needed wherever a column's kind is read. |
| `aggregateResultType(mode, itemKind?, options?)` | The `{ kind, isList, nullable }` an aggregate produces for `mode`, an item kind, optional `coerceType`, and optional window `take`: the same answer `inferValueType` returns, without building an expression or lens (`null` when the combination is invalid). |
| `valueClockUnit(expr)` | The finest clock unit over every date expression and condition the expression holds: `{ ahead: { weeks: 1 } }` reads `week`, a 90-day window reads `day`. |
| `describeValue(expr, lens)` | Its type (`ValueDescription`), the dotted paths (`orders.completedAt`) and `modelVisits` (`{ mapName, model, path }`) it reads, its clock unit, and every issue (shape, lens gate, type) as `{ path, code, message }`, without throwing. |

`valueExpressionShape(node)` classifies a value expression (`'literal'`, `'date'`, `'source'`, `'aggregate'`, `'if'`, `'list'`, or `null`), and `listItems(value)` returns the items of a bare or `{ list }` list value. Value expressions also accept `DateExpr` (`{ ago }`, `{ ahead }`, `{ this/last/next }` as the period's start instant, `{ start/end }`) and an optional `offset` (`ValueOffset = DateOffset | NumberOffset`) on value sources (`{ path, offset }`, `{ value, offset }`, `{ bind, offset }`).

Value expressions evaluate in memory only; `toPrisma` / `toSql` do not compile them.

### Categorize

`categorize(categorization, row, options)` puts a row in a category: cases checked in order, each
an `if` (a rule) and a `then` (a value expression), with the options `check()` takes.

```ts
categorize(
  {
    cases: [
      { if: { field: 'deals', operator: 'greaterThanEquals', value: 10 }, then: 'gold' },
      { if: { field: 'deals', operator: 'greaterThanEquals', value: 3 }, then: 'silver' },
    ],
    default: 'bronze',
  },
  { deals: 4 },
); // 'silver'
```

| Key | Meaning |
| --- | --- |
| `cases` | `[{ if, then }]`, in order (`Category[]`) |
| `match` | One of `CATEGORIZATION_MATCHES` (`'first'` or `'all'`). `'first'` (the default): the first case that holds gives the value, and later cases are not checked. `'all'`: every case that holds, in case order, as a list |
| `default` | the value when no case holds (under `all`, a list of it); with none, `null` (`[]` under `all`) |

A `then` can be any value expression: a field/value map is `{ value: { status: 'canceled' } }`.
A case that throws stops the categorization; it never falls through to a later case or the
default, which would give a value its author ordered below it. `validateCategorization` /
`assertValidCategorization` check the shape without data: known keys, a known `match`, each `if`
as `validateRule` sees it and each `then` and the `default` as `validateValue` does.
`describeCategorization(categorization, lens)` returns a `CategorizationDescription` (unified return type, paths, `modelVisits`, clock unit, and per-case issues) without throwing. In memory only, like value expressions.

### Date Rule

```ts
{
  field: 'expiryDate',
  dateOperator: DateOperator.after,
  value: '2026-01-01'
}
```

### Relative & Calendar Date Expressions

A date rule's `value` can be a structured, serializable expression instead of an
absolute date. Magnitudes are always **positive**; the keyword carries the direction.
A period (`this` / `last` / `next`) names a calendar unit: `day`, `week`, `isoWeek`, `month`,
`quarter`, `year`, `hour`, `minute`, `second`. A rolling amount (`ago` / `ahead`) counts
`years`, `quarters`, `months`, `weeks`, `days`, `hours`, `minutes`, `seconds`.

**Point expressions** pair with `before` / `after` / `onOrBefore` / `onOrAfter` /
`notBefore` / `notAfter`,
or as `between` endpoints:

```ts
// "more than 30 days ago"
{ field: 'completedAt', dateOperator: DateOperator.before, value: { ago: { days: 30 } } }

// "not since 30 days ago": on/before the point OR never (notAfter is the null-carrying
// complement of after; onOrBefore is positive and skips NULL). Takes a literal date too.
{ field: 'lastLoginAt', dateOperator: DateOperator.notAfter, value: { ago: { days: 30 } } }

// "within the next 2 months"
{ field: 'dueAt', dateOperator: DateOperator.after, value: { ahead: { months: 2 } } }

// a named edge of a calendar period
{ field: 'completedAt', dateOperator: DateOperator.before, value: { end: { last: 'month' } } }
```

**Range expressions** pair with `within` / `notWithin`:

```ts
// "this month"
{ field: 'completedAt', dateOperator: DateOperator.within, value: { this: 'month' } }

// "last week", "next quarter"
{ field: 'completedAt', dateOperator: DateOperator.within, value: { last: 'week' } }

// rolling window: "within the last 30 days"  →  [now - 30d, now]
{ field: 'completedAt', dateOperator: DateOperator.within, value: { ago: { days: 30 } } }

// its complement: "not in the last 30 days": a never-set date is not in the window, so
// NULL matches (see NULL Semantics). The dormancy rule, in one leaf.
{ field: 'lastLoginAt', dateOperator: DateOperator.notWithin, value: { ago: { days: 30 } } }
```

A **bare period** with `before` / `after` resolves to the only sensible edge:
`before { last: 'month' }` is *before the start* of last month, `after { next: 'month' }`
is *after the end* of next month. Use `{ start: … }` / `{ end: … }` for the other edge.

#### The `now` contract and config

Relative/calendar expressions need a reference instant. `now` is an **explicit
evaluator input**: there is no implicit `Date.now()` inside the library. Pass it
on the same options bag as everything else; `check`/`toPrisma`/`toSql` **throw** if
a relative expression is used without it.

```ts
check(rule, data, { now, timeZone: 'America/New_York', weekStart: 'sunday' });
toPrisma(rule, { map, model, now });
toSql(rule, { now });
```

| Option | Default | Governs |
| --- | --- | --- |
| `now` | none (required when a relative/period expression is present) | the anchor instant |
| `timeZone` | `'UTC'` | how `now` and period boundaries localize: a zone name; `check()` and `evaluateValue` also take a `{ bind }` read from the bindings (the compilers need a zone name: bind first) |
| `weekStart` | `'monday'` (ISO / isoWeek) | start of `week` for `this`/`last`/`next` |

Compilers resolve literal and bound expressions at compile time (a `Date` in the Prisma
plan, an ISO-string parameter in `toSql()`), so `check()`, `toPrisma()`, and `toSql()` all
compare the same instant. An amount read from the row (`{ days: { path } }`) compiles in
`toSql()` to interval arithmetic on the column. See [TIMEZONE.md](./TIMEZONE.md) for the full anchoring policy.

#### Date formatting and expression helpers

- `formatDate(value, options?)` formats any `DateInputValue` (`Date`, ISO string, naive date string anchored in `timeZone`, or epoch ms) in an IANA time zone with a `date-fns` format string (`FormatDateOptions = { format?, timeZone? }`, defaulting to UTC and `"yyyy-MM-dd'T'HH:mm:ssXXX"`). Throws `UsageError` on invalid dates, zones, or formats.
- `validateDateFormat(format)` checks whether `formatDate` accepts a format string and returns `{ ok, errors }`.
- Date expression inspectors and builders: `isDateExpr`, `isPeriodExpr`, `isEdgeExpr`, `rollingShift`, `rollingExpr`, `namedPeriod`, `edgePeriod`, `isRelativeUnit`, `isPeriodUnit`, plus the unit registries `RELATIVE_UNITS`, `PERIOD_UNITS`, `CLOCK_UNITS`, and types `RelativeUnit`, `ClockUnit`.

### Windowing: first/last with `orderBy` / `take` / `skip`

Array and aggregate rules accept an ordered-window selector that runs **before** the
predicate. Pipeline: filter → order → skip → take. Direction comes from `orderBy.dir`, so
"the last order" is `order by date desc, take 1`. NULLs sort last in both directions, so
`orderBy views desc, take 1` is the largest non-null value.

```ts
// "account whose last order was completed more than 30 days ago"
{
  field: 'orders',
  orderBy: [{ field: 'completedAt', dir: 'desc' }],
  take: 1,
  arrayOperator: ArrayOperator.all,
  condition: { field: 'completedAt', dateOperator: DateOperator.before, value: { ago: { days: 30 } } },
}
```

`filter` is a condition each element must pass to enter the window (`narrowRule` puts a lens
clamp there under `all`). `orderBy` is an array of `{ field, dir: 'asc' | 'desc' }` (multi-key; an empty one orders nothing);
`take`/`skip` are non-negative integers. **Empty-window semantics are author-driven**:
`all` is vacuously true on an empty window, `atLeast: 1` (or `any`) is false. To require
"the windowed element matches **and** one exists," combine `all` with `notEmpty` / `atLeast: 1`.

> **Compilation.** `toPrisma()` compiles the **extremal** case: `take: 1`, a single
> `orderBy`, and a monotonic condition on that same field, with the direction aligned so
> the extremal element is binding (`all` + desc + `before`, `any` + desc + `after`, etc.).
> It rewrites to relation filters: the rule above, with `completedAt` required, is "no orders,
> or some and none since the bound": `{ OR: [{ orders: { none: {} } }, { AND: [{ orders:
> { some: {} } }, { orders: { none: { completedAt: { gte: <now-30d> } } } }] }] }`. A `filter`
> alone (no `orderBy` / `take` / `skip`) folds into the rule: `all` through the exact complement
> of its condition, the rest as `filter AND condition`. Any other windowed rule (`take > 1`,
> a non-zero `skip`, multi-key `orderBy`, a different/non-monotonic condition, a misaligned direction, or a
> `filter` beside an ordered window) throws a clear "unsupported" error. `toSql()` does not
> compile windowing at all (no relation subqueries in a `WHERE` fragment). Evaluate the
> unsupported cases in memory with `check()`.

## Path Semantics

`path` lets a rule compare a field with another value on the row; caller-supplied values come
through `{ bind }` (`check(rule, row, { bindings })`; `bindRule` before compiling).

### Root Row Reference

A bare path reads the root row: the record `check()` evaluates, the table a compiler compiles
against:

```ts
{
  field: 'confirmPassword',
  operator: Operator.equals,
  path: 'password'
}
```

### Scope References

Inside an array operator's `condition` or `filter`, `$.` reads from the current element.
Each additional `$` reaches one enclosing element further out: `$$.` is the element of the
enclosing array operator, `$$$.` the one above that, up to the root row. Logical
combinators (`all` / `any` / `if`) never add a level; only array and aggregate rules do.

Both `field` and `path` take the prefix. A bare `field` is always the current element; a
bare `path` is always the root row.

```ts
{
  field: 'orders',
  arrayOperator: ArrayOperator.all,
  condition: {
    field: 'lineItems',
    arrayOperator: ArrayOperator.all,
    condition: {
      all: [
        // line item qty against its order's cap
        { field: 'qty', operator: Operator.lessThanEquals, path: '$$.maxQty' },
        // order cap against the root row's limit: neither side is the line item
        { field: '$$.maxQty', operator: Operator.lessThanEquals, path: '$$$.orgLimit' },
      ],
    },
  },
}
```

`$` alone is the element itself, for a list of plain values:

```ts
// some rating is over 5
{ field: 'ratings', arrayOperator: ArrayOperator.any, condition: { field: '$', operator: Operator.greaterThan, value: 5 } }
```

Every field and date operator reads it, under every array operator that takes a `condition`, over a
list column (`Int[]`) or a Json array; `$$` is the element one level out. `check()` and `toSql()`
run it, and so does `toPrisma()` in [`rawWhere` mode](#postgresql-rawwhere-mode-inixiativeprisma-raw-where);
Prisma has no filter of its own for it. A date in a Json array compares in `check()` alone. The SQL unnests the list on each row
(`EXISTS (SELECT 1 FROM unnest(ratings) …)`), which no index serves, so look for one exact item with
`contains`. A plain value has no fields, so a condition that names one fails in `check()` and is
refused by both compilers and, on a list column or a tagged one, by a lens. An item is a null, an object or a list where the array holds one,
and compares as a field holding it does.

A ref deeper than the nesting (`$$.` at the top level, `$$$.` one array deep) throws in
`check()`, is a `scope_out_of_bounds` issue from `validateRule`, and an error from
`validateRuleInLens`. A reachable ancestor that lacks the named key fails the comparison
like any absent field.

`toSql()` compiles a bare path or `path: '$.x'` as a same-row column comparison (equality,
ordered and set-free operators; a substring, pattern or set operator against a column throws).
`toPrisma()` compiles one only as a Prisma field reference: both columns of the same model at the
same visit (a bare path at the root, `$.` inside a relation filter), of exactly the same type, with
`equals` / `notEquals` / `lessThan` / `lessThanEquals` / `greaterThan` / `greaterThanEquals` and
no offset. The plan carries a `{ __field }` sentinel that `executePrismaPlan` resolves to
`prisma.<model>.fields.<column>`; read a plan's where only through it. Anything else throws, and
`validateRule(rule, { target: 'toPrisma', map, model })` / `describeRule` report it first. Every
other scope ref (a `$$.` path or any prefixed `field`) is check-only; both compilers throw. The one
exception is `field: '$'` in `toSql()` and in a `rawWhere` leaf, compared with a value or a bind.

### Offsets and Unit Amounts

An `offset` moves the comparison value. It is a value source of its own, with the comparison
value's contract: `{ value }`, `{ path }` (`$.` from the element, bare from the root row) or `{ bind }`
(with `bindOptional`). A field rule's offset reads a number, added to the comparison value; a
date rule's reads a rolling shift (`{ ago }` / `{ ahead }`) anchored on the comparison value
instead of `now`:

```ts
// net score at or under par: gross <= par + handicap
{ field: 'grossScore', operator: Operator.lessThanEquals, path: '$.par',
  offset: { path: '$.handicap' } }

// within budget plus a tolerance supplied at evaluation
{ field: 'spend', operator: Operator.lessThanEquals, path: '$.budget',
  offset: { bind: 'tolerance' } }

// completed within 30 days before the created date
{ field: 'completedAt', dateOperator: DateOperator.onOrAfter, path: '$.createdDate',
  offset: { value: { ago: { days: 30 } } } }

// on or after the fifth of this month: an edge the expression grammar can't name alone
{ field: 'paidAt', dateOperator: DateOperator.onOrAfter, value: { start: { this: 'month' } },
  offset: { value: { ahead: { days: 4 } } } }
```

`bindRule` resolves an offset's bind as it does the comparison value's, and
`listBindings` lists it. A date offset read per row (a column holding
`{ ago: … }`) is check-only; to size a shift from the row, read the amount instead.

Any relative-date unit, in a `value` expression or an offset's rolling shift, is a number or a
value source: `{ path }` from the row, `{ bind }`, or `{ value }`. A relative
window can take its size from the row it judges:

```ts
// inactive for longer than this account's SLA window allows
{ field: 'lastOrderAt', dateOperator: DateOperator.before,
  value: { ago: { seconds: { path: '$.slaPolicy.inactivityThresholdSeconds' } } } }
```

Offsets apply to the comparison operators (`equals` … `greaterThanEquals`, `before` …
`notAfter`) and to both ends of `between` / `notBetween`. Units apply as Postgres applies an
interval to a wall-clock time in the evaluation's `timeZone` (UTC by default): months (years,
quarters, months), then days (weeks, days), then time, so every rail lands on the same instant
at a month end and across a DST change. Calendar units (years … days) are whole numbers and every
unit is non-negative: a literal that isn't fails validation, and a value read from data that
isn't reads as null. A null comparison value, offset or magnitude, or a range missing an end,
matches nothing (SQL's NULL arithmetic); a negation keeps null fields only. Numeric offsets add
in double precision on every rail.

| | `check()` | `toSql()` | `toPrisma()` |
| --- | --- | --- | --- |
| literal or bound offset / amount | yes | resolved to a parameter | resolved to a value |
| row (`$.` or bare) numeric offset or unit amount | yes | `col + n` / `col ± make_interval(…)` | throws |
| row (`$.` or bare) date offset (a stored `{ ago }`) | yes | throws | throws |
| `$$.` anything | yes | throws | throws |

`validateRuleInLens` gates offset and magnitude refs like `path` (they must resolve through
the lens and read a number), and an offset must fit the field's kind: a number on a numeric
field, a rolling shift on a DateTime.

## Rule Introspection

Reading a stored rule's own content (which values it names, which bindings it needs) is
engine work, not caller work: a walk written outside the engine goes blind the day the rule
format grows a node type, and it goes blind silently.

| Function | Purpose |
| --- | --- |
| `listBindings(rule, { required: true })` | Names a bindings map must cover: every `{ bind }` token not marked `bindOptional`, sorted. A name optional at one leaf and required at another is required. |
| `listBindings(rule)` | Every `{ bind }` name in the tree, optional or not, sorted: what a lens declares. |
| `listFields(rule)` | The paths a rule reads from the row it is checked on, sorted: leaf fields and value-side `{ path }`s (a relation node's inner rule is relative to its rows and not listed, while bare value paths and `$$.` refs climbing back to the root are). |
| `bindRule(rule, bindings)` | Substitutes covered binds with their values, leaving uncovered tokens in place (partial resolution). |
| `clockUnit(rule)` | The finest clock unit the rule's answer can change by while its data stays the same: the smallest unit any relative date in the tree names (`{ ago: { hours: 2 } }` → `hour`, `{ this: 'week' }` → `week`, `isoWeek` → `week`), one of `CLOCK_UNITS` (`second` … `year`); throws on a unit finer than the engine's `jsonRules.clock.finestUnit`, as evaluating the rule does. `null` when it reads no clock: absolute dates, column compares and their offsets, weekday lists. A caller re-evaluates a stored rule on that tick instead of guessing from its JSON. |
| `conditionShape(value)` | Classifies a condition node (`'all'`, `'any'`, `'if'`, `'field'`, `'date'`, `'array'`, `'aggregate'`, or `null`). |
| `hasNoOperand(rule, value, isList?)` | Reports whether a field or date rule's operand or offset reads nothing (`null`/`undefined` where no row matches on any rail). Pass `isList` when the field holds a list: `contains` null then looks for a null item. |
| `mapCondition(condition, opts, scope?)` | Rewrites a condition tree across every grammar slot (`all`/`any`, `if`/`then`/`else`, `condition`/`filter`) pre-order (`rewrite`) and post-order (`after`) without mutating the input. `below` scopes a relation's conditions and `arms` a logical node's children. |
| `mapLeafSources(node, fn)` | Rewrites every value-source slot on a field or date leaf (the leaf itself, its `offset`, and rolling date unit amounts). |

## Condition Composition and Simplification

### Composing conditions and compiled WHEREs

- `andCondition(conditions)` and `orCondition(conditions)` compose `Condition[]` while folding `true`/`false` (and plain empty `all`/`any` groups), flattening plain nested groups of the same kind (preserving groups with `error`), and dropping structurally duplicate arms in first-seen order. Null and undefined throw: write `condition ?? true` (or `?? false`) for what an absent one means.
- `andWhere(arms)` and `orWhere(arms)` are the Prisma `WHERE` twin, folding `matchAll()` (`{}`) and `matchNothing()` (`{ OR: [] }`) properly because Prisma drops `{ OR: [] }` inside an `AND` list. Use `isMatchAll(where)` and `isMatchNothing(where)` to inspect compiled outputs instead of comparing shapes by hand.

### Algebraic simplification (`simplifyCondition`)

`simplifyCondition(condition)` simplifies a condition tree before evaluation or compilation (`check`, `toSql`, `toPrisma`) without mutating the input. Keep raw conditions for authoring UIs.

Passes included:
- folds boolean constants, empty `in: []` leaves, and trivial `if`/`then`/`else` branches;
- flattens and deduplicates `all`/`any` groups and applies absorption (`A AND (A OR B)` -> `A`);
- prunes redundant `exists` checks and dead null or negated-date arms;
- intersects (`all`) and unions (`any`) same-field `equals`/`in` literal sets;
- tightens overlapping ordered intervals on numbers, `Date`s, and `sum`/`avg` aggregates;
- merges plain unwindowed same-field `arrayOperator` arms;
- factors common conjuncts out of `any` groups.

A leaf may mark its bind optional: `{ field, operator, bind: 'region', bindOptional: true }`. An
unsupplied required bind is a caller bug: `check()` throws, and both compilers refuse a
surviving token. An unsupplied *optional* bind is `null` wherever absence is final: `check()`
compares against `null`, `toPrisma` / `toSql` compile the token as `null`. The rule is evaluated
as written. The leaf is never pruned, so `in {{bind}}` with nothing bound matches nothing rather
than everything.


## Runtime Validation

`check()` evaluates a rule against data and returns:

- `true` when the rule passes
- a string when the rule fails

```ts
import { ArrayOperator, check, Operator } from '@inixiative/json-rules';

const rule = {
  all: [
    { field: 'status', operator: Operator.equals, value: 'active' },
    {
      field: 'orders',
      arrayOperator: ArrayOperator.atLeast,
      count: 2,
      condition: { field: 'status', operator: Operator.equals, value: 'completed' },
    },
  ],
};

check(rule, {
  status: 'active',
  orders: [
    { status: 'completed' },
    { status: 'pending' },
    { status: 'completed' },
  ],
}); // true
```

### Value Comparison

Values compare as JSON does. Lists and objects compare by value, deeply. Types never cross:
`"3"` never equals `3`, and an ordered comparison or a range holds only between two numbers, two
strings or two dates. A `Date` field value compares as a DateTime without help. To compare a
string literal against a number or Boolean field, stamp the rule's `coerceType` (`coerceRule`
does it from a lens). The compilers refuse a string literal on a number or Boolean column
without one.

An enum compares exactly against its declared values. String, pattern and ordered operators
don't apply to one, and the compilers refuse them. A case-insensitive equality or membership, or
one naming a value the enum doesn't declare, compiles to a membership test over the declared
values `check()` would match (plus the NULL arm for a negation). The field map must list the
values (field-map's Prisma reader does).

```ts
// map: { models: { U: { fields: { role: { kind: 'enum', type: 'Role' } } } }, enums: { Role: ['admin', 'member'] } }
toSql({ field: 'role', operator: Operator.equals, value: 'ADMIN', caseInsensitive: true }, { map, model: 'U' });
// { sql: '"t0"."role"::text = ANY($1)', params: [['admin']], joins: [] }
toSql({ field: 'role', operator: Operator.startsWith, value: 'adm' }, { map, model: 'U' });
// throws: 'startsWith' does not apply to the enum 'role'; compare its values with equals / in.
```

### Custom Errors

Every rule can define its own error:

```ts
{
  field: 'email',
  operator: Operator.matches,
  value: '^[^@]+@[^@]+\\.[^@]+$',
  error: 'Please enter a valid email address'
}
```

## Prisma Query Planning

`toPrisma()` converts a rule into a Prisma query plan.

```ts
import { Operator, toPrisma } from '@inixiative/json-rules';

const plan = toPrisma({
  field: 'status',
  operator: Operator.equals,
  value: 'active',
});

// plan.steps => [{ operation: 'where', where: { status: { equals: 'active' } } }]
```

Aggregate relation filters (`sum`, `avg`) and count-based filters (`atLeast`, `atMost`, `exactly`) can produce multi-step plans. Use `executePrismaPlan()` to resolve `groupBy` step references before passing the final `where` into Prisma.

```ts
import {
  ArrayOperator,
  Operator,
  executePrismaPlan,
  toPrisma,
} from '@inixiative/json-rules';

const plan = toPrisma(
  {
    field: 'posts',
    arrayOperator: ArrayOperator.atLeast,
    count: 3,
    condition: {
      field: 'published',
      operator: Operator.equals,
      value: true,
    },
  },
  { map, model: 'User' },
);

const where = await executePrismaPlan(plan, { post: prisma.post });
await prisma.user.findMany({ where });
```

Aggregate rules on relation lists work the same way:

```ts
const plan = toPrisma(
  {
    field: 'orders',
    aggregate: { mode: 'sum', field: 'total' },
    operator: Operator.greaterThan,
    value: 1000,
  },
  { map, model: 'User' },
);

const where = await executePrismaPlan(plan, { order: prisma.order });
await prisma.user.findMany({ where }); // users whose orders sum to more than 1000
```

A user with no orders sums to 0, as in `check()`: a comparison that holds at 0 selects the
parents outside the groups where it fails, so childless parents stay in.

### PostgreSQL `rawWhere` mode (`@inixiative/prisma-raw-where`)

Prisma's generated `where` grammar cannot express regex (`matches`/`notMatches`), `dayIn`/`dayNotIn`, row-level numeric or date offsets, cross-type column comparisons, a condition on the items of a list column or a Json array, or `equals` at a Json path in a form an index on the column serves. On PostgreSQL, opt in via `engineGlobals.set('jsonRules.prismaOptions.rawWhere', runtime)` (where `runtime` is a `RawWhereRuntime` `{ rawWhere, self, isRawWhereClient }` exported by [`@inixiative/prisma-raw-where`](https://github.com/inixiative/prisma-raw-where), or `true` in browsers/tests to compile and validate without executing).

When active, `toPrisma` delegates supported single-model leaf gaps to the same SQL builder `toSql` uses, as provenance-checked `{ __rawWhere }` sentinels (built over `RawWhereFragment`). `executePrismaPlan` verifies `isRawWhereClient(client, 'postgres')` and materializes only sentinels emitted in the same JS runtime; cloned or JSON-parsed plans are rejected, and any `__`-prefixed key in rule values is refused by `validateRule` and `toPrisma`.

### Compiling under a lens

Pass `lens` instead of `map` / `mapName` / `model` and the rule is gated by the lens
(`validateRuleInLens`: a rule it refuses throws; a bare value `path` is a root-row column, gated
like a field), narrowed by it, and compiled against its base lens. `toSql` takes it the same way.
Passing both throws.

```ts
const plan = toPrisma(rule, { lens: narrowing, now });
// Gated by the lens, narrowed by it (a bare `path` too, as a root-row column), then compiled
// against the base lens's map and model.
const where = await executePrismaPlan(plan, prisma);
```

### Json null checks

A Json column holds a DB NULL or a JSON `null`, and a path inside it can be absent. `check()`
reads all three as null, and Prisma matches them together only with its `AnyNull` instance,
which it knows by identity. `toPrisma()` takes it from your installed `@prisma/client` (an
optional peer dependency), so there is nothing to configure; set `jsonRules.prismaOptions.anyNull` only to
use a different client's. Without `@prisma/client`, a Json null check throws.

Prisma filters follow the column kind the map
declares: on Json, `contains` becomes an OR of `string_contains` and `array_contains`,
`startsWith` / `endsWith` become `string_starts_with` / `string_ends_with`, and `in`
becomes one `equals` per value (on an untagged Json column, `notContains`, `notStartsWith`, `notEndsWith` and a case-insensitive `contains` throw; `notEquals` and `notIn` compile, keeping the null rows); on a scalar list, `contains` becomes `has` and emptiness
`isEmpty`; `caseInsensitive` adds `mode: 'insensitive'` when a string meets a text, Json or
undeclared field, on a provider that takes it (PostgreSQL, CockroachDB, MongoDB; MySQL and
SQLite are case-insensitive by collation).

### A value inside a Json column

A dot path reads into a Json column: `{ field: 'meta.zone.name', operator: 'equals', value: 'Paris' }`.
On Postgres, one index on the column serves `equals` at every path of object keys:

```prisma
@@index([meta], type: Gin)
```

`toSql()` asks for it as `"meta" @> '{"zone":{"name":"Paris"}}'`, beside the comparison itself, so an
index on the path alone still serves it too. Prisma has no filter for `@>`: `toPrisma()` asks for it in
[`rawWhere` mode](#postgresql-rawwhere-mode-inixiativeprisma-raw-where), and otherwise compiles the
same rows without the index. The index doesn't serve other operators, a position in a list
(`meta.days[0]`), or a case-insensitive comparison of text.

### A Json column whose type is known

`Json` allows anything, so `contains` on one looks for text and for a list member at once, which an
index on the list can't answer, and Prisma has no form for `notContains`. A tag in the Prisma schema,
read by `@inixiative/field-map`, says what the column holds:

| Tag | What each row holds |
|---|---|
| `@json(typeBy: key)` | One value or a list. The `key` column decides which, and of what. |
| `@jsonArray(type: String)` | A list of `String`; of `String` or null, with `String?`. |
| `@jsonArray(typeBy: key)` | A list. The `key` column decides of what. |

A column that always holds one plain value needs no tag: give it a column of its own type.

#### One value column for every type

Custom fields often keep every value in one Json column, beside the key that says what it is:

```prisma
model CustomFieldValue {
  id    String @id
  key   String
  /// @json(typeBy: key)
  value Json?

  @@index([key])
  @@index([value], type: Gin, where: raw("jsonb_typeof(value) = 'array'"))
  @@index([key, value], where: raw("jsonb_typeof(value) = 'number'"))
}
```

The app says what each key holds, on the map. Every type a key can have:

```typescript
const lens = createLens({
  maps: {
    app: {
      ...prismaMap,
      jsonTypes: {
        CustomFieldValue: {
          value: {
            notes: 'String',
            topics: 'String[]',
            seats: 'Int',
            ratings: 'Int[]',
            score: 'Float',
            scores: 'Float[]',
            active: 'Boolean',
            answers: 'Boolean[]',
            dueDate: 'DateTime',
            visits: 'DateTime[]',
          },
        },
      },
    },
  },
  mapName: 'app',
  model: 'CustomFieldValue',
});

toPrisma(
  { all: [
    { field: 'key', operator: 'equals', value: 'topics' },
    { field: 'value', operator: 'contains', value: 'Payroll' },
  ] },
  { lens },
); // value: { array_contains: ['Payroll'] }
```

On a `@jsonArray(typeBy: key)` column the names are the items': `{ topics: 'String', ratings: 'Int' }`.

The type picks the operators, and the search fits an index (Postgres):

| Type | Operators | Index used |
|---|---|---|
| A list | `contains`, `notContains` (one item); `equals`, `notEquals`, `in`, `notIn` (the whole list) | lists, for `contains` |
| `Int`, `Float` | equality, sets, and order (`greaterThan`, `between`, …) | numbers |
| `String` | equality, sets, order, `contains`, `startsWith`, `endsWith`, `matches` | key |
| `Boolean` | equality and sets | key |
| `DateTime` | in `check()` only, below | |

Every type takes the emptiness and existence operators. The negations, and `in` on numbers, read the key's index at most.

- **One index serves every list.** `"7"`, `7` and `true` are different items in it, so lists of
  strings, numbers and booleans need no index each.
- **Split by type, not by key.** A key a user adds then needs no change to the database.
- **A `@jsonArray` column needs only a plain `@@index([value], type: Gin)`,** as every row is a list.
- **MySQL has no partial index.** Give lists a `@jsonArray(type: ...)` column of their own there.

#### Rules

- **The key is held** by an exact `equals` in the same `all`, or in one around it. A lens's `where` joins
  the rule in one `all`, so a key it holds counts too. Without one, or for a key with no type listed, the
  column is searched as an untagged one, and a `@jsonArray` column as a list of anything: the same
  rows, slower.
- **An operator or value the type has no use for is refused** by `validateRuleInLens`, `validateRule`
  with a map and a compile target, and both compilers.
- **Dates are text in JSON,** which the database can't compare as dates. A rule that compares one
  works in `check()` and throws in `toPrisma` and `toSql`, on a single date and a list of them.
- **A `?` says a value may be null,** on any type: `Int?` for one value, `Int?[]` for a list whose items
  may be, `@jsonArray(type: Int?)` for the same list in a tag. `contains: null` then finds a list with a
  null item, and the lists' index serves it. Without the `?` it is refused. On a list with no type to
  say, `check()` still finds one and both compilers throw. "Is null" (`equals: null`) needs no
  `?`, and an optional `bind` nobody supplied is no value, not a null to look for.
- **Two searches have no Prisma form** and throw: a case-insensitive `contains` on a list, and
  `notContains`, `notStartsWith` or `notEndsWith` on text.
- **"Has any of"** is an `any` of `contains` rules, and "has all of" an `all` of them. "Has
  one over 5" is a condition on [the item itself, `$`](#scope-references).
- **The app must save values of the type it lists.** `check()` reads the row as it is.

### A value the row doesn't carry

By default `check()` reads an absent path as null, as a column is on the compiled rails.
`check(rule, row, { absent: 'unknown' })` reads it as unknown instead: `null === null`, and
`undefined` is not null. Every operator fails on an unknown field or compared `path`, `equals
null` and `in [null]` included, except the ones that hold on a missing value (`isEmpty`,
`notExists` and the negations), which keep their meaning. Use it when the row is a partial stand-in
for real rows (a pseudo record a grant is checked against), so a rule passes only on what the row
pins. `check()` only; the compilers read real columns.

`validateRule(rule, { positive: 'strict' })` refuses every shape that can hold on a missing value
(`if`/`then`/`else`, array and aggregate rules, the negations, `isEmpty` and `notExists`) and every
null check (`equals null`, `in` with null among its values), so a rule checked that way passes only
on what the row carries. A null check holds on every row without a value, which is how a rule ends
up granting everything; name the value that is there instead (a kind, an explicit `'none'`).

With `rowKey` (the column every row carries, `id`), a null check is accepted where an `exists` on
its own row's key sits beside it in an `all`: the row is there, so a null read is an empty column
as long as the row came back with its columns (the gate proves the row, not the projection). The key is
of the row the column is read on (`org.id` for `org.deletedAt`), another column of the row does not
stand in for it, and a null check without it is refused (`nullCheckWithoutRowKey`):

```ts
validateRule(
  { all: [{ field: 'id', operator: 'exists' }, { field: 'role', operator: 'equals', value: null }] },
  { positive: 'strict', rowKey: 'id' },
);
```

It also refuses a match without an `exists`: a field compared with a `path` or a `bind` needs an
`exists` on it beside it in an `all`, because two missing values match (`ownerId equals
actor:User.id` holds on a record with no owner and a call with no actor). A comparison with a
literal needs none: a missing value already fails it, bridged or not. Bridging only links a row
that is there; a read of one that is not is missing like any other. The `exists` names the exact
field, and counts from any `all` above the comparison, never from an `any`:

```ts
{ all: [
  { field: 'ownerId', operator: 'exists' },
  { field: 'ownerId', operator: 'equals', path: 'actor:User.id' },
] }
```

With `positive: 'guardedExclusions'`, a rule may also exclude values: a literal `notEquals` or
`notIn` is accepted where a plain `exists` on the same field sits beside it in the rule's outer
`all`. A missing, undefined or null value fails the `exists`, so the rule still passes only on what
the row carries:

```ts
validateRule(
  { all: [
    { field: 'branch', operator: 'exists' },
    { field: 'branch', operator: 'notIn', value: ['main', 'release'] },
  ] },
  { positive: 'guardedExclusions' },
);
```

The field is a column of the row itself, not a path, a bridge or a `$` reference. The values are
strings, booleans or finite numbers, and a `notIn` list is never empty. Either part may carry the
`coerceType` `coerceRule` stamps, and no other key. Every other negation stays refused.

Both parts sit in the outer `all`; neither counts inside an `any` or a nested `all`. A caller that
checks the excluded values against its schema can then read them all from the rule's top level. An
exclusion admits every value it doesn't name, new ones included; list the allowed values when a new
one should need approval.

## Engine Globals

json-rules' runtime-wide settings are the `jsonRules.*` ones of
[`@inixiative/globals`](https://github.com/inixiative/globals), a peer dependency. Every library
built on the engine keeps its settings in the same store, under its own namespace. Each path takes
only its own values, and a value json-rules can't use throws when it is set.

| Setting | Default | Governs |
| --- | --- | --- |
| `jsonRules.string.caseInsensitive` | `false` | Default for a rule's `caseInsensitive`, and for a `distinct` value's. A rule's own flag wins. Read by `check()`, `toSql()`, `toPrisma()` and `evaluateValue()`. |
| `jsonRules.string.fuzzy` | `false` | Default for a rule's `fuzzy` (`true` or a `FuzzyConfig` `{ maxDistance?, maxRatio? }`): typo-tolerant `contains` / `notContains` on strings. A rule's own flag wins. The compilers have no fuzzy form: they refuse `contains` / `notContains` whenever fuzzy is on, by the rule or by this default. |
| `jsonRules.prismaOptions.datasource.provider` | `'postgresql'` | The Prisma connector. `toPrisma()` emits `mode: 'insensitive'` only for `postgresql`, `cockroachdb` and `mongodb`; the others are case-insensitive by collation and reject it. `toPrisma(rule, { datasource: { provider } })` overrides it per call. |
| `jsonRules.prismaOptions.anyNull` | your `@prisma/client`'s | Prisma's `AnyNull` for Json null checks (see above); set it only to use another client's. |
| `jsonRules.prismaOptions.rawWhere` | `false` | Opt-in raw SQL for what Prisma can't express on PostgreSQL. `true` compiles and validates it; pass a `RawWhereRuntime` (`{ rawWhere, self, isRawWhereClient }`, which `@inixiative/prisma-raw-where` exports) to run the plans. |
| `jsonRules.sql.dialect` | `'postgres'` | The dialect `toWhereSql()` and `toLensWhereSql()` write: `SqlDialect.postgres` or `SqlDialect.mysql`. |
| `jsonRules.clock.finestUnit` | `'second'` | The finest unit a date rule may name: one of `CLOCK_UNITS`, or its plural (`'hours'` reads as `'hour'`); setting anything else throws. Every unit a date rule names counts, in its value (a relative date, either end of a range) and in its offset, whatever it compares against: a relative date, an absolute one or another column. A finer one fails: `check`, `toPrisma` and `toSql` throw and `validateRule` reports `clock_unit_below_floor`. The rule decides as written, so an amount read from the row or a binding (`{ minutes: { path } }`, a null one too) fails the same, and a bound whole expression is held to it once bound. Under `'hour'`, `{ ago: { minutes: 30 } }`, `{ this: 'minute' }`, and any compare offset by `{ ago: { minutes: 5 } }` fail. A caller whose finest tick is an hour sets it once at boot. |
| `jsonRules.lens.strictSources` | `true` | Whether `validateRuleInLens` (and the `{ lens }` compilers) refuse rules that compare a column labelling a source (`source_label_not_comparable`). Presence checks (`exists`, `notExists`, `isEmpty`, `notEmpty`, literal `null`), lens/source `where` clamps, window `orderBy`, and value reads stay allowed. Relax inside `engineGlobals.with({ 'jsonRules.lens.strictSources': false }, fn)` only for ephemeral filters that are never saved. |

```ts
import { engineGlobals } from '@inixiative/globals';
import { check, SqlDialect } from '@inixiative/json-rules';

engineGlobals.set('jsonRules.string.caseInsensitive', true);
engineGlobals.set('jsonRules.sql.dialect', SqlDialect.mysql);
engineGlobals.set('jsonRules.clock.finestUnit', 'hour'); // a rule reading minutes or seconds fails to evaluate

// For one piece of work, in a block. `withAsync` does the same for async work.
engineGlobals.with({ 'jsonRules.string.caseInsensitive': true }, () => check(rule, data));
```

Every copy of json-rules in the same JavaScript runtime (a nested install, an ESM and a CJS build; a
worker is its own runtime) reads the same
settings, and one copy's `executePrismaPlan` runs a plan another copy compiled. A cloned plan, or one
parsed from JSON, is still refused: data cannot carry raw SQL. Code running in the same runtime is
trusted, as it is with your Prisma client.

## PostgreSQL SQL Generation

`toSql()` converts a rule into a parameterized PostgreSQL `WHERE` clause.

```ts
import { Operator, toSql } from '@inixiative/json-rules';

const result = toSql({
  field: 'status',
  operator: Operator.equals,
  value: 'active',
});

// {
//   sql: '"status" = $1',
//   params: ['active'],
//   joins: []
// }
```

With a field map and model, `toSql()` can generate `LEFT JOIN`s for relation traversal:

```ts
const result = toSql(
  { field: 'author.email', operator: Operator.equals, value: 'a@b.com' },
  { map, model: 'Post', alias: 't0' },
);

// result.sql   => '"t1"."email" = $1'
// result.joins => ['LEFT JOIN "User" AS "t1" ON "t1"."id" = "t0"."authorId"']
```

`map` is a `FieldMap`, or a `FieldMapSet` (a lens works) with `mapName` naming the map to read,
as `toPrisma()` takes it. A set without `mapName` throws.

```ts
toSql(rule, { map: lens, mapName: 'prisma', model: 'Post' });
```

## Inline Predicates: `toWhereSql`, `toLensWhereSql`

Two small helpers write a condition, or a lens's row filters, as a SQL predicate for a caller
that names its own columns and writes its own joins (a BI semantic layer or custom SQL builder, for one). They write the
engine's `jsonRules.sql.dialect` (`SqlDialect.postgres` by default, `SqlDialect.mysql` the other) and
are not a second `toSql`.

### `toWhereSql`: a condition as a predicate

```ts
import { engineGlobals } from '@inixiative/globals';
import { ArrayOperator, Operator, SqlDialect, toWhereSql } from '@inixiative/json-rules';

engineGlobals.set('jsonRules.sql.dialect', SqlDialect.mysql);

toWhereSql(
  { field: 'region', operator: Operator.in, value: ['us', 'ca'] },
  { columns: { region: 'a.region' }, map, mapName: 'db', model: 'Account' },
);
// => "a.region IN ('us', 'ca')"

toWhereSql(
  {
    field: 'orders',
    arrayOperator: ArrayOperator.any,
    condition: { field: 'status', operator: Operator.equals, value: 'completed' },
  },
  {
    columns: { id: 'a.id' },
    tables: {
      orders: {
        from: 'orders AS o',
        columns: { accountId: 'o.account_id', status: 'o.status' },
      },
    },
    map,
    mapName: 'db',
    model: 'Account',
  },
);
// => "a.id IN (SELECT o.account_id FROM orders AS o WHERE o.status = 'completed')"
```

- **Operators:** `equals`, `notEquals`, `in`, `notIn`, `exists`, `notExists`, inside `all` / `any`
  (and `true` / `false`), and `any` / `all` / `none` / `empty` / `notEmpty` over a to-many relation
  (below). Anything else (another operator, a date rule, a count or windowed array rule, an
  aggregate, `if` / `then` / `else`) throws, naming it. So do binds, `path` (column-to-column),
  offsets, `coerceType`, case-insensitivity, a path across a bridge, a field rule through a to-many
  relation, anything Json (a stored JSON null is a value to SQL and null to `check()`), and a
  DateTime or list *value*. A DateTime's or list's existence compiles: `deletedAt notExists`, a
  lens's soft-delete `where`, is `… IS NULL`. A rule with no `value` throws, as on every rail.
- **Relations: joined (`columns`) vs. subqueried (`tables`):** every relation (to-one and to-many
  alike) follows one rule:
  - **Absent from `tables`:** read on the caller's join (`columns['<relation>.<field>']`). For a
    to-one relation, fields read `columns['<relation>.<field>']` and existence reads
    `columns['<relation>.<key>']`. For a to-many relation, `notEmpty` / `any(cond)` read the
    caller's `LEFT JOIN` (`<key> IS NOT NULL`); operators that hold with no rows (`empty`, `none`,
    `all`) throw and require a `tables` entry.
  - **Named in `tables` (`RelationTable = { from, columns }`):** read in an uncorrelated key-membership subquery
    using the table's own `columns` map (no correlated `EXISTS`):
    - `some(where)` = `<here> IN (SELECT <there> FROM <from> WHERE …)` (composite keys use row-value
      `(a, b) IN (SELECT x, y …)`).
    - `no(where)` = `(<some(where)>) IS NOT TRUE` (handles NULL outer FKs, dangling FKs, NULL inner
      keys, and partly-NULL composite keys uniformly).
    - **To-many:** `any(c)` / `notEmpty` → `some([clamps, c])`; `none(c)` / `empty` →
      `no([clamps, c])`; `all(c)` → `no([clamps, !c])` (using a scalar leaf's null-safe complement
      via `negate()`, or `(c) IS NOT TRUE` for compound conditions).
    - **To-one:** positive rules (`form.status = 'open'`, `form exists`) → `some([clamps, test])`.
      Absent-holding rules (`form.deletedAt notExists`, `form notExists`, `form equals null`,
      `form.status notIn [x]`) → `no([...])`, matching `check()` on missing/dangling rows and
      failing clamp-hidden rows. Conjuncts in an `all` that cross the same subqueried to-one hop
      are partitioned into one subquery (including mixed `all`s beside root columns), while
      multi-column `any` stays ungrouped outside the subquery.
    - **Nested & mixed hops:** further hops inside a subquery must also be named in `tables`
      (`tables['<rel>.<rel>']`), because the subquery's `FROM` holds one table. A joined to-one hop
      followed by a subqueried hop (`a` in `columns`, `a.b` in `tables`) reads `a`'s key from
      `columns['a.<key>']`.
    - `atLeast` / `atMost` / `exactly`, a window (`filter` / `orderBy` / `take` / `skip`), a
      to-many behind a relation (`profile.orders`), and a fieldless array rule throw.
- **Map:** `map` and `model` are required, and `mapName` too when `map` is a `FieldMapSet`. A value is checked against its column's
  kind (as `validateNarrowing` checks it) and an undeclared path is refused, because
  MySQL casts a mistyped literal instead of erroring, so `score = TRUE` would match 1 where
  `check()` matches nothing. The map also finds a relation's join keys (`relationKeys`), and says
  which values have no form here.
- **Columns:** `columns` maps a field path to the caller's SQL, used as written; the engine writes
  no joins and no identifiers. A path missing from it throws, naming the path; it never falls back
  to a quoted name, which MySQL's default mode reads as a string literal.
- **Values** are written inline; there are no placeholders to fill. A string doubles `'`; on
  MySQL it doubles `\` too (MySQL's default mode reads a backslash as an escape;
  `NO_BACKSLASH_ESCAPES` is not supported). `in` is `IN (…)`; an enum compares as written, with no
  cast.
- **NULL rows:** negations keep them, as on every rail: `notEquals` / `notIn` are ORed with
  `IS NULL`; `in [x, null]` matches NULL, `notIn [x, null]` doesn't.
- **Collation:** `=` and `IN` compare under the column's collation. check() compares strings
  exactly, so a `_ci` column (MySQL's default) also matches `'Enterprise'` for `'enterprise'`; compare a
  binary-collated column where that matters.

### `toLensWhereSql`: a lens's row filters

`toLensWhereSql(lens, { columns, tables? })` mirrors the lens: the root path's `where`s under `root`
(null when it has none), each relation path's own under `relations`, keyed by the path, and each
model default's (`mapDefaults[map].models[model].where`) under `mapDefaults`, keyed the same way:
one predicate per model however many paths reach it. Each is the `where` as its layer wrote it: a
parent layer's clamp on a joined hop is reported at that hop's path, never folded into what a later
layer wrote through it. A relation with a dot in its name is bracketed in every key
(`'["crm:Event.payload"].kind'`). A path `where` reads `columns` and `tables` by its path from the lens model
(`tier` at the root, `orders.id` below it); a model default by
`'<Model>.<field>'` / `'<Model>.<relation>'` (`Order.status`,
`AccountMembership.group`). A lens that spans maps reports every map's defaults; a caller writing one
database reads its own map's. It does not compile through `toSql`'s `{ lens }` path, which would
fold the lens's `where`s into the predicate a second time.

One call can freely mix joined and subqueried relations:

- **Subqueried relations (named in `tables`):** the subquery carries the relation's clamps from
  layers above the layer that wrote the `where` (the relation path's own `where` and its model's
  default; never the `where`'s own layer or a later one, matching `check()`). Because the subquery
  carries its own clamps, a `where` may cross a relation the lens hides when `tables` names it.
  The clamps are still reported at their own path and model where shown. A model default compiles
  to one predicate for every path that reaches its model, so it throws when a subqueried relation
  carries different clamps on two of them.
- **Joined relations (absent from `tables`):** a joined read has no subquery to carry clamps, so a
  hidden hop throws. For a joined to-many relation (`notEmpty` / `any(cond)` on the caller's
  `LEFT JOIN`, whose `ON` carries `relationKeys` AND `relations['<path>']` AND the related model's
  `mapDefaults`), the root guards apply:
  - **Positive operators only:** `empty`, `none`, and `all` throw (name the relation in `tables`).
  - **The root's `where` only:** a relation path `where` or a model default reading a joined
    to-many relation throws; inside a joined `any`, a relation of the joined row throws unless
    `tables` gives it a subquery.
  - **One `any` per joined relation:** two `any` rules on one joined relation (in one `where` or
    across layers) throw; write one `any` or name the relation in `tables`.
  - **One alias per model default:** throws when the joined relation's model has a default that
    two aliases need (a self-relation or two joined relations to the same model); name it in
    `tables`.
  - **The layer guard:** throws when any clamp in that join's `ON` sits in the `where`'s own layer
    or a later one; move the clamp into an earlier narrowing or name the relation in `tables`.
  - **`any(cond)` hides rows / fan-out:** rows failing `cond` are dropped from the whole query, and
    a joined to-many fans parents out (count distinct).

```ts
import { createLens, type LensFieldMap, type LensNarrowing, Operator, toLensWhereSql } from '@inixiative/json-rules';

const accountMap: LensFieldMap = {
  models: {
    Account: {
      fields: {
        id: { kind: 'scalar', type: 'String', isRequired: true, isId: true },
        tenantId: { kind: 'scalar', type: 'String', isRequired: true },
        orders: { kind: 'object', type: 'Order', isList: true },
      },
    },
    Order: {
      fields: {
        id: { kind: 'scalar', type: 'String', isRequired: true, isId: true },
        accountId: { kind: 'scalar', type: 'String', isRequired: true },
        status: { kind: 'scalar', type: 'String', isRequired: true },
        account: { kind: 'object', type: 'Account', fromFields: ['accountId'], toFields: ['id'] },
      },
    },
  },
};

const orderLens: LensNarrowing = {
  parent: createLens({ maps: { db: accountMap }, mapName: 'db', model: 'Account' }),
  root: {
    where: { field: 'tenantId', operator: Operator.equals, value: 't-1' },
    relations: { orders: {} },
  },
  mapDefaults: {
    db: {
      models: {
        Order: { where: { field: 'status', operator: Operator.equals, value: 'completed' } },
      },
    },
  },
};

toLensWhereSql(orderLens, {
  columns: { tenantId: 'a.tenant_id', 'Order.status': 'o.status' },
});
// => { root: "a.tenant_id = 't-1'", relations: {}, mapDefaults: { db: { models: { Order: "o.status = 'completed'" } } } }
```

**Absent, not hidden (joined reads).** On a joined relation, a row a relation's `where` filters out
is absent from the SQL join, so a negation through that relation holds for it; `check()` under the
lens treats the row as hidden. Subqueried relations (`tables`) match `check()` exactly.

## Backend Support Matrix

Not every backend supports every rule shape.

| Capability | `check()` | `toPrisma()` | `toSql()` |
| --- | --- | --- | --- |
| Field operators | Yes | Most | Yes |
| `matches` / `notMatches` | Yes | No | Yes |
| Logical operators | Yes | Yes | Yes |
| Array `all` / `any` / `none`, over a relation's rows | Yes | Yes | No |
| Array `atLeast` / `atMost` / `exactly`, over a relation's rows | Yes | Yes, with `map` + `model` | No |
| The same over the items of a list column or a Json array (`field: '$'`) | Yes | In `rawWhere` mode | Yes |
| Array `empty` / `notEmpty` | Yes | Yes | Yes (list and Json columns, not relations) |
| Aggregate `sum` / `avg`, primitive or object array | Yes | No | Yes |
| Aggregate `sum` / `avg`, relation list | Yes | Yes, with `map` + `model` | No |
| Date comparisons | Yes | Most | Yes |
| Date expressions (`ago`/`ahead`/`this`/`last`/`next`/`start`/`end`) + `within` | Yes | Yes | Yes |
| `dayIn` / `dayNotIn` | Yes | No | Yes |
| Windowing (`filter` / `orderBy` / `take` / `skip`) | Yes | Extremal (`take: 1`, aligned, no `filter`), or a `filter` alone | No |
| `path`: a bare root-row column, or `$.` the current element's | Yes (reads the row) | Same model, same visit, exactly the same type, with `equals` / `notEquals` / `lessThan(Equals)` / `greaterThan(Equals)` (a Prisma field reference, resolved by `executePrismaPlan`); anything else throws | Yes (a column; not in a relation filter, not a substring or set operator) |
| `offset` and unit amounts, value or bind | Yes | Yes | Yes |
| `offset` and unit amounts, row refs (`$.` or bare) | Yes | No | Yes (not a date offset's) |
| `$$.` scope refs and `$.`-prefixed `field` | Yes | No | No |

### NULL Semantics

A negated operator is the complement of its positive form: the same answer
`check()` gives, where `null !== 'x'` is true. SQL's three-valued logic
disagrees (`col <> 'x'` is NULL, never true, for a NULL column), so the
compilers carry NULL rows explicitly:

| Rule | `check()` on `{ col: null }` | `toSql()` | `toPrisma()` (nullable column) |
| --- | --- | --- | --- |
| `notEquals 'x'` / `notContains` / `notMatches` / `notBetween` | matches | `(col <> $1 OR col IS NULL)` | `{ OR: [{ col: { not: 'x' } }, { col: { equals: null } }] }` (`notMatches` has no Prisma form) |
| `notIn ['x']` | matches | `(col <> ALL($1) OR col IS NULL)` | `{ OR: [{ col: { notIn: ['x'] } }, { col: { equals: null } }] }` |
| `in ['x', null]` | matches | `(col = ANY($1) OR col IS NULL)` | `{ OR: [{ col: { in: ['x'] } }, { col: { equals: null } }] }` |
| `notIn ['x', null]` | no match | `(col <> ALL($1) AND col IS NOT NULL)` | `{ AND: [{ col: { notIn: ['x'] } }, { col: { not: null } }] }` |
| `equals` / `notEquals` with a column `path` | `null === null` | `IS [NOT] DISTINCT FROM` | `{ col: { equals: fields.other } }` plus the NULL arms of `IS [NOT] DISTINCT FROM` |
| `exists` / `notExists` | `!= null` / `== null` | `IS NOT NULL` / `IS NULL` | `{ not: null }` / `{ equals: null }`; on a required column, whether its row is there (`{ rel: { is: {} } }` / `NOT`, always / never at the root) |

The **absent set** of a path is wider than a NULL leaf: an optional to-one hop can be NULL too,
and `{ rel: { col: { equals: null } } }` only matches when the relation exists. So every negation
also carries `{ rel: { is: null } }` for each optional to-one hop on the path (licensed by the
relation entry's `isRequired: false`). `profile.bio notEquals 'x'` compiles to
`{ OR: [{ profile: { bio: { not: 'x' } } }, { profile: { bio: { equals: null } } }, { profile: { is: null } }] }`,
matching check() (a missing hop reads as NULL) and toSql (LEFT JOIN + `IS NULL`). `equals null`
and `in [null, …]` carry the same hop arms: a user with no profile has a NULL `profile.bio`.

`toPrisma()` can only add the null arm when it knows the column is nullable, because
an `equals: null` on a NOT NULL column is a Prisma validation error. Nullability
comes from the field map: `FieldMapEntry.isRequired: false` (field-map's Prisma reader emits it).
Without `{ map, model }`, or on an entry that doesn't declare it, the bare
`not` / `notIn` is emitted and NULL rows fall out.

Date rules follow the same split. The positive operators answer non-match on both
rails: a bare boundary is not something a NULL column satisfies, so `check()`
reports the rule's ordinary non-match (honoring `error`) and the compilers keep the
bare `<` / `BETWEEN`. The negative-flavored ones (`notBefore`, `notAfter`, `notWithin`, `notBetween`, `dayNotIn`) follow
the negation ruling instead: a never-set date is not in the range, so a null column
MATCHES, and the compilers carry the `IS NULL` arm. To match never-seen rows under a
positive operator, ask for them:
`{ any: [{ field, operator: 'notExists' }, { field, dateOperator: 'before', … }] }`.

| Rule | `check()` on `{ col: null }` | `toSql()` | `toPrisma()` |
| --- | --- | --- | --- |
| positive `dateOperator` (`before`, `between`, `dayIn`, …) | no match | `col < $1` (NULL never satisfies) | `{ col: { lt: … } }` |
| `notAfter X` / `notBefore X` | matches | `(col <= $1 OR col IS NULL)` / `(col >= $1 OR col IS NULL)` | `{ OR: [{ col: { lte } }, { col: { equals: null } }] }` (nullable column) |
| `notWithin { ago: { days: 30 } }` | matches | `(col NOT BETWEEN $1 AND $2 OR col IS NULL)` | `{ OR: [{ NOT: { col: { gte, lte } } }, { col: { equals: null } }] }` (nullable column) |
| `notBetween` | matches | `(col NOT BETWEEN $1 AND $2 OR col IS NULL)` | `{ OR: [{ NOT: { col: … } }, { col: { equals: null } }] }` (nullable column, same field-map licensing as above) |
| `dayNotIn` | matches | `(EXTRACT(DOW FROM (… col AT TIME ZONE $1)) <> ALL($2) OR col IS NULL)` (`$1` the zone, `$2` the days) | none (no Prisma output) |
| `notExists` OR `before` | matches via the first arm | `(col IS NULL OR col < $1)` | `{ OR: [{ col: { equals: null } }, { col: { lt: … } }] }` |

`0` is an instant (1970-01-01) and compares, on every rail; `''` is malformed: as row data it
raises `"is not a valid date"` in `check()`, and as a rule value it throws on every rail
(`"Invalid comparison date"` in `check()`, `"Invalid date value"` in the compilers).

### Prisma Limitations

- `matches` and `notMatches` are not supported by Prisma output
- `dayIn` and `dayNotIn` are not supported by Prisma output
- `path: '$.field'` column-to-column comparisons compile only between columns of the same model and visit, with `{ map, model }`; a `$$.` scope ref, or a read of the root from inside a relation filter, doesn't compile
- count-based and aggregate relation operators require `{ map, model }`
- aggregate rules on JSON/native stored arrays are not supported by Prisma; use `toSql()` or `check()` for those
- an aggregate rule compared against a column (`path`) is refused: Prisma computes the aggregate in a `groupBy`, whose `having` can't read the parent row
- element conditions (`all` / `any` / `none` / counts) over a scalar list or a Json array need `rawWhere` mode; without it, test a list's membership with `contains`
- a field path through a to-many relation (`posts.title`) is an error on both compilers; compare its rows with an array rule on `posts`
- Prisma loads a NULL scalar-list column as `[]`, so `check()` over Prisma-loaded rows reads it as an empty list while the compilers read NULL; a list Prisma writes is never NULL, so this only matters for rows written outside Prisma

### SQL Limitations

- array operators over a relation's rows are not supported in `toSql()` output (`toWhereSql()`
  compiles `any` / `all` / `none` / `empty` / `notEmpty` over a to-many relation as uncorrelated
  `<key> IN (SELECT …)` / `IS NOT TRUE` subqueries when named in `tables`, or joined `notEmpty` /
  `any` when absent):
  - `all`
  - `any`
  - `none`
  - `atLeast`
  - `atMost`
  - `exactly`
- `toSql()` generates `WHERE` fragments and `LEFT JOIN`s, not complete queries

### Where the Rails Differ

`check()`, `toSql()` and `toPrisma()` agree on every rule they all compile, except where the
engines themselves differ:

- Case-insensitive comparison follows each engine's case mapping: JavaScript's `toLowerCase` and
  Postgres's `LOWER` under the database collation can differ on letters like `İ`.
- Ordered string comparisons (`lessThan`, `between` on text) follow each engine's order:
  `check()` compares UTF-16 code units, Postgres the column's collation.
- An array or aggregate rule on a Json value that isn't an array is a data error. `check()`
  throws on it; SQL can't raise per row, so it reads the value as an empty array, for an
  aggregate and for `empty` / `notEmpty` alike. Prisma's `notEmpty` holds on an array only, as
  SQL's does, but Prisma has no filter for "not an array", so its `empty` doesn't match one: on
  Prisma a non-array value satisfies neither `notEmpty` nor its negation, and an `all` whose
  condition is a `notEmpty` (compiled as no item where it fails) carries that through.
- A Json-array `sum` / `avg` over numbers stored as strings (`["1", "2"]`): without
  `coerceType`, `check()` throws on them, and SQL casts them with `::numeric`. Give the aggregate
  rule `coerceType: 'Float'` (or `'Int'` / `'Decimal'`) and `check()` parses each item as SQL does.
  Postgres's `numeric` also parses text JavaScript doesn't (`'1_000'`, `'Infinity'`, `'NaN'`,
  `'1e400'`); `check()` keeps its error on those.
- `check()` adds JavaScript doubles; SQL adds exact `numeric`. A Json array `[0.1, 0.2]` sums to
  `0.30000000000000004` in `check()` and `0.3` in SQL, so `sum equals 0.3` holds on SQL only.
  Compare a computed sum with a tolerance (`between`) rather than `equals`.
- Under `coerceType: 'Decimal'`, an item past 15 significant digits (a Decimal object or a
  numeric string) throws in `check()` rather than round; SQL's `numeric` reads it exactly.

## TypeScript Types

The public rule types are generic over comparison payloads:

```ts
type Condition<TRuleValue = RuleValue, TDateValue = DateRuleValue> =
  | Rule<TRuleValue>
  | AggregateRule<TRuleValue, TDateValue>
  | ArrayRule<TRuleValue, TDateValue>
  | DateRule<TDateValue>
  | All<TRuleValue, TDateValue>
  | Any<TRuleValue, TDateValue>
  | IfThenElse<TRuleValue, TDateValue>
  | boolean;
```

The public API has one name per operation. [VERBS.md](./VERBS.md) lists every
exported function by verb.

Rules:

- `check`, `toPrisma`, `executePrismaPlan`, `toSql`, `simplifyCondition`
- `validateRule`, `assertValidRule`, `bindRule`, `listBindings`, `listFields`
- `andCondition`, `orCondition`, `conditionShape`, `mapCondition`, `mapLeafSources`, `hasNoOperand`, `ConditionNode`, `ConditionShapeKeys`
- `andWhere`, `orWhere`, `matchAll`, `matchNothing`, `isMatchAll`, `isMatchNothing`
- `Operator`, `ArrayOperator`, `DateOperator`
- `Condition`, `StrictCondition`, `Rule`, `AggregateRule`, `AggregateMode`, `ArrayRule`, `DateRule`, `Row`, `CheckData`, `Absent`
- `GroupByStep`, `WhereStep`, `PrismaStep`, `PrismaWhere`, `StepRef` (a Prisma plan's steps); `ScopeRef`, `ScopedRef`, `ScopeOutOfBounds`, `readOwnPath` (scope refs and own-property path reads)
- `CheckOptions`, `CompileOptions`, `ToPrismaOptions`, `ToSqlOptions`, `ToSqlResult`, `ToPrismaResult`, `ValidateRuleOptions`, `ListBindingsOptions`, `ValidationIssue`, `ValidationResult`
- rule parts: `All`, `Any`, `IfThenElse`, `RuleValue`, `RuleScalar`, `OrderedRuleValue`, `ValueSourceOf`, `ValueSourceFields`, `NumberOffset`, `Magnitude`, `WindowFields`, `OrderBy`, `SortDir` (and `orderRecords` to sort records by an `OrderBy`, `picksOne` to tell whether a `pick` window returns one value)
- value expressions and categorization: `evaluateValue`, `validateValue`, `assertValidValue`, `inferValueType`, `aggregateResultType`, `AggregateResultTypeOptions`, `valueClockUnit`, `describeValue`, `ValueDescription`, `coerceValue`, `valueExpressionShape`, `ValueExpressionShape`, `listItems`, `categorize`, `validateCategorization`, `assertValidCategorization`, `describeCategorization`, `CategorizationDescription`, `ValueExpression`, `ValueAggregateMode`, `AggregateValue`, `BareLiteral`, `CoercedLiteral`, `IfThenElseValue`, `ListValue`, `ValueOffset`, `ValueType`, `Categorization`, `CategorizationMatch`, `Category`, `CATEGORIZATION_MATCHES`
- dates: `formatDate`, `validateDateFormat`, `FormatDateOptions`, `clockUnit`, `isDateExpr`, `isPeriodExpr`, `isEdgeExpr`, `rollingShift`, `rollingExpr`, `namedPeriod`, `edgePeriod`, `isRelativeUnit`, `isPeriodUnit`, `CLOCK_UNITS`, `RELATIVE_UNITS`, `PERIOD_UNITS`, `ClockUnit`, `RelativeUnit`, `DateRuleValue`, `DateInputValue`, `DateInputOrExpr`, `DateExpr`, `RollingExpr`, `PeriodExpr`, `EdgeExpr`, `PeriodUnit`, `RelativeUnits`, `DateOffset`, `DateConfig`, `TimeZoneConfig`, `WeekStart`
- the strict shapes, which pair each operator with its operand's type: `StrictCondition`, `StrictAll`, `StrictAny`, `StrictIfThenElse`, `StrictRule`, `StrictEqualityRule`, `StrictMembershipRule`, `StrictOrderedComparisonRule`, `StrictRangeRule`, `StrictContainsRule`, `StrictStringBoundaryRule`, `StrictPatternRule`, `StrictPresenceRule`, `StrictDateRule`, `StrictDateComparisonRule`, `StrictDateRangeRule`, `StrictDateDayRule`, `StrictArrayRule`, `StrictArrayPredicateRule`, `StrictArrayCountRule`, `StrictArrayPresenceRule`, `StrictAggregateRule`, `StrictPickRule`
- `PrismaProvider`, `PrismaRawWhereSetting`, `RawWhereRuntime`, `RawWhereFragment`, `SqlDialect`, `FuzzyConfig`, `UsageError`, `LensRefusal`

Lens & bridges:

- `Lens`, `LensNarrowing`, `ModelNarrowing`, `ModelDefaultNarrowing`, `NarrowingDefaults`, `EnumNarrowing`, `SourceSpec`, `SourceEntry`, `ModelVisit`
- `LensFieldMap`, `LensModelEntry`, `FieldMapEntry`, `BridgeEntry`, `SourceOption`, `SourceOptionOrder`, `FieldMapSet`, `Bridge`, `JoinedBridge`, `JoinedBridgeEndpoint`, `SuppliedBridge`, `BridgeEndpoint`, `BridgeCardinality`, `BridgeDictionary`, `isJoinedBridge`, `endpointKey`, `parseEndpointKey`, `relationTargetOf`, `declaredEnumValues` (the base schema types, `FieldMap` / `ModelEntry` / `FieldEntry`, live in [`@inixiative/field-map`](https://github.com/inixiative/field-map))
- Typed spellings over a literal map (`typeof prismaMap`, as `field-map generate` writes it): `ConditionOn`, `ModelNarrowingOn`, `LensNarrowingOn`, `UncheckedPath`
- `createLens`, `storeLens`, `composeLens`, `StoredLens`, `stitchFieldMaps`, `indexBridges`, `recordWithBridgeData`, `validateFieldMaps`, `assertValidFieldMaps`
- `validateNarrowing`, `assertValidNarrowing`, `validateRuleInLens`, `narrowRule`, `prefixConditionFields`, `conditionForRootRowsWithRelatedRows`, `coerceRule`
- `bindLens`, `listLensBindings`, `getLensRoot`, `clampLens`, `LensClamps`
- `projectLens`, `lensVisit`, `subLens`, `walkLensPath`, `toManyHop`, `readLensValue`, `LensValue`, `describeRule`, `describeRuleSources`
- `toLensSelect`, `projectRows`, `LensQuery`, `LensSelect`, `LensRelationSelect`, `LensOrderBy`, `LensOrderKey`, `LensSelectOptions`, `ProjectRowsOptions`
- `toSourceQueries`, `materializeSources`, `materializeSourceQuery`
- `toWhereSql`, `WhereSqlOptions`, `RelationTable`, `toLensWhereSql`, `LensWhereSql`, `LensWhereSqlOptions`
- `PathProjection`, `ProjectedVisit`, `ProjectLensOptions`, `LensPathHop`, `LensPathResolution`, `RuleDescription`, `RuleSourceDescription`, `SourceQuery`, `SourcePrismaQuery`, `SourceSqlQuery`, `SourceSelect`, `SourceValues`, `SourceRowShape`, `MaterializeSourceQueryOptions`

A lens has three forms, each with its own job:

- **Composed**: a `Lens`, or a `LensNarrowing` whose `parent` holds the layer above it as an
  object, down to the base lens. Every evaluator takes this form.
- **Stored**: `StoredLens`, one record per layer: its `id`, `parents` (the ids of every layer it
  composes with, the base lens first) and its own part. The base lens is the root-most record,
  stored as itself with no parents. `storeLens(lens, ids)` writes a composed lens out as records;
  `composeLens(id, records)` reads them back (fetch the layer, then the ids it lists), validating
  each layer against the ones above it and failing closed on a missing record, a base out of
  place, or a parent whose own list disagrees.
- **Projected**: what a lens exposes, which never leads back to the lens:
  - `projectLens(lens)` returns `Record<dottedPath, ProjectedVisit>` for per-path checks where
    sibling paths to the same model diverge.
  - `projectLens(lens, { by: 'model' })` returns the leak-safe total surface *as a Lens*: every
    model the relations turned on reach, with the full narrowing applied, unioned per model, `where`
    stripped. Use it as the server→client builder surface; it never exposes the raw lens. It is a
    view, not a gate: as a lens it is bare and turns no relation on, so gate rules against the
    narrowing it came from. See [LensNarrowing & `where`](#lensnarrowing--where) for a `storeLens` / `composeLens` example.

### Operator Catalog

What a rule builder can offer for a field. The catalog's constants are `FieldKind`,
`RuleTarget`, `ValueShape`, `ConditionShape`, `NUMERIC_KINDS`, `ALL_KINDS`, `AGGREGATE_MODES`, `VALUE_AGGREGATE_MODES`, `ORDERED_VALUE_KINDS`, and `DISTINCT_VALUE_KINDS`; `getValueShape(operator, family)` takes an
`OperatorFamily` (`'field' | 'date' | 'array'`).

```ts
import {
  aggregateModesForKind,
  getAggregateOperators,
  getArrayOperators,
  getOperatorsForKind,
  getValueShape,
  isCompiledAggregateMode,
} from '@inixiative/json-rules';

getOperatorsForKind('Int', 'toPrisma');
// { field: ['equals', 'notEquals', 'lessThan', …], date: [] }: operators that kind takes on that target
getOperatorsForKind('String', 'check', { positive: 'strict' }); // omits operators that hold on missing values
getOperatorsForKind('String', 'check', { positive: 'guardedExclusions' }); // the same, plus notEquals and notIn, which need an exists beside them

getArrayOperators('toSql'); // ['all', 'any', 'none', 'atLeast', …, 'empty', 'notEmpty']
getAggregateOperators(); // ['equals', 'notEquals', 'lessThan', …, 'notBetween', 'exists', 'notExists']
aggregateModesForKind('Int', { compiled: true }); // ['sum', 'avg']
isCompiledAggregateMode('pick'); // false

getValueShape('between', 'field'); // 'range'
getValueShape('between', 'date'); // 'dateRange'
```

| Function | Purpose |
| --- | --- |
| `getOperatorsForKind(kind, target?, options?)` | `{ field, date }`: the field and date operators a `FieldKind` takes, narrowed to one target and/or to what `{ positive }` admits when given. |
| `getArrayOperators(target?)` | The array operators, narrowed to one target when given. |
| `getAggregateOperators(mode?, options?)` | What an aggregate rule asks of its value: numeric comparisons plus `exists` / `notExists` for `sum`/`avg`, or field/list comparisons for `pick`. |
| `aggregateModesForKind(kind, options?)` | Aggregate modes that read values of `kind`, optionally filtered by `{ comparable: true }` or `{ compiled: true }`. |
| `isCompiledAggregateMode(mode)` | Whether an aggregate mode compiles on `toSql` and `toPrisma` (`sum`, `avg`; `pick` is `check()` only). |
| `getValueShape(operator, family)` | The operand an operator takes (`'scalar'`, `'range'`, `'dayList'`, …). `family` is `'field'`, `'date'` or `'array'`, since `between` is both a field and a date operator. Throws on an operator the family doesn't have. |
| `getConditionShapeKeys(shape)` | `{ required, optional }`: the keys a node of a `ConditionShape` (`'all'`, `'any'`, `'if'`, `'field'`, `'aggregate'`, `'array'`, `'date'`) must have and the keys it may. A literal `true` / `false` is a condition too. |

To ask whether a whole rule runs on a target (windows, scope refs and operators together), use
`validateRule(rule, { target })`.

### Scope Refs

`parseScopeRef` and `readScopeRef` read the `$`-prefixed refs described in
[Scope References](#scope-references), for code that resolves refs of its own.

```ts
import { parseScopeRef, readScopeRef } from '@inixiative/json-rules';

parseScopeRef('$$.maxQty'); // { depth: 2, path: 'maxQty' }
parseScopeRef('$'); // { depth: 1, path: '' }: the element itself
parseScopeRef('maxQty'); // null: a bare ref

// scopes run outermost first; `$.` is the last, `$$.` the one before it
readScopeRef('$$.maxQty', [rootRow, order, lineItem]); // { scope: order, path: 'maxQty' }
readScopeRef('maxQty', [rootRow, order]); // { scope: order, path: 'maxQty' }
readScopeRef('$$$.x', [rootRow, order]);
// { outOfBounds: "Scope ref '$$$.x' needs depth 3 but only 2 scopes are in reach" }
```

`readScopeRef` returns the scope a ref names and the path left to read in it. It never throws:
a ref deeper than the stack comes back as `{ outOfBounds }` with the message.

`pathSegments(path)` is the list of keys a path reads, as `check()` reads it: dotted names,
bracket indices and quoted keys (`messages[0].authorId` and `["messages"][0]["authorId"]` are
both `['messages', '0', 'authorId']`). Use it, never `split('.')`, to walk a path of your own:
a dotted split misses every bracket spelling `check()` accepts.

## Error Handling

The library throws when a rule is structurally invalid, for example:

- array operators used against non-arrays
- missing `count` for count-based array rules
- invalid date values
- unsupported backend translations

It returns string errors only from runtime `check()`.

If rules come from JSON, a database, an API, or an editor, validate them first:

```ts
import { assertValidRule, validateRule } from '@inixiative/json-rules';

const result = validateRule(rule, { target: 'check' });
if (!result.ok) {
  console.error(result.errors);
}

assertValidRule(rule, { target: 'toPrisma' });
```

A key the grammar does not name is an `unknown_key` issue, on a rule node and inside its
`aggregate`, `orderBy` entries, `offset`, `fuzzy` and relative-date amounts, so a misspelled option
is reported instead of ignored. A key set to `undefined` counts as absent. An editor that keeps its
own keys on a rule strips them before validating. `check()`, `toPrisma()` and `toSql()` do not
validate a rule passed to them.

Two error classes say whose input went wrong; each sets `name`, so check with `instanceof` or
`error.name`:

| Class | Thrown when | Fix |
| --- | --- | --- |
| `UsageError` | The caller's input is missing or malformed: no `now` for a relative date, an invalid `now` or time zone, a bind never bound (`bindRule` / `bindLens` before compiling; `bindings` for `check`). | Supply the input. |
| `LensRefusal` (`code`) | The lens itself can't do it: a later layer's clamp reads what its parent hides, a clamp or source a compile has no form for, a source path that can't carry its link. | Fix the lens; `validateNarrowing` reports the same refusal as an issue. |

```ts
import { LensRefusal, UsageError } from '@inixiative/json-rules';

try {
  toPrisma(rule, { lens, now });
} catch (error) {
  if (error instanceof UsageError) /* the caller's input */;
  else if (error instanceof LensRefusal) /* the lens: error.code */;
  else throw error; // the rule's shape: validateRule reports it
}
```

A rule that reaches past the lens is neither: `toPrisma` / `toSql` under `{ lens }` throw a
plain `Error` (`"<rail>: the rule leaves the lens: …"`), which `validateRuleInLens` reports
first.

## Root-Array Rules in `check()`

When `data` is an array, the rule must be a tree of `all` / `any` whose leaves are **fieldless** `ArrayRule`s (no `field`, `arrayOperator` operates on the array itself).

```ts
const users = [
  { industry: 'tech', status: 'active' },
  { industry: 'finance', status: 'active' },
  { industry: 'tech', status: 'inactive' },
];

// "Is there any tech user AND are at least 2 active?"
check(
  {
    all: [
      { arrayOperator: ArrayOperator.any, condition: { field: 'industry', operator: Operator.equals, value: 'tech' } },
      { arrayOperator: ArrayOperator.atLeast, count: 2, condition: { field: 'status', operator: Operator.equals, value: 'active' } },
    ],
  },
  users,
);
```

`check()` throws if `data` is an array but the rule contains any field-based leaf, or if the rule is a fieldless `ArrayRule` and `data` is not an array. Root-array rules are `check()`-only: both compilers throw on a fieldless `ArrayRule`.

## Lens & Multi-Source Data

> **For the full lens guide, including the three anchor layers for `where`
> (root, model-default, relation-descent), the `all` operator filter-first
> trick, per-model enum narrowing, and a validate-then-apply usage pattern,
> see [LENS.md](./LENS.md).**
> This section covers the high-level shape and the multi-source bridges.

### What a lens is *for*

A lens is a composable, **enforceable model of authority over data** (*what a party can see and what it can do*), delegated down a chain of trust boundaries (platform → org → space → subtenant → client). Each layer can only **narrow**, never widen (`validateNarrowing` keeps the chain monotonic), and the boundary is enforced at every step:

- a rule authored against a lens can't reference outside it
  (`validateRuleInLens`, at author time);
- the row-scope **`where` is the clamp, applied server-side at execution** via
  `narrowRule`; the authored rule never sees it and can't escape it;
- what reaches an untrusted party reveals nothing hidden (`projectLens(…, { by: 'model' })`).

A lens defines a **surface area**, reused for distinct, separately-enforced
constraints that may **diverge**: the *data-flow* surface (what you receive / pass
into an interpolated template / expose to a client) vs the *reasoning* surface
(what you may author predicates against, which can be narrower than what you
get back). One predicate DSL (`Condition`) expresses both the **clamp**
(`where`) and the **use** (rules), compiling to `check` / `toPrisma` / `toSql`.
[`@inixiative/field-map`](https://github.com/inixiative/field-map) generates the schema map that feeds `@inixiative/json-rules` lenses, which in turn back [`@inixiative/permissions`](https://github.com/inixiative/permissions) relation gating, [`@inixiative/rules-builder`](https://github.com/inixiative/rules-builder) field pickers, and [`@inixiative/signet`](https://github.com/inixiative/signet) scoped tokens.

### How it's built

The `Lens` primitive is a schema-aware view layer over one or more `FieldMap`s. It enables rule authoring against multi-source data (e.g. Prisma + an external CRM), with declarative cross-source `Bridge`s and recursive `LensNarrowing`s for both schema (picks/omits/enumPicks/enumOmits) and data (`where`).

### FieldMap & FieldMapSet

A `FieldMap` is `{ models, enums? }`: models keyed by name, plus an optional enum registry scoped to that source. The type, the Prisma reader (`field-map generate`), the JSON Schema reader and the own-property readers are [`@inixiative/field-map`](https://github.com/inixiative/field-map)'s; json-rules reads a map as a `LensFieldMap` (a `FieldMap`, with its bridges stitched in and a projection's options). A `FieldMapSet` groups one or more `FieldMap`s and declares the cross-source edges between them:

```ts
import { type Bridge, type LensFieldMap, stitchFieldMaps } from '@inixiative/json-rules';

const prismaMap: LensFieldMap = {
  models: {
    Account: {
      fields: {
        id: { kind: 'scalar', type: 'String', isRequired: true, isId: true },
        tier: { kind: 'scalar', type: 'String', isRequired: false },
        region: { kind: 'scalar', type: 'String', isRequired: true },
        seats: { kind: 'scalar', type: 'Int', isRequired: true },
        tenantId: { kind: 'scalar', type: 'String', isRequired: true },
        deletedAt: { kind: 'scalar', type: 'DateTime', isRequired: false },
        orders: { kind: 'object', type: 'Order', isList: true },
        auditLogs: { kind: 'object', type: 'AuditLog', isList: true },
      },
    },
    Order: {
      fields: {
        id: { kind: 'scalar', type: 'String', isRequired: true, isId: true },
        accountId: { kind: 'scalar', type: 'String', isRequired: true },
        status: { kind: 'scalar', type: 'String', isRequired: true },
        total: { kind: 'scalar', type: 'Int', isRequired: true },
        account: {
          kind: 'object',
          type: 'Account',
          fromFields: ['accountId'],
          toFields: ['id'],
        },
      },
    },
    AuditLog: {
      fields: {
        id: { kind: 'scalar', type: 'String', isRequired: true, isId: true },
        accountId: { kind: 'scalar', type: 'String', isRequired: true },
        message: { kind: 'scalar', type: 'String', isRequired: true },
      },
    },
  },
};

const crmMap: LensFieldMap = {
  models: {
    Contact: {
      fields: {
        id: { kind: 'scalar', type: 'String', isRequired: true, isId: true },
        accountId: { kind: 'scalar', type: 'String', isRequired: true },
        industry: { kind: 'scalar', type: 'String', isRequired: true },
      },
    },
  },
};

const bridges: Bridge[] = [
  {
    endpoints: [
      { fieldMap: 'db', model: 'Account', on: 'id' },
      { fieldMap: 'crm', model: 'Contact', on: 'accountId' },
    ],
    cardinality: 'oneToOne',
  },
];

const set = stitchFieldMaps({
  maps: { db: prismaMap, crm: crmMap },
  bridges,
});
```

`stitchFieldMaps()` injects bridge entries as `kind: 'bridge'` fields on each endpoint model, addressable in rules via `<fieldMap>:<Model>` notation (e.g. `crm:Contact.industry`). Each endpoint's `on` is the symmetric join field; `indexBridges` and `toSourceQueries` read it to join the two sides (`check()` never does: it reads the rows it is given). Bridge cardinality controls list-vs-single on each side.

`on` is a dot path, read as a rule's `field` is: a column (`id`), one through to-one relations (`address.countryId`), or a value in a Json column (`meta.countryId`). It can't cross a to-many relation. The second endpoint of a `oneToMany` may also hold a list of keys, in a list column or a Json one tagged `@jsonArray` (`tagIds`). Its row then joins the row of each key once, and reads them as a list: `{ field: 'crm:Tag', arrayOperator: 'any', condition }`. A list deeper in a Json column can't be joined on, as the map doesn't say that it is one.

### Lens

```ts
// Lens extends FieldMapSet: maps and bridges live at the top level.
// Use `createLens` (it stitches bridges internally) instead of constructing by hand.
import { createLens } from '@inixiative/json-rules';

const lens = createLens({
  maps: { db: prismaMap, crm: crmMap },
  bridges,
  mapName: 'db',       // which map in `maps` holds the anchor model
  model: 'Account',    // anchor model
});
```

The lens is **schema only**; no data lives on it. Runtime data (rows, foreign tables, FE picker sources) is passed alongside, separately, when you need it.

### Relations

Relations are fields, off by default. A bare lens reads its anchor model's columns and nothing
else. The first narrowing over the base lens turns a relation on through the relation object,
never through `picks`, which names columns only:

```ts
const relationNarrowing: LensNarrowing = {
  parent: lens,
  root: { relations: { orders: {} } }, // turned on along the path
  mapDefaults: {
    db: { models: { Order: { relations: { account: {} } } } }, // wherever Order is visited, unless Account is already on the path
  },
};
validateRuleInLens(
  {
    field: 'orders',
    arrayOperator: ArrayOperator.any,
    condition: { field: 'status', operator: Operator.equals, value: 'completed' },
  },
  relationNarrowing,
); // { ok: true, errors: [] }
validateRuleInLens(
  { field: 'auditLogs', arrayOperator: ArrayOperator.any, condition: true },
  relationNarrowing,
);
// { ok: false, errors: [{ path: 'auditLogs', code: 'not_in_lens', message: ... }] }
```

- **Off is hidden.** A relation that isn't turned on can't be crossed or named (`exists` /
  `notExists` included): the gate refuses it (`not_in_lens`), `walkLensPath` and `readLensValue`
  report it `hidden`, `projectLens` doesn't list it, and `toLensSelect` / `projectRows` don't fetch
  or keep it. That covers every relation a rule, a value `path` or `$` ref, an offset, an
  `orderBy`, a source `label` / `groupBy`, or a read crosses. A bridge is turned on by its key
  (`'crm:Contact'`).
- **The relation object carries that hop's narrowing.** `relations.org = { where, picks, omits,
  relations }` narrows Org at that hop; on a model default it narrows the hop wherever the model is
  visited, and may nest further relations.
- **Only the first narrowing turns relations on; later layers narrow.** A later layer may omit a
  relation (`omits: ['org']`, which `picks` never conflicts with), or restate one its parent shows
  to add that hop's narrowing; a restatement hides nothing else. Naming a relation its parent
  doesn't show fails `validateNarrowing` (`not_visible`), and does nothing at runtime.
- **The model defaults grow a tree.** From the anchor and every spelled path, model-default
  turn-ons are followed breadth-first, each model once, at its nearest reach (ties: the earlier
  parent, then the relation declared first). Anything else is reached by spelling it under
  `root.relations`; a spelled node grows its own tree. Every posture walks the same tree, so they
  agree and stay small. `lensVisit(lens, 'org.parent')` resolves one visit on demand, as
  `projectLens` would give it, or `null`.
- **Clamps.** The first narrowing's `where`s (and source eligibility `where`s) may read any
  relation on the schema; a later layer's may read only what its parent shows, so a delegate can't
  probe a relation it can't see (`validateNarrowing` reports it; the gate refuses it and every other posture throws). A bare
  value `path` reads the root row, so only `root.where` may hold one. `toLensSelect` fetches exactly the columns clamps read, and
  `projectRows({ keepClampColumns: true })` keeps them for a re-check.

### LensNarrowing & `where`

`LensNarrowing` is a recursive tree that narrows a parent `Lens` (or another `LensNarrowing`). Each narrowing can add schema picks/omits per model, per-field enum picks/omits, and `where` clauses for data scope:

```ts
const narrowing: LensNarrowing = {
  parent: lens,
  root: {
    // path-specific narrowing at the lens anchor (Account)
    picks: ['id', 'tier', 'region'],
    where: { field: 'tenantId', operator: Operator.equals, bind: 'tenantId' },
  },
  mapDefaults: {
    db: {
      // applies wherever Account appears, root or nested
      models: {
        Account: { where: { field: 'deletedAt', operator: Operator.isEmpty } },
      },
    },
  },
};

// Persist a composed chain as StoredLens records, then rehydrate it:
const records = storeLens(narrowing, ['base', 'tenant']);
const rehydrated = composeLens(
  'tenant',
  Object.fromEntries(records.map((record) => [record.id, record])),
);
```

Composition across chained narrowings is pure intersection: relations are turned on by the first narrowing and only hidden after it. `where` clauses are anchored to the model they describe: `root.where` ANDs at the lens anchor, `mapDefaults[X].models[Y].where` injects at every visit of Y in map X, and `root.relations[R]...where` injects when the rule descends through R. Under the `all` array operator the clamp goes into the rule's window `filter`, so out-of-scope rows are dropped before the user's "every row matches" check; `check()` and `toPrisma` run it. See [LENS.md](./LENS.md) for the full anchor semantics.

### Lens Utilities

| Function | Purpose |
| --- | --- |
| `validateNarrowing(narrowing)` | Returns `{ ok, errors: { path, message, code }[] }` for structural or chain problems, one code each: `not_in_lens`, `not_visible` (an item an ancestor hid, or a relation the parent doesn't show), `conflicting_selection` (picks beside an omitted column), `wrong_kind` (a relation named in `picks`, among others), `value_not_allowed`, `invalid_source` (a labelled source declared with only one of its key and label shown, a source label / axis crossing a hidden relation or reading a hidden column, among others), `invalid_order_by`, `invalid_binding`, `invalid_value_source`, `scope_out_of_bounds`, the codes of the `LensRefusal`s it folds in (`unsupported_clamp`, among others), `unknown_key` (a key no layer, node or source takes, or no rule node in a `where`), plus the lens gate's codes for a `where`. `assertValidNarrowing` throws instead. Call at narrowing construction. |
| `assertValidFieldMaps(set)` | Throws when a field name in any map holds `.` or `:` (a path step and a bridge marker). `validateFieldMaps(set)` returns `{ ok, errors }` with code `invalid_field_name`. To check a single map, wrap it: `assertValidFieldMaps({ maps: { prisma: map } })`. |
| `projectLens(lens)` | Returns `Record<dottedPath, ProjectedVisit>`: each path the relations turned on reach keys its own resolved narrowing (path picks/omits/enums chain-intersected ∩ `mapDefaults` for the target model); a relation field appears only where it is on. Sibling paths to the same model stay independent. Use for SDK-contract / OpenAPI emission, search-field enumeration, validation whitelists. See [LENS.md §10](./LENS.md). |
| `describeRuleSources(rule, lens)` | The values a rule names at each source the lens declares, keyed like `projectLens` (`path` + `field`, with the source's `mapName` / `model`). Each field is walked scope by scope as `validateRuleInLens` walks it, so a path the gate refuses (one continuing past a to-many relation) is silent, and `mapDefaults` sources answer wherever a relation turned on reaches their model. `dynamic: true` when the set can't be enumerated: a `path` / `bind` leaf, an offset or a read amount that moves the value, a substring / pattern / range / window operator, or an operator the catalog doesn't know; callers fail closed on it. The reverse question for a reference registry ("which rows does this rule name"): join `model` + `values`. |
| `validateRuleInLens(rule, lens)` | Validates a user rule's field paths and enum values against the narrowed lens, path-aware. Returns `{ ok, errors: { path, message, code }[] }` like `validateRule` (codes such as `not_in_lens`, `operator_kind_mismatch`, `invalid_value`, `value_not_allowed`). Every relation a field, a value ref, an offset or an `orderBy` / aggregate field crosses must be turned on, and none may cross a to-many relation outside an array rule (`posts.title` is refused, as both compilers refuse it; read `posts` with an array rule). A path may address through one; a rule may only cross one under an iterator: see [LENS.md, Address vs cross](./LENS.md#address-vs-cross-to-many-relations). A bare value `path` is a root-row column, gated like a field. A rule the lens admits is then refused if it is malformed, with `validateRule`'s issues and paths (`$.condition`), except for a key that nothing reads (`unknown_key`, `unexpected_*`), which it lets be. The security gate. |
| `describeRule(rule, lens)` | `{ sources, bridgesCrossed, supportedTargets, modelVisits, errors }`: the maps a rule reads, whether it crosses a bridge, which of `check` / `toPrisma` / `toSql` can run it, every `ModelVisit` (`{ mapName, model, path }`) the rule reads, and the lens gate's `ValidationIssue`s. For routing, invalidation, and UX; `validateRuleInLens` stays the gate. |
| `prefixConditionFields(condition, prefix)` | Moves a condition onto a related record (for example, re-rooting a parent's `where` onto a child path); refuses shapes it cannot move. |
| `conditionForRootRowsWithRelatedRows(lens, path, rows)` | Builds a root-level `Condition` selecting root rows whose relation `path` (from `modelVisits`, supporting single/composite FKs, multi-hop to-one/to-many, or a terminal joined bridge) reaches any of `rows`; returns `null` when no row carries non-null join keys. |
| `getLensRoot(lensOrNarrowing)` | The base lens a narrowing chain is rooted at; a lens is its own. Throws on a cyclic chain. |
| `clampLens(lens, clamps)` | The lens with `clamps` (`{ root?: { where }, mapDefaults?: { [map]: { models: { [model]: { where?, sources? } } } } }`) ANDed into its first narrowing over the base lens, one added over a bare lens; later layers kept as they were. Only the first layer's clamps read the whole schema, so a clamp on what a later layer hides goes here. A source's `where` ANDs; its `label` / `groupBy` win, and a source clamp on a field with none adds that option set. Wheres only narrow. |
| `lensVisit(lens, relationPath, options?)` | One visit as `projectLens` (by path) gives it (its shown fields with values and options, sources, labels and axes) at a dotted relation path from the anchor (`''` for the anchor), resolved on demand: nothing is enumerated, so it is cheap on any schema. `null` when a relation on the path isn't shown there (off, omitted, or outside the model-default tree). A builder walks a lens with it instead of re-deriving the lens's rules. |
| `subLens(lens, path)` | Re-anchor a lens at a shown relation path (`{ parent, at }`) without widening its policy or model-default tree; returns the same lens on `''`, and `null` wherever `lensVisit` is `null`. Further narrowings and deeper `subLens` calls stack below it; `narrowRule` / `readLensValue` assume element rows already admitted through the parent lens, while compile, fetch, source-materialization, and `clampLens` postures throw `LensRefusal` (`unsupported_sub_lens`). |
| `walkLensPath(lens, path)` | Resolves one dotted path through the lens hop by hop: `{ outcome: 'resolved', hops, terminal, jsonSubPath }`, or `hidden` (a column it doesn't keep, or a relation it doesn't turn on there) / `missing` / `pastScalar` with the failing `index`. |
| `toManyHop(hops)` | The first to-many relation among `hops`, or `undefined`. A walk's `hops` include the field the path ends on, so pass the ones before it: `toManyHop(walkLensPath(lens, path).hops.slice(0, -1))`. |
| `readLensValue(lens, row, path, options?)` | One value off a row, as the lens shows it: `{ ok: true, value }`, or `{ ok: false, reason }`, where `reason` is `hidden` / `missing` / `pastScalar` (the walk `validateRuleInLens` gates a field with), `relation` (the path ends on rows, not a value) or `list` (it crosses a to-many). Each row on the way, the root included, is checked against its visit's clamps: one a clamp hides, or a missing one, reads `null`. Only own properties are read, into a Json column too. `options` is what each clamp is checked with (`now`, `bindings`). For values a template interpolates. |
| `orderRecords(items, orderBy)` | Records sorted by an `OrderBy` exactly as a window orders them on every rail: each key in turn, own-property path reads, `dir` order, NULL or absent last in either direction, ties in input order. Returns a new array. Strings sort in JavaScript code-unit order, which can differ from a database's collation (see [Where the Rails Differ](#where-the-rails-differ)). |
| `narrowRule(rule, narrowing)` | Composes the user rule with the lens's `where` clauses, injecting each at its anchor in the rule tree. Under an `all`, the clamp goes into the rule's window `filter`, which `check()` evaluates and `toPrisma` folds into the rule (`toSql` compiles no relation arrays). Other rules pass to `check` / `toPrisma` / `toSql`. |
| `coerceValue(expression, lens)` | Stamps each `distinct` / `min` / `max` / `pick` over a DateTime column with `coerceType: 'DateTime'`, so rows that carry dates as ISO strings (plain JSON) read them as dates. Leaves other kinds (a Decimal `min` / `max` still returns the value as stored), an aggregate that names its own `coerceType`, and one the lens can't type. |
| `coerceRule(rule, lens)` | Stamps each field rule with its field's `coerceType` from the lens (`Int`, `Float`, `Decimal`, `BigInt`, `DateTime`, `Boolean`, `String`). Leaves date rules, aggregate comparisons, rules that already carry a `coerceType`, and anything below a Json column alone. |

```ts
import { coerceRule, Operator } from '@inixiative/json-rules';

// Account.seats is { kind: 'scalar', type: 'Int' } in the lens's map
coerceRule({ field: 'seats', operator: Operator.equals, value: '3' }, lens);
// { field: 'seats', operator: 'equals', value: '3', coerceType: 'Int' }
```

### Bindings in a Lens

A narrowing's `where` and `sources` conditions can hold `{ bind }` tokens, filled per request.

```ts
import { bindLens, listLensBindings } from '@inixiative/json-rules';

const narrowing: LensNarrowing = {
  parent: lens,
  root: { where: { field: 'tenantId', operator: Operator.equals, bind: 'tenantId' } },
};

listLensBindings(narrowing); // ['tenantId']
const bound = bindLens(narrowing, { tenantId: 't-42' });
// bound.root.where => { field: 'tenantId', operator: 'equals', value: 't-42' }
```

| Function | Purpose |
| --- | --- |
| `listLensBindings(lensOrNarrowing)` | The bind names the whole narrowing chain requires, sorted. `bindOptional` tokens are left out, and a `parent:name` reference counts as `name`. |
| `bindLens(lensOrNarrowing, bindings)` | Returns a new narrowing chain with every covered token replaced by its value; uncovered tokens stay, so binding can happen in stages. `parent:name` draws the value of `name`. A bare lens comes back unchanged. The result has the input's type (`bindLens<T extends Lens \| LensNarrowing>(…): T`). The input is not mutated. |

A layer may not re-declare a bind name an ancestor declares; it reads the inherited one as
`parent:name`. `validateNarrowing` reports a collision or a dangling `parent:` reference as
`invalid_binding`.

### Option Sources

A narrowing node's `sources` declares where a field's selectable values come from: a bare
eligibility `Condition`, or a `SourceSpec` `{ where?, label?, groupBy? }`. Two functions turn
the declarations into option sets, and `projectLens(lens, { sourceValues })` attaches the result
to each field as `options`. A source decorates a field the lens shows: one declared on a hidden
field does nothing, and a shown key with no source offers nothing. The layer that declares a
labelled source (directly, via `mapDefaults`, or via a new `from: 'mapDefaults'` pointer) shows
both the key and its label, or neither (`invalid_source`). Under `jsonRules.lens.strictSources`
(default `true`), rules compare the key and cannot compare the label (`source_label_not_comparable`),
while presence tests, lens/source `where` clamps, window `orderBy`, and value reads stay allowed. A
later layer that hides the label shuts the source. See
[LENS.md](./LENS.md), "Sources: how a shown field is filled".

```ts
import {
  executePrismaPlan,
  type LensNarrowing,
  materializeSourceQuery,
  materializeSources,
  Operator,
  projectLens,
  toSourceQueries,
} from '@inixiative/json-rules';

const sourceNarrowing: LensNarrowing = {
  parent: lens,
  root: {
    where: { field: 'tenantId', operator: Operator.equals, value: 't-1' },
    sources: { region: { field: 'deletedAt', operator: Operator.notExists } },
  },
};

// Against a database: one DISTINCT query per sourced field, in Prisma and SQL form.
const [query] = toSourceQueries(sourceNarrowing);
// query.path => 'Account', query.field => 'region'
// query.composedWhere => the node's `where` AND the source's eligibility, narrowed as a rule is
// query.prisma => { model: 'Account', distinct: ['region'], select: { region: true }, where: { AND: [...] } }
// query.sql => { sql: 'SELECT DISTINCT "t0"."region" FROM "Account" AS "t0" WHERE (...)', params: ['t-1'] }
// A query with `recheck` (a source across a bridge) returns candidates; see "Sources across a bridge".
// `steps` (a count step, a column reference) resolve through executePrismaPlan first.
// `prisma`: your PrismaClient instance
const { distinct, select, where, steps } = query.prisma; // query.model === 'Account'
const rows = await prisma.account.findMany({
  distinct,
  select,
  where: steps ? await executePrismaPlan({ steps }, prisma) : where,
});
const values = materializeSourceQuery(query, rows); // { path, mapName, model, field, options: [{ value }] }

// Or from rows already fetched under the lens (relations inline):
const accounts = [
  { id: 'acct_42', tenantId: 't-1', region: 'us', deletedAt: null },
  { id: 'acct_43', tenantId: 't-1', region: 'eu', deletedAt: null },
];
const all = materializeSources(sourceNarrowing, accounts);

const projection = projectLens(sourceNarrowing, { sourceValues: all });
// projection.Account.fields.region.options => [{ value: 'eu' }, { value: 'us' }]
```

| Function | Purpose |
| --- | --- |
| `toSourceQueries(lensOrNarrowing, options?)` | `SourceQuery[]`, one per sourced field: `{ path, mapName, model, field, label?, groupBy?, composedWhere, prisma, sql, recheck? }`. `options` is the clock (`now`, `timeZone`, `weekStart`) a relative date in the where compiles with: required for one, a plain usage error without it; bind a lens's binds with `bindLens` first. `prisma.steps` is present when the where needs `executePrismaPlan` (a count step, or a column reference to resolve): query with the where it returns. `sql.sql` is `null` with an `error` when SQL can't express the where. A source that reads across a bridge gets an over-fetching query and a `recheck`: its rows are candidates, not options (see "Sources across a bridge"). `distinct` is the value and a sibling label column; a grouped source or a dotted label drops it, so every label comes back and the least one is picked. |
| `materializeSourceQuery(query, rows, { rowShape?, lens?, now?, … })` | One query's fetched rows as `SourceValues`: `{ path, mapName, model, field, label?, groupBy?, options }`. `rowShape` is `'prisma'` (default: a dotted `label` and each `groupBy` axis come nested) or `'sql'` (they come flat as `__label` / `__group_i`). Options are deduplicated and ordered by value, or in the query's own order with `order: SourceOptionOrder.query`. A query with `recheck` needs `lens` and rows holding the far side: it re-checks each candidate (`check`, with the clock and bindings given) and reads a bridged label or axis from the far side; a missing far side is a `UsageError`. |
| `materializeSources(lensOrNarrowing, rows, options?)` | `SourceValues[]` for every sourced field, from the rows the lens fetches: `toLensSelect`'s rows as fetched, or as `projectRows(…, { keepClampColumns: true })` keeps them. A viewer's projection drops what sources read: a row lacking any key a read walks (through each relation and list element to the column) that a source or a clamp on its path reads throws a `UsageError` (a fetch returns every key it selects, NULL as `null`). The path is walked down the rows (the tree is its link), each level's clamps met, and each row it reaches must meet, through `check()` with `options`, its visit's clamps, its source `where` narrowed as a rule is, the guards of the relations its label and axes cross and the values the lens allows, so it offers what `toSourceQueries` does. A scalar-list field gives one option per element; a value takes its least label. A `from: 'mapDefaults'` source throws (see below). |

Options never offer a value the lens disallows: `projectLens` drops fetched values outside a
field's allowed set, every one on a shut source, and every one fetched under a hidden label
(`SourceValues.label`), and strips groups fetched under any hidden axis (`SourceValues.groupBy`).
Nor do they come through a row the lens hides: each source `where` is
narrowed under the whole lens as `narrowRule` narrows a rule: every relation it crosses carries
that visit's clamps, inside an array condition (into its `condition`, or its `filter` under `all`,
a window or no condition) and on each hop and terminal relation of a dotted path. A clamp a rule
couldn't carry there (one narrowRule can't re-root, a to-many relation read flat) is refused, as
it is for a rule; so is a source whose query has a window toPrisma can't compile (by its shape,
before anything compiles; `materializeSources` refuses it too, so the two never disagree).

### Two kinds of source

A source declared down a relation path offers the rows **reachable** from there: the path is
carried down through each relation's inverse (where the map declares one), and every clamp above
it with it, so a Tag source under `User.tagAttachments.tag` offers the tags a live
attachment of an in-tenant user points at. When a field should offer every row the lens lets its
model show (linked or not, what a rule may *name*), point the path source at the model's own
source:

```ts
const pointerNarrowing: LensNarrowing = {
  parent: lens,
  root: {
    where: { field: 'tenantId', operator: Operator.equals, bind: 'tenantId' },
    relations: {
      orders: {
        sources: { status: { from: 'mapDefaults' } }, // points to Order's own model source
      },
    },
  },
  mapDefaults: {
    db: {
      models: {
        Order: {
          sources: {
            status: { where: { field: 'total', operator: Operator.greaterThan, value: 0 } },
          },
        },
      },
    },
  },
};
```

`from: 'mapDefaults'` resolves where it sits (`mapDefaults[<this path's map>].models[<this path's
model>].sources[<field>]`) and takes that source's eligibility (tenancy included), label and
axes; its own `where`, and child layers, only narrow it. A pointer drops the clamps the path
carries down only in the layer that declares it: every layer before or after it still carries
theirs, so a child's pointer can only narrow what its parent gave, and a tenant layer added after a
pointer always narrows it. How depends on how it scopes: through `mapDefaults` (the model's own
clamp or source) the pointer still offers unlinked rows; through a root `where` the clamp can only
reach the pointer down the path, so it offers just the linked rows, and across a bridge the
clamp comes back as the query's `recheck` (below). Scope tenancy through `mapDefaults` to keep a pointer's unlinked rows.
A pointer whose model declares no source fails `validateNarrowing` (`invalid_source`) and throws
from `projectLens` (by path) / `toSourceQueries` / `materializeSources`, even where a layer hides
its field; `projectLens(…, { by: 'model' })` and `describeRuleSources` read the lens without
validating it. Across a bridge it is how a picker gets options at all: the
model source compiles against the far map alone, with that map's own tenancy, where a path source
over-fetches and re-checks (see "Sources across a bridge"). A clamp a path can't carry down (a relation whose
map declares no inverse) is a `LensRefusal`, never an empty list. `materializeSources` refuses a pointer, because a fetched collection can't hold unlinked
rows; query it with `toSourceQueries` and `materializeSourceQuery`.

### Sources across a bridge

A source whose path, `where`, `label` or an axis reads across a bridge can't be decided by one
database: each holds one side. `toSourceQueries` still returns a real query for the side it can
see, and marks it with `recheck`:

- **The query over-fetches.** What reads across the bridge compiles to TRUE (the compilers'
  over-fetch), so the query never pre-filters on what it can't see: its rows are a **superset** of
  the true options. Everything local is still decided by the database.
- **`recheck` is what the database couldn't decide**: the conjuncts of `composedWhere` that read
  across a bridge, or `true` when only the label or an axis does. **If `recheck` is present, the
  query's rows are candidates, not options.** A source that reads no bridge has no `recheck`.
- **The query selects local columns only:** the value, a local label and local axes, the local
  columns `recheck` reads, and each crossed bridge's local `on` key (under the local relations the
  read crosses first). It drops `distinct`, since candidates differ in what the re-check reads. A
  label or axis across the bridge is not selected.
- **Load the far side, then materialize.** Put the far row inline on each candidate under its
  bridge field (the `indexBridges` shape: one row, or a list where the bridge names many) and
  call `materializeSourceQuery(query, rows, { lens, rowShape?, now? })`. It requires every key the
  re-check and a bridged label or axis read, as `materializeSources` does (a candidate without
  the far side, a far row without a column read, or a list where the bridge names one row throws a
  `UsageError`), keeps the candidates `check(recheck, row)` holds, and reads the label and axes
  across the bridge from the far side, in either row shape. Without `lens` it throws.
- **A source past a bridge** (its path crosses one) is queried against its own model's map; the
  clamps above it are carried back across the bridge through the far model's bridge field, and
  come back as its `recheck`, so each candidate holds the near rows inline
  (`{ id, industry, 'db:Account': [{ tier, … }] }`).
- **A re-check reading into a Json column selects the column whole** (`meta: true`, never a nested
  select into it); the re-check reads inside it in memory.
- **SQL rows are flat**, so a bridged query whose re-check reads through a local relation has
  `sql.sql: null` (with `sql.error`); run the Prisma form.

```ts
const bridgedSourceNarrowing: LensNarrowing = {
  parent: lens,
  root: {
    relations: { 'crm:Contact': {} },
    sources: {
      region: { field: 'crm:Contact.industry', operator: Operator.equals, value: 'fintech' },
    },
  },
};
const [query] = toSourceQueries(bridgedSourceNarrowing, { now });
const { distinct, select, where, steps } = query.prisma; // query.model === 'Account'
const candidates = await prisma.account.findMany({
  distinct,
  select,
  where: steps ? await executePrismaPlan({ steps }, prisma) : where,
}); // a superset when `recheck` is present
const rows = query.recheck === undefined ? candidates : await loadFarSide(candidates); // your join
const values = materializeSourceQuery(query, rows, { lens: bridgedSourceNarrowing, now });
```

`materializeSources` over fetched rows still answers a path source across a bridge when the caller
supplies the root rows with the far side inline (`{ id, tier, region, 'crm:Contact': { id,
accountId, industry } }`); a pointer (`from: 'mapDefaults'`) always goes through the query.

### Fetching Under a Lens

`toLensSelect` and `projectRows` fetch the rows a lens shows and cut them to it.

```ts
import {
  bindLens,
  check,
  executePrismaPlan,
  narrowRule,
  Operator,
  projectRows,
  toLensSelect,
  toPrisma,
} from '@inixiative/json-rules';

const tenantView = bindLens(narrowing, { tenantId: 't-1' });
const tierRule = { field: 'tier', operator: Operator.equals, value: 'enterprise' };

const where = await executePrismaPlan(toPrisma(true, { lens: tenantView, now }), prisma);
const rows = await prisma.account.findMany({ where, ...toLensSelect(tenantView, { now }) });
const shown = projectRows(tenantView, rows, { now });   // what a viewer may see
// To re-test the clamps in memory later (never return this to a viewer):
const forRecheck = projectRows(tenantView, rows, { keepClampColumns: true, now });
const holds = forRecheck.filter((row) => check(narrowRule(tierRule, tenantView), row, { now }) === true);
```

| Function | Purpose |
| --- | --- |
| `toLensSelect(lensOrNarrowing, options?)` | `{ select }` for `findMany` at the base model, with `orderBy` beside it when the lens orders the root rows (`root.orderBy`, or a model default on the root model); spread both into the query. It selects each visit's visible columns and the relations turned on there (one that is off is not fetched; the model-default tree bounds it), and every column a `where` on the way reads. A to-many relation carries its visit's clamps compiled as its `where`, so related rows come pre-narrowed, unless a clamp reads that list: a clamp reads it whole, as the database does, so it is fetched whole and `projectRows` cuts it. A to-one relation takes no `where` in Prisma, so `projectRows` drops one its clamp hides. A relation that shows no column (one turned on with all its columns hidden, or one a clamp reads only for presence or a count) is fetched by its key alone (the join key, else `id`), even a hidden one, as a clamp's columns are; never another column. The fetch carries it for the re-check and a viewer's projection drops it; a model with no key is not fetched, and presence on it can't be re-checked from fetched rows. A root that shows no column is selected by its `id` likewise. Bridges are skipped. It also selects what each projected source reads (the value, its label and axes, and every column and relation its option query's condition reads), as it does a clamp's columns, so `materializeSources` over the fetched rows offers what the database does; a viewer's projection drops them. For a source across a bridge that is its local reads: what it reads on this side, hidden or not, and each crossed bridge's local `on` key, so the rows plus the far side loaded under its bridge field answer it. A to-many relation's clamp that needs a counting step (a count or an aggregate), or has a window toPrisma can't compile, is refused (a `LensRefusal`, which `validateNarrowing` reports) before anything compiles. `options` is the clock for compiling the clamps. The root's own clamps are the query's `where`: `toPrisma(rule, { lens })`. |
| `projectRows(lensOrNarrowing, rows, options?)` | Rows cut to what the lens shows, recursively. Hidden columns, and relations that are off or omitted, are removed. A row a visit's `where` hides is dropped from the root or a list, and a to-one row becomes `null`. `keepClampColumns: true` keeps the columns those `where`s and the projected sources read, even hidden ones, and a hidden to-one row, or a hidden row of a list a clamp reads, as those columns alone, so `check(narrowRule(rule, lens), row)` re-tests the clamps as the database does, for any rule the lens admits; that output carries hidden values, so never return it to a viewer. The other options (`now`, `bindings`) are what each `where` is checked with. A `Decimal` column's value, whether a Decimal.js-like object such as Prisma's `Decimal` (anything with `toNumber()`) or a numeric string, comes back a number, a list column element by element; a non-numeric value passes through. Plain JSON out. |

### Supplied bridges (no join)

A bridge usually joins on a field of each side (`on`). A **supplied bridge** has none: its far row
is not found by a key, the caller puts it on the record under its endpoint key, and the lens reads
it like any bridge. Who is acting is the case it exists for (permissions' `actor:` rows).

```ts
const actorBridge: Bridge = {
  endpoints: [{ fieldMap: 'db', model: 'Account' }, { fieldMap: 'actor', model: 'User' }],
  cardinality: 'oneToOne',
};
// lens root: relations: { 'actor:User': {} }
const ownedAccount = { id: 'acct_42', ownerId: 'u_1' };
const actorUser = { id: 'u_1' };
check({ field: 'ownerId', operator: Operator.equals, path: 'actor:User.id' }, {
  ...ownedAccount,
  'actor:User': actorUser,
}); // true
```

The first endpoint may name only its map. The bridge then starts from every model of that map,
so one declaration makes the far row readable from all of them and from no other map:

```ts
const fromAnyModelOfDb: Bridge = {
  endpoints: [{ fieldMap: 'db' }, { fieldMap: 'actor', model: 'User' }],
  cardinality: 'oneToOne',
};
```

Only a supplied bridge may leave the model out, since a joined bridge gives its far end a field
back to one model; the far end always names a model. A model that already has a bridge to the
same far model is refused, as two bridges to one model always are.

A supplied bridge is one-to-one; an `on` on one side only is refused (`stitchFieldMaps`).
`indexBridges` skips it, and a source read across it fetches no local key. `isJoinedBridge`
tells the two apart (`JoinedBridge`, `SuppliedBridge`).

### A rule with part of its row known: `preResolve`

`preResolve(rule, known)` answers what it can now and returns the rule that is left. It holds on the
rest of the row exactly when the whole rule holds on the whole row, so the known part (who is
acting, say) need not go where the rest is checked:

```ts
import { preResolve } from '@inixiative/json-rules';

const known = { 'actor:User': { role: 'admin', seats: 5 } };
const isAdmin = { field: 'actor:User.role', operator: 'equals', value: 'admin' };

preResolve(
  { all: [isAdmin, { field: 'seats', operator: 'lessThanEquals', path: 'actor:User.seats' }] },
  known,
); // { field: 'seats', operator: 'lessThanEquals', value: 5 }
```

- **A path `known` has no value for is not known yet**, and its test stays in the rule. `null` says it
  is known to be empty, with all that is below it: `{ 'actor:User': null }` for nobody. That reads as
  `check()` reads it (`absent` included). A list is known whole.
- **The options are `check()`'s.** A supplied `{ bind }` becomes its value. A required one that isn't
  supplied throws if its test is answered now, and otherwise stays in the rule.
- **Put what isn't known yet in `field`.** A known field compared with a path that isn't known throws,
  and so does a rule on a known list that reads something not known.
- **Compare with a field, not with a whole object.** Writing the object in would send every field it
  has, so that throws.
- **Relative dates on a field that isn't known stay relative**, and read the clock when the rest is
  checked.

### Evaluating Across Bridges

`path:` refs (used for value comparisons) walk via the same dotted-path mechanism as `field:`. Bridge keys (`'crm:Contact'`) are plain object properties, so `path: 'crm:Contact.industry'` works in both `field:` (left side) and `path:` (right side) positions.

**Limitations to know:**

- **1-many bridge arrays are not iterable mid-path.** `field: 'crm:MarketingEvent.campaign'` or `path: 'crm:MarketingEvent.campaign'` returns `undefined` when the bridge value is an array: a path read follows own properties one segment at a time and doesn't fan out across array elements. Use a numeric index (`crm:MarketingEvent.0.campaign` or `crm:MarketingEvent[0].campaign`) or `arrayOperator` on the `field:` side to iterate. A name on `Object.prototype` (`constructor`, `toString`) reads as absent.
- **Bridge keys are plain object properties.** `check()` doesn't consult `lens.bridges`; `recordWithBridgeData(set, 'app:Doc', record, data)` fills them from the same `data` `indexBridges` takes (rows keyed `map:Model`; a supplied bridge's second endpoint gets one row). It drops every key the record carries that names a model of the set's maps (a record cannot bring its own `actor:User`), puts each joined bridge's far row (found by `on`) and each supplied bridge's given row under its endpoint key, and strips bridge keys from the far rows it embeds.


Use `recordWithBridgeData` (with `indexBridges` cached once when evaluating many records) rather than embedding bridge properties by hand, so untrusted records cannot spoof bridge keys and chained bridges populate automatically:

```ts
import { check, indexBridges, Operator, recordWithBridgeData } from '@inixiative/json-rules';

const account = { id: 'acct_42', tier: 'enterprise', region: 'us' };
const bridgeData = {
  'crm:Contact': [{ id: 'c_9', accountId: 'acct_42', industry: 'fintech' }],
};
const dictionary = indexBridges(set, bridgeData);

// Embeds joined and supplied bridge rows while stripping any caller-supplied bridge keys
const data = recordWithBridgeData(set, 'db:Account', account, bridgeData, dictionary);

// Rule references the bridge key in the path
const rule = { field: 'crm:Contact.industry', operator: Operator.equals, value: 'fintech' };
check(rule, data); // true
```

Helper functions `endpointKey`, `parseEndpointKey`, `relationTargetOf`, and `declaredEnumValues` inspect stitched field maps and bridge endpoints directly. For **batch evaluation**, index `bridgeData` once with `indexBridges` and pass `dictionary` to `recordWithBridgeData` for each anchor row:

```ts
const accounts = [account];
const enriched = accounts.map((a) =>
  recordWithBridgeData(set, 'db:Account', a, bridgeData, dictionary),
);

check(
  {
    arrayOperator: ArrayOperator.any,
    condition: { field: 'crm:Contact.industry', operator: Operator.equals, value: 'fintech' },
  },
  enriched,
); // true
```

The lens schema (with `Bridge.endpoints[*].on`) tells `indexBridges` and `recordWithBridgeData` how to join foreign data, and `check()` walks the resulting plain object graph.

## Examples

See [`examples/basic-validation.ts`](../examples/basic-validation.ts), [`examples/array-operations.ts`](../examples/array-operations.ts), [`examples/aggregate-rules.ts`](../examples/aggregate-rules.ts), [`examples/date-operations.ts`](../examples/date-operations.ts), [`examples/timezone-handling.ts`](../examples/timezone-handling.ts), and [`examples/advanced-features.ts`](../examples/advanced-features.ts).

## License

MIT
