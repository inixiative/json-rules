# How it compares

Suppose a multi-tenant SaaS application lets an account manager save a rule in JSON: select enterprise accounts that have at least two completed orders in the last 90 days summing to `$1,000` or more, while keeping every tenant isolated to its own rows and hiding internal notes columns.

The application needs the same JSON rule in three places:

1. **Validate one account in memory** (form save, webhook handler, permission check) with a readable error message.
2. **Query matching accounts from PostgreSQL through Prisma or SQL** without maintaining a second hand-written query builder that drifts on NULLs, timezones, or joins.
3. **Constrain what untrusted authors can reference and see** so a saved rule cannot read hidden columns or escape its tenant boundary, and returned rows drop hidden columns and out-of-scope child orders.

In `@inixiative/json-rules`, one `Condition` JSON object plus one `LensNarrowing` handles all three: `validateRuleInLens` gates the rule at save time, `check` evaluates it in memory, `toPrisma` + `executePrismaPlan` (or `toSql` / `toWhereSql`) compiles the narrowed query against PostgreSQL or MySQL, and `projectRows` trims fetched rows to the lens surface.

## Feature comparison

Repository sizes come from the GitHub `/languages` API (total tracked source bytes, including tests) queried on 2026-12-21. `@inixiative/json-rules` production code is 902 KB (23,198 lines across 157 files) plus 1.7 MB of tests (216 test files, 3,701 tests, 10,399 assertions).

