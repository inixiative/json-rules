# @inixiative/json-rules

> One of the [inixiative](https://www.inixiative.com) building blocks. Stop rediscovering what you need to build. See [all the projects](https://github.com/inixiative).

**Serializable JSON rules engine for TypeScript: write one rule AST as plain JSON and run it in memory (`check`), compile it into multi-step Prisma query plans (`toPrisma`), or emit parameterized and inline SQL (`toSql`, `toWhereSql`), with monotonic schema lenses, response trimming, cross-source bridges, and algebraic simplification.**

Every rail agrees on NULL semantics, timezones, and relation traversals, verified across 3,701 tests (including live PostgreSQL (PGlite) and MySQL (`mysql-memory-server`) differential suites). MIT licensed.

[Compare against 7 other rule and query engines](./COMPARISON.md) | [Full technical reference](./docs/REFERENCE.md) | [Lens deep-dive](./docs/LENS.md) | [Verb catalog](./docs/VERBS.md)

## One AST, three execution rails

Most JS rule engines evaluate in memory only, forcing teams to write a second copy of the same logic as SQL or Prisma `where` clauses to query matching rows. `@inixiative/json-rules` runs one serializable `Condition` AST on every rail:

| Rail | Function | Output |
| --- | --- | --- |
| In-memory validation | [`check`](#serializable-condition-ast-and-operators) | `true` on pass, or a custom/generated error string on fail. Also computes row values via [`evaluateValue`](#value-expressions-and-categorization) and tiered outcomes via `categorize`. |
| Prisma query planning | [`toPrisma` + `executePrismaPlan`](#database-compilation-prisma-sql-and-rawwhere) | Multi-step query plan (`groupBy` steps for relation counts and `sum`/`avg` aggregates plus the final `where`), plus opt-in PostgreSQL SQL leaves via `@inixiative/prisma-raw-where`. |
| SQL generation | [`toSql` / `toWhereSql` / `toLensWhereSql`](#database-compilation-prisma-sql-and-rawwhere) | Parameterized PostgreSQL `WHERE` + `LEFT JOIN`s (`toSql`), or inline PostgreSQL/MySQL predicates with caller column maps and uncorrelated `IN (SELECT ...)` subqueries (`toWhereSql`). |

## Install

```bash
bun add @inixiative/json-rules @inixiative/globals
# or
npm install @inixiative/json-rules @inixiative/globals
```

`@inixiative/globals` (`^0.1.0`) is a required peer dependency (holding runtime-wide `jsonRules.*` settings). `@prisma/client` (`>=6.0.0`) and `typescript` (`>=6.0.0`) are optional peer dependencies. `@inixiative/field-map` (`^0.2.0`) installs automatically as a direct dependency.

If you use Prisma, generate your typed `FieldMap` from the generated Prisma client (run after `prisma generate`):

```bash
bunx field-map generate --client src/generated/client --out src/generated/prismaMap.gen.ts
```

## Serializable condition AST and operators

Rules are plain JSON combining logical groups (`all`, `any`, `if`/`then`/`else`), field comparisons (`Operator`), timezone-aware and relative date checks (`DateOperator`), array quantifiers (`ArrayOperator`), and numeric aggregates (`sum`, `avg`, `pick`). Every rule can attach a custom `error` string, `{ bind }` placeholders, or row `{ path }` references (`$.` for current element, `$$.` for enclosing array scopes).

```ts
import {
  ArrayOperator,
  check,
  type Condition,
  DateOperator,
  Operator,
} from '@inixiative/json-rules';

const now = new Date('2026-12-21T00:00:00Z');

const eligibleAccount: Condition = {
  all: [
    {
      any: [
        { field: 'tier', operator: Operator.equals, value: 'enterprise' },
        { field: 'region', operator: Operator.in, value: ['us', 'ca'] },
      ],
      error: 'Account must be enterprise or in North America',
    },
    {
      field: 'orders',
      arrayOperator: ArrayOperator.atLeast,
      count: 2,
      condition: {
        all: [
          { field: 'status', operator: Operator.equals, value: 'completed' },
          { field: 'completedAt', dateOperator: DateOperator.within, value: { ago: { days: 90 } } },
        ],
      },
    },
    {
      field: 'orders',
      aggregate: { mode: 'sum', field: 'total' },
      condition: { field: 'status', operator: Operator.equals, value: 'completed' },
      operator: Operator.greaterThanEquals,
      value: 1000,
    },
  ],
};

const account = {
  id: 'acct_42',
  tier: 'enterprise',
  region: 'us',
  tenantId: 't-1',
  internalNotes: 'vip',
  deletedAt: null,
  orders: [
    { id: 'ord_1', accountId: 'acct_42', status: 'completed', total: 650, completedAt: '2026-11-10T00:00:00Z' },
    { id: 'ord_2', accountId: 'acct_42', status: 'completed', total: 800, completedAt: '2026-12-01T00:00:00Z' },
    { id: 'ord_3', accountId: 'acct_42', status: 'pending', total: 400, completedAt: null },
  ],
};

check(eligibleAccount, account, { now }); // true
check(eligibleAccount, { ...account, tier: 'starter', region: 'eu' }, { now });
// "Account must be enterprise or in North America"
```

- **Explicit clock (`now`):** Relative and calendar date expressions (`{ ago }`, `{ ahead }`, `{ this }`, `{ last }`, `{ next }`, `{ start }`, `{ end }`) never read wall-clock `Date.now()`. Pass `now` once so `check()`, `toPrisma()`, and `toSql()` compare the exact same instant in the resolved `timeZone` (default `'UTC'`). See [docs/TIMEZONE.md](./docs/TIMEZONE.md).
- **NULL-keeping negation parity:** Negated operators (`notEquals`, `notIn`, `notContains`, `notMatches`, `notStartsWith`, `notEndsWith`, `notBetween`, `notWithin`, `notBefore`, `notAfter`, `dayNotIn`) match NULL rows on every rail, matching JavaScript (`null !== 'x'`) rather than SQL three-valued logic dropping NULLs.
- **No `not` wrapper:** Negation lives on operators rather than an arbitrary wrapper node, which keeps positive-rule gating and cross-rail NULL compilation exact.

### Value expressions and categorization

The same grammar computes typed values from a row in memory via `evaluateValue` (`count`, `sum`, `avg`, `min`, `max`, `distinct`, `pick`, `if`/`then`/`else`, paths, and date expressions) and classifies rows into ordered buckets via `categorize`:

```ts
import { categorize, evaluateValue, Operator } from '@inixiative/json-rules';

const completedSpend = evaluateValue(
  {
    field: 'orders',
    aggregate: { mode: 'sum', field: 'total' },
    condition: { field: 'status', operator: Operator.equals, value: 'completed' },
  },
  account,
); // 1450

const accountSegment = categorize(
  {
    cases: [
      { if: { field: 'tier', operator: Operator.equals, value: 'enterprise' }, then: 'priority' },
      { if: { field: 'region', operator: Operator.in, value: ['us', 'ca'] }, then: 'standard' },
    ],
    default: 'starter',
  },
  account,
); // "priority"
```

### Positive-rule validation (`validateRule`)

When rules grant access, scope tokens, or gate workflows over partially hydrated records, negated operators and unguarded null checks fail open on missing columns or unloaded relations. Pass `{ positive: 'strict', rowKey: 'id' }` to `validateRule` to refuse negations, `isEmpty` and `notExists`, `if`/`then`/`else`, array/aggregate rules, unguarded `path`/`bind` matches (which need `exists` on the compared field in an enclosing `all`), and null checks lacking an `exists` proof on that row's key:

```ts
import { Operator, validateRule } from '@inixiative/json-rules';

// Refused: negated operator holds on missing values
validateRule(
  { field: 'tier', operator: Operator.notEquals, value: 'suspended' },
  { positive: 'strict', rowKey: 'id' },
).ok; // false

// Refused: bare null check without proving the row exists (`nullCheckWithoutRowKey`)
validateRule(
  { field: 'deletedAt', operator: Operator.equals, value: null },
  { positive: 'strict', rowKey: 'id' },
).ok; // false

// Accepted: `id exists` beside the null check proves the row is loaded
validateRule(
  {
    all: [
      { field: 'id', operator: Operator.exists },
      { field: 'deletedAt', operator: Operator.equals, value: null },
    ],
  },
  { positive: 'strict', rowKey: 'id' },
).ok; // true

// Accepted under `'guardedExclusions'`: `tier exists` fails first on a missing value
validateRule(
  {
    all: [
      { field: 'tier', operator: Operator.exists },
      { field: 'tier', operator: Operator.notEquals, value: 'suspended' },
    ],
  },
  { positive: 'guardedExclusions', rowKey: 'id' },
).ok; // true
```

## FieldMap-backed narrowing lenses and response trimming

When tenants, delegated tokens, or AI agents author rules over multi-tenant data, schema checks and row filters must be enforced declaratively. A `Lens` pairs your `FieldMap`s with monotonic `LensNarrowing` layers (`{ parent, root, mapDefaults }`, with `relations` nested inside `root` or a model default): each layer can only hide columns, narrow enums, or tighten `where` clamps, never widen what its parent exposed. Relations are off by default until turned on in the first narrowing.

```ts
import {
  createLens,
  type LensFieldMap,
  type LensNarrowing,
  Operator,
  projectRows,
  validateRuleInLens,
} from '@inixiative/json-rules';

const prismaMap: LensFieldMap = {
  models: {
    Account: {
      fields: {
        id: { kind: 'scalar', type: 'String', isRequired: true, isId: true },
        tier: { kind: 'scalar', type: 'String', isRequired: false },
        region: { kind: 'scalar', type: 'String', isRequired: true },
        tenantId: { kind: 'scalar', type: 'String', isRequired: true },
        internalNotes: { kind: 'scalar', type: 'String', isRequired: false },
        deletedAt: { kind: 'scalar', type: 'DateTime', isRequired: false },
        orders: { kind: 'object', type: 'Order', isList: true },
      },
    },
    Order: {
      fields: {
        id: { kind: 'scalar', type: 'String', isRequired: true, isId: true },
        accountId: { kind: 'scalar', type: 'String', isRequired: true },
        status: { kind: 'scalar', type: 'String', isRequired: true },
        total: { kind: 'scalar', type: 'Int', isRequired: true },
        completedAt: { kind: 'scalar', type: 'DateTime', isRequired: false },
        account: {
          kind: 'object',
          type: 'Account',
          fromFields: ['accountId'],
          toFields: ['id'],
        },
      },
    },
  },
};

const baseLens = createLens({ maps: { db: prismaMap }, mapName: 'db', model: 'Account' });

const tenantLens: LensNarrowing = {
  parent: baseLens,
  root: {
    picks: ['id', 'tier', 'region'],
    where: { field: 'tenantId', operator: Operator.equals, value: 't-1' },
    relations: {
      orders: {
        picks: ['id', 'status', 'total', 'completedAt'],
        where: { field: 'status', operator: Operator.equals, value: 'completed' },
      },
    },
  },
};

validateRuleInLens({ field: 'tier', operator: Operator.equals, value: 'enterprise' }, tenantLens).ok; // true
validateRuleInLens({ field: 'internalNotes', operator: Operator.equals, value: 'vip' }, tenantLens);
// { ok: false, errors: [{ path: 'internalNotes', code: 'not_in_lens', message: ... }] }

const otherTenantAccount = { ...account, id: 'acct_99', tenantId: 't-2' };
const visibleRows = projectRows(tenantLens, [account, otherTenantAccount]);
// [
//   {
//     id: 'acct_42', tier: 'enterprise', region: 'us',
//     orders: [
//       { id: 'ord_1', status: 'completed', total: 650, completedAt: '2026-11-10T00:00:00Z' },
//       { id: 'ord_2', status: 'completed', total: 800, completedAt: '2026-12-01T00:00:00Z' },
//     ],
//   },
// ]
```

- **`validateRuleInLens`:** Gates every field path, relation hop, value `path`, offset, `orderBy`, and enum literal before execution or save.
- **`projectRows` and `toLensSelect`:** `toLensSelect(tenantLens)` generates the Prisma `{ select }` (plus `orderBy` when the lens orders root rows) needed to fetch visible columns plus clamp columns; `projectRows(tenantLens, rows)` drops out-of-scope rows (`acct_99`, `ord_3`) and strips hidden columns (`tenantId`, `internalNotes`, `deletedAt`) before sending data to a viewer.
- **Persistence and UI projection:** Persist layered chains with `storeLens` / `composeLens`, inspect single paths with `readLensValue` / `lensVisit`, and project leak-safe schemas to a client editor with `projectLens(tenantLens, { by: 'model' })`. See [docs/LENS.md](./docs/LENS.md).

## Cross-source bridges (`indexBridges`, `recordWithBridgeData`)

Rules often span records stored in separate systems (your Prisma database plus an external CRM, or a record plus the acting caller). Declare joined bridges (matching `on` keys) or supplied bridges (no `on` key, one supplied row per check) via `stitchFieldMaps`, index the foreign rows once with `indexBridges`, and attach them through `recordWithBridgeData`:

```ts
import {
  check,
  indexBridges,
  type LensFieldMap,
  Operator,
  recordWithBridgeData,
  stitchFieldMaps,
} from '@inixiative/json-rules';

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

const stitched = stitchFieldMaps({
  maps: { db: prismaMap, crm: crmMap },
  bridges: [
    {
      endpoints: [
        { fieldMap: 'db', model: 'Account', on: 'id' },
        { fieldMap: 'crm', model: 'Contact', on: 'accountId' },
      ],
      cardinality: 'oneToOne',
    },
  ],
});

const bridgeData = {
  'crm:Contact': [{ id: 'c_9', accountId: 'acct_42', industry: 'fintech' }],
};
const dictionary = indexBridges(stitched, bridgeData);

// Drops caller-supplied keys naming a model of stitched.maps (db:*, crm:*), then embeds the verified bridge rows
const enriched = recordWithBridgeData(stitched, 'db:Account', account, bridgeData, dictionary);

check(
  { field: 'crm:Contact.industry', operator: Operator.equals, value: 'fintech' },
  enriched,
); // true
```

`recordWithBridgeData` drops every key on the input record (and its related rows) that names a model in `stitched.maps` before embedding joined or supplied bridge rows, so an untrusted payload cannot spoof bridged data such as a forged `crm:Contact` row (a key like `actor:User` is dropped only once an `actor` map is stitched in).

## Database compilation: Prisma, SQL, and `rawWhere`

### Prisma query plans (`toPrisma` + `executePrismaPlan`)

Passing `{ lens: tenantLens }` to `toPrisma` gates the rule through `validateRuleInLens`, injects every lens `where` clamp at its anchor, optimizes forward foreign keys and relation filters, and emits a multi-step plan whenever count-based (`atLeast`, `atMost`, `exactly`) or aggregate (`sum`, `avg`) relation rules need `groupBy` steps:

```ts
import { executePrismaPlan, toPrisma } from '@inixiative/json-rules';

const plan = toPrisma(eligibleAccount, { lens: tenantLens, now });
// 3 steps: two `groupBy` steps on `Order` (`_count >= 2` and `_sum >= 1000`),
// then the final `where` combining `tenantId = 't-1'`, tier/region OR, and `id IN { __step: 0 | 1 }`.

// Resolve `groupBy` waves concurrently against your PrismaClient (`prisma`):
const where = await executePrismaPlan(plan, prisma);
const matchingAccounts = await prisma.account.findMany({ where });
```

### Parameterized SQL (`toSql`) and inline predicates (`toWhereSql`)

Use `toSql` for parameterized PostgreSQL `WHERE` clauses and `LEFT JOIN`s, or `toWhereSql` (and `toLensWhereSql`, which writes a lens's `where` clamps as one predicate per path and model default; see [docs/REFERENCE.md](./docs/REFERENCE.md#tolenswheresql-a-lenss-row-filters)) for inline PostgreSQL or MySQL predicates when your caller owns column aliases and joins:

```ts
import { engineGlobals } from '@inixiative/globals';
import { ArrayOperator, Operator, SqlDialect, toSql, toWhereSql } from '@inixiative/json-rules';

const pg = toSql(
  { field: 'tier', operator: Operator.notEquals, value: 'starter' },
  { map: prismaMap, model: 'Account' },
);
// { sql: '("t0"."tier" <> $1 OR "t0"."tier" IS NULL)', params: ['starter'], joins: [] }

const inlineSql = engineGlobals.with({ 'jsonRules.sql.dialect': SqlDialect.mysql }, () =>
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
      map: prismaMap,
      model: 'Account',
    },
  ),
);
// "a.id IN (SELECT o.account_id FROM orders AS o WHERE o.status = 'completed')"
```

### Bridging Prisma grammar gaps with `@inixiative/prisma-raw-where`

Prisma's generated `where` API cannot express regex (`Operator.matches`), weekday checks (`DateOperator.dayIn`), row-level offsets, or cross-type column comparisons. On PostgreSQL, opt in by registering the runtime exported by [`@inixiative/prisma-raw-where`](https://github.com/inixiative/prisma-raw-where):

```ts
import { engineGlobals } from '@inixiative/globals';
import { Operator, toPrisma } from '@inixiative/json-rules';
// On your server, pass the runtime from `@inixiative/prisma-raw-where` (`{ rawWhere, self, isRawWhereClient }`).
// Passing `true` enables pure-JSON compilation and validation in tests or browsers without executing.

const regexPlan = engineGlobals.with({ 'jsonRules.prismaOptions.rawWhere': true }, () =>
  toPrisma(
    { field: 'tier', operator: Operator.matches, value: '^(enterprise|growth)$' },
    { map: prismaMap, model: 'Account' },
  ),
);
// Compiles the regex leaf with the same SQL builder `toSql` uses, as a provenance-checked `{ __rawWhere }` sentinel.
// `executePrismaPlan` verifies the client with `isRawWhereClient(client, 'postgres')` and rejects cloned/forged plans.
```

## Algebraic condition simplification (`simplifyCondition`)

Generated, lens-narrowed, or permission-reflected rules frequently accumulate overlapping bounds, duplicate clauses, and constant branches. `simplifyCondition` reduces a `Condition` tree without mutating the input so `check`, `toPrisma`, and `toSql` do less work:

```ts
import { ArrayOperator, type Condition, Operator, simplifyCondition } from '@inixiative/json-rules';

const rawRule: Condition = {
  all: [
    true,
    { field: 'region', operator: Operator.in, value: ['us', 'ca', 'eu'] },
    { field: 'region', operator: Operator.equals, value: 'us' },
    { field: 'orders', arrayOperator: ArrayOperator.any, condition: { field: 'total', operator: Operator.greaterThanEquals, value: 100 } },
    {
      any: [
        { all: [{ field: 'tier', operator: Operator.equals, value: 'enterprise' }, { field: 'region', operator: Operator.equals, value: 'us' }] },
        { all: [{ field: 'tier', operator: Operator.equals, value: 'enterprise' }, { field: 'region', operator: Operator.equals, value: 'ca' }] },
      ],
    },
  ],
};

const simplified = simplifyCondition(rawRule);
// {
//   all: [
//     { field: 'region', operator: 'equals', value: 'us' },
//     { field: 'orders', arrayOperator: 'any', condition: { field: 'total', operator: 'greaterThanEquals', value: 100 } },
//     { field: 'tier', operator: 'equals', value: 'enterprise' },
//   ],
// }
```

Use `andCondition` / `orCondition` to compose `Condition` arrays with constant folding and deduplication, and `andWhere` / `orWhere` (with `matchAll`, `matchNothing`, `isMatchAll`, `isMatchNothing`) to compose compiled Prisma `where` clauses safely without Prisma dropping `{ OR: [] }` inside `AND`.

## How it composes

`@inixiative/json-rules` sits at the base of a composable TypeScript stack where every layer shares the same `Condition` AST and `FieldMap` metadata:

- [`@inixiative/field-map`](https://github.com/inixiative/field-map) generates `FieldMap` metadata from Prisma or JSON Schema, feeding `@inixiative/json-rules` lenses, validators, and compilers.
- [`@inixiative/prisma-raw-where`](https://github.com/inixiative/prisma-raw-where) provides the `RawWhereRuntime` that lets `toPrisma` + `executePrismaPlan` run regex, `dayIn`, and row-offset leaves on PostgreSQL.
- [`@inixiative/permissions`](https://github.com/inixiative/permissions) builds RBAC, ReBAC, ABAC, and RuBAC authorization plus bidirectional query reflection directly on `Condition`, `validateRule({ positive: 'guardedExclusions' })`, and `recordWithBridgeData`.
- [`@inixiative/rules-builder`](https://github.com/inixiative/rules-builder) reads `getOperatorsForKind`, `lensVisit`, and `projectLens` to render visual rule editors that offer only what the engine accepts.
- [`@inixiative/signet`](https://github.com/inixiative/signet) embeds `Lens` narrowings and positive `Condition` grants into scoped tokens and integration contracts.
- [`@inixiative/globals`](https://github.com/inixiative/globals) holds runtime-wide `jsonRules.*` settings (`string.caseInsensitive`, `string.fuzzy`, `prismaOptions.*`, `sql.dialect`, `clock.finestUnit`).

## Footprint and verification

**Footprint (`v4.14.0`, 2026-12-21):** 23,198 lines (902 KB) of production TypeScript across 157 files (`index.ts` and `src/`); 50,089 lines (1.7 MB) across 216 test files executing 3,701 tests (10,399 assertions), including live PostgreSQL (PGlite) and MySQL (`mysql-memory-server`) differential suites that verify `check()`, `toSql()`, `toWhereSql()`, and `toPrisma()` return identical rows; 2.6 MB total tracked source on GitHub.

## Documentation

- [How it compares (`COMPARISON.md`)](./COMPARISON.md): sourced feature comparison across 7 other JS/TS rule and query engines, live repo sizes, and scope boundaries.
- [Technical reference (`docs/REFERENCE.md`)](./docs/REFERENCE.md): complete specification covering every operator, value expression, categorization, date expression, windowing rule, NULL matrix, Prisma/SQL limit, lens utility, bridge helper, and all 276 exports.
- [Lens deep-dive (`docs/LENS.md`)](./docs/LENS.md): anchor layers, monotonic composition, `all` filter-first semantics, per-model enum narrowing, option sources, and worked examples.
- [Verb catalog (`docs/VERBS.md`)](./docs/VERBS.md): one verb per public operation and internal invariant, enforced by `test/verbs.test.ts`.
- [Timezone policy (`docs/TIMEZONE.md`)](./docs/TIMEZONE.md): deterministic UTC/IANA anchoring rules across all rails.
- [Changelog (`CHANGELOG.md`)](./CHANGELOG.md): release history through `4.14.0`.
- [Runnable examples](./examples/): [`basic-validation.ts`](./examples/basic-validation.ts), [`array-operations.ts`](./examples/array-operations.ts), [`aggregate-rules.ts`](./examples/aggregate-rules.ts), [`date-operations.ts`](./examples/date-operations.ts), [`timezone-handling.ts`](./examples/timezone-handling.ts), and [`advanced-features.ts`](./examples/advanced-features.ts).

## Contributing

Contributions are welcome. Read the [contributing guide](https://github.com/inixiative/.github/blob/main/CONTRIBUTING.md) before you open a pull request. Aron Greenspan and the inixiative project own inixiative. You keep ownership of what you contribute and give them full rights to use it under the contributor agreement.

## License

MIT