| Capability | @inixiative/json-rules | json-rules-engine | json-logic-js | sift | mingo | @marcbachmann/cel-js | @ucast/* + @casl/prisma | GoRules ZEN Engine |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
| Rule representation | Plain JSON AST (`Condition`) | Plain JSON (`conditions` + `event`) [J1] | Plain JSON prefix trees [L1] | MongoDB query JSON (plus JS functions/RegExp) [S1] | MongoDB query/pipeline JSON [M1] | CEL expression strings [C1] | Mongo/Prisma JSON parsed to AST [U1][P1] | JDM JSON decision graphs + ZEN expression strings [Z1][Z2] |
| Runs in-process in JS/TS | Yes (pure TS) | Yes (JS + TS types) [J1] | Yes (JS) [L1] | Yes (TS/JS) [S1] | Yes (TS/JS) [M1] | Yes (zero-dep JS/TS) [C1] | Yes (TS/JS) [U1][P1] | Yes, via native Rust N-API binding (`@gorules/zen-engine`) [Z1] |
| Compiles rules to SQL `WHERE` | Yes (`toSql` parameterized Postgres + joins; `toWhereSql` inline Postgres/MySQL + uncorrelated subqueries) | No (in-memory only) [J1] | No (in-memory only) [L1] | No (in-memory only) [S1] | No (in-memory only) [M1] | No (in-memory only) [C1] | Yes, `@ucast/sql` emits parameterized SQL for supported operators [U2] | No (in-memory only) [Z1] |
| Compiles rules to Prisma query plans | Yes (`toPrisma` + `executePrismaPlan`, multi-step `groupBy` for relation counts/`sum`/`avg`, opt-in Postgres `rawWhere`) | No [J1] | No [L1] | No [S1] | No [M1] | No [C1] | Partial: `@casl/prisma` emits Prisma `WhereInput` via `accessibleBy` (no multi-step `groupBy` aggregates/counts; JSON and list equality unimplemented in runtime interpreter) [P1][P2] | No [Z1] |
| Cross-rail NULL parity (negations keep NULLs) | Yes: `check`, `toSql`, `toWhereSql`, and `toPrisma` verified via PGlite and MySQL differential suites | n/a (in-memory only) [J1] | n/a (in-memory only) [L1] | n/a (in-memory only) [S1] | n/a (in-memory only) [M1] | n/a (in-memory only) [C1] | No built-in NULL-keeping negation rewrite across JS and SQL/Prisma [U2][P1] | n/a (in-memory only) [Z1] |
| Relation array quantifiers & aggregates (`atLeast`, `sum`, `avg`, windowing) | Yes (`all`, `any`, `none`, `atLeast`, `atMost`, `exactly`, `empty`, `notEmpty`; `sum`, `avg`, `pick`; `filter`/`orderBy`/`take`/`skip`) | Operators + custom array decorators (`someFact`, `everyFact`) [J1][J2] | `all`, `none`, `some`, `filter`, `map`, `reduce` [L2] | `$all`, `$size`, `$elemMatch` [S1] | Full MongoDB query + aggregation pipeline (`$group`, `$sum`, `$avg`, `$sort`) [M1][M2] | CEL macros (`all`, `exists`, `exists_one`, `filter`, `map`) [C1][C2] | Basic relation filters (`some`, `every`, `none`) in `@casl/prisma`; no count/aggregate planner [U1][P1] | ZEN expression array helpers (`all`, `some`, `filter`, `sum`, `avg`, `flatMap`) [Z2] |
| Timezone-aware relative & calendar dates | Yes (explicit `now`, IANA `timeZone`, `{ ago }`, `{ ahead }`, `{ this/last/next }`, `{ start/end }`, `dayIn`/`dayNotIn`, compiled across rails) | No built-in date/calendar AST (custom facts/operators) [J1][J2] | No built-in date operators [L2] | No built-in calendar date expressions [S1] | MongoDB date aggregation operators (`$dateAdd`, `$dateDiff`, etc.) in memory [M2] | `timestamp` / `duration` types in CEL [C1][C2] | No built-in relative date AST [U1][P1] | Built-in date functions (`d(...)`, `add`, `diff`, `startOf`) in ZEN expressions [Z2] |
| Computed values & ordered categorization | Yes (`evaluateValue`, `categorize`, `inferValueType`, `describeValue`) | Rules emit `{ type, params }` events, not typed value expressions [J1] | Any expression returns a value (`if`, arithmetic, `cat`) [L2] | No (boolean predicate matcher only) [S1] | Yes (MongoDB aggregation pipeline stages) [M2] | Yes (expressions return typed values) [C1] | No (boolean condition AST only) [U1] | Yes (decision tables, expression nodes, switch nodes) [Z1] |
| Positive-rule validation (fail-closed on absent data) | Yes (`validateRule({ positive: 'strict', rowKey })` + `check({ absent: 'unknown' })`) | No [J1] | No [L1] | No [S1] | No [M1] | No [C1] | No [U1][P1] | No [Z1] |
| Monotonic schema lenses & response trimming | Yes (`createLens`, `LensNarrowing`, `validateRuleInLens`, `narrowRule`, `toLensSelect`, `projectRows`, `readLensValue`) | No [J1] | No [L1] | No [S1] | No [M1] | Environment type-checking for variables/fields only; no row clamps or projection [C1] | No (permission rules filter actions/records, not multi-layer field/enum/clamp lenses) [U1][P1] | Static workspace type analysis on JDM documents; no row-clamp lens or projection [Z1] |
| Cross-source joins / bridges | Yes (`stitchFieldMaps`, `indexBridges`, `recordWithBridgeData`, joined and supplied bridges, bridged option sources) | Async dynamic facts via `Almanac` [J3] | Caller pre-assembles input JSON [L1] | Caller pre-assembles JS objects [S1] | Caller pre-assembles JS objects [M1] | Caller supplies context object [C1] | Caller supplies object / DB query [U1][P1] | Caller passes input JSON or custom node loader [Z1] |
| Algebraic condition simplification | Yes (`simplifyCondition`: constant folding, interval tightening, membership merging, absorption, factoring) | No [J1] | No [L1] | No [S1] | No [M1] | No [C1] | No [U1] | Pre-compiled expression bytecode, not condition AST simplification [Z1] |
| Schema-driven editor catalog | Yes (`getOperatorsForKind`, `getValueShape`, `lensVisit`, `projectLens`, `@inixiative/rules-builder`) | No built-in schema catalog [J1] | No [L1] | No [S1] | No [M1] | No [C1] | No [U1] | Open-source React JDM Editor (`@gorules/jdm-editor`) [Z1] |
| Repo source size (GitHub `/languages`, 2026-12-21) | 2.6 MB (902 KB prod, 1.7 MB tests) | 190 KB | 27 KB | 95 KB | 1.4 MB | 494 KB | 361 KB (`ucast`) / 583 KB (`casl`) | 3.3 MB (Rust + bindings) |
| License | MIT | ISC [J4] | MIT [L3] | MIT [S2] | MIT [M3] | MIT [C3] | Apache-2.0 (`ucast`) [U3] / MIT (`casl`) [P3] | MIT [Z3] |

## Scope boundaries

These are the boundaries of `@inixiative/json-rules`:

- **Pure TypeScript runtime.** `@inixiative/json-rules` runs in-process in TypeScript (Bun or Node) and does not ship native Rust, Go, Python, or JVM bindings or a standalone HTTP/gRPC server.
- **No arbitrary user callbacks or Turing-complete scripting inside rules.** Conditions and value expressions are strictly serializable JSON with zero closures, loops, or arbitrary JS expressions so untrusted tenant rules stay safe to store, validate, simplify, and compile.
- **Database compilation covers supported subsets per rail.** `toSql` targets PostgreSQL `WHERE` + `LEFT JOIN` fragments (no relation subqueries or windowing); `toWhereSql` targets inline PostgreSQL and MySQL predicates with caller column maps and uncorrelated `IN (SELECT ...)` subqueries; `toPrisma` compiles scalar, relation, count, aggregate, and extremal window rules, and requires opting into `@inixiative/prisma-raw-where` on PostgreSQL for single-model leaves Prisma's `where` API cannot express (`matches`, `dayIn`, row-level offsets). `evaluateValue`, `categorize`, `pick`, `$$.` scope references, and non-extremal windows run in memory (`check`) only.
- **Single-rule evaluator, not a cross-rule DAG or workflow orchestrator.** The core evaluates and compiles one rule at a time (`describeRule` reports `modelVisits` and `describeRuleSources` reports referenced source values, while cross-rule ordering, dependency graphs, and event dispatch stay in the application).
- **Explicit clock and per-evaluation timezone.** Relative date rules throw `UsageError` when `now` is omitted; there is no implicit `Date.now()` fallback. One evaluation resolves one IANA `timeZone` (per-record companion timezone columns are documented as unbuilt in [docs/TIMEZONE.md](./docs/TIMEZONE.md)).

## Sources

Checked 2026-12-21 against primary repositories, official documentation, and live GitHub `/languages` API responses (`inixiative/json-rules`, `CacheControl/json-rules-engine`, `jwadhams/json-logic-js`, `crcn/sift.js`, `kofrasa/mingo`, `marcbachmann/cel-js`, `stalniy/ucast`, `stalniy/casl`, `gorules/zen`).

json-rules-engine
- [J1] https://github.com/CacheControl/json-rules-engine/blob/master/docs/rules.md
- [J2] https://github.com/CacheControl/json-rules-engine/blob/master/docs/engine.md
- [J3] https://github.com/CacheControl/json-rules-engine/blob/master/docs/almanac.md
- [J4] https://github.com/CacheControl/json-rules-engine/blob/master/LICENSE

json-logic-js
- [L1] https://github.com/jwadhams/json-logic-js/blob/master/README.md
- [L2] https://jsonlogic.com/operations.html
- [L3] https://github.com/jwadhams/json-logic-js/blob/master/LICENSE

sift
- [S1] https://github.com/crcn/sift.js/blob/master/README.md
- [S2] https://github.com/crcn/sift.js/blob/master/package.json

mingo
- [M1] https://github.com/kofrasa/mingo/blob/main/README.md
- [M2] https://github.com/kofrasa/mingo/tree/main/src/operators
- [M3] https://github.com/kofrasa/mingo/blob/main/LICENSE

@marcbachmann/cel-js
- [C1] https://github.com/marcbachmann/cel-js/blob/main/README.md
- [C2] https://github.com/google/cel-spec/blob/master/doc/langdef.md
- [C3] https://github.com/marcbachmann/cel-js/blob/main/LICENSE

@ucast/* and @casl/prisma
- [U1] https://github.com/stalniy/ucast/blob/main/README.md
- [U2] https://github.com/stalniy/ucast/blob/main/packages/sql/README.md
- [U3] https://github.com/stalniy/ucast/blob/main/LICENSE
- [P1] https://github.com/stalniy/casl/blob/main/packages/casl-prisma/README.md
- [P2] https://casl.js.org/v7/en/package/casl-prisma/
- [P3] https://github.com/stalniy/casl/blob/main/LICENSE

GoRules ZEN Engine
- [Z1] https://github.com/gorules/zen/blob/master/README.md
- [Z2] https://gorules.io/docs/rules-engine/expression-language/
- [Z3] https://github.com/gorules/zen/blob/master/LICENSE
