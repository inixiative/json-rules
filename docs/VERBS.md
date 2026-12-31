# Verbs

Every operation json-rules performs has one verb, one public name per thing it applies to, and
one implementation. `test/verbs.test.ts` enforces it: each internal verb below names the only
modules allowed to implement it, and every exported function must appear in this file.

## Public API

| Verb | Name | What it does |
| --- | --- | --- |
| evaluate | `check` | Evaluate a rule against data. |
| evaluate | `evaluateValue` | Compute a value expression from a row, in memory, with check()'s options: a literal (a `{ value, coerceType }` one read as that kind), a date expression (`{ ahead }`, `{ ago }`, `{ this/last/next }` — its start instant — or `{ start/end }`), a path, a binding — each source optionally shifted by `offset` (a rolling date shift or a number) — an aggregate (`count` / `sum` / `avg` / `min` / `max` / `distinct` / `pick` through its window), the branch an `if` picks, a list (experimental). |
| format | `formatDate` | Format a date (Date, ISO string, naive date string anchored in `timeZone`, or epoch ms) in an IANA time zone with a date-fns format string; defaults to UTC and ISO 8601 (`"yyyy-MM-dd'T'HH:mm:ssXXX"`). |
| categorize | `categorize` | Put a row in a category: the value of the first case whose rule holds (or, with `match: 'all'`, of every one), else the default. |
| compile | `toSql`, `toPrisma` | Compile a rule to a SQL WHERE, or a Prisma query plan; with `{ lens }`, narrowed by it against its base lens. |
| compile | `toLensSelect` | Compile what a lens shows — the relations turned on, and the columns its clamps read — to Prisma `findMany` select args, to-many clamps as relation `where`s, and each `orderBy` the lens gives (the root's beside `select`). |
| compile | `toWhereSql`, `toLensWhereSql` | Compile a condition, or a lens's `where`s where the lens wrote them (`root`, `relations` by path, `mapDefaults` by map and model), to a predicate in the engine's `jsonRules.sql.dialect`: values inline, no correlated `EXISTS`. Equality, membership and existence inside `all` / `any`, and `any` / `all` / `none` / `empty` / `notEmpty` over to-many relations. Every relation follows one rule: absent from `tables` reads the caller's join (`columns`); named in `tables` (`RelationTable = { from, columns }`) compiles to an uncorrelated `<key> IN (SELECT …)` / `IS NOT TRUE` subquery carrying its lens clamps (so hidden hops are allowed when subqueried, and one call can mix joined and subqueried relations); anything else throws. |
| compile | `toSourceQueries` | Compile a lens's sources to option queries (Prisma and SQL). |
| execute | `executePrismaPlan` | Run a Prisma query plan's steps and return its final WHERE. |
| compose | `andWhere`, `orWhere`, `matchAll`, `matchNothing` | AND / OR compiled WHEREs with a consumer's own filters, flattening plain nested groups and folding the boolean constants the way the compiler does — Prisma drops `{ OR: [] }` as an AND arm, so a hand-written `AND: [x, { OR: [] }]` is just `x`, not match-nothing. |
| compose | `andCondition`, `orCondition` | AND / OR conditions, folding `true` / `false` (and plain empty `all` / `any`), flattening plain nested groups of the same kind, and dropping structurally duplicate arms in first-seen order. |
| simplify | `simplifyCondition` | Algebraically simplify a condition for evaluation or compilation (`check`, `toSql`, `toPrisma`): folds constants and `if`/`then`/`else`, flattens and deduplicates groups, absorbs redundant clauses, prunes dead null / negated-date / `exists` checks, merges/intersects same-field `equals` / `in` literals, tightens ordered numeric/Date/`sum`/`avg` intervals, merges plain same-field `arrayOperator` arms, and factors common conjuncts out of `any`. Not for authoring UIs. |
| resolve | `preResolve` | What a rule still asks once part of its row is known: tests that read only what is known become `true` / `false`, known paths and supplied binds become values, and the rest is simplified. |
| classify | `isMatchAll`, `isMatchNothing` | Whether a compiled WHERE is the constant that holds on every row, or on none — the same test `andWhere` / `orWhere` fold by, so a consumer asks the library instead of comparing shapes (a lens source a `false` turned off compiles to match-nothing). |
| classify | `hasNoOperand` | Whether a field or date rule's operand or offset reads nothing (null/undefined on a date rule, an ordered, string, pattern, set, or range operator, or a null offset), so no row matches on any rail. With `isList`, `contains` null reads a null item. |
| classify | `conditionShape` | Which condition node shape a value is (`all`, `any`, `if`, `field`, `date`, `array`, `aggregate`), or null when it is not a plain object or names more than one. |
| validate | `validateRule`, `validateRuleInLens`, `validateNarrowing`, `validateFieldMaps` | Return `{ ok, errors: { path, message, code }[] }`. |
| validate | `validateValue` | A value expression's shape: return `{ ok, errors }` like the rule validators. |
| validate | `validateDateFormat` | Check whether a date-fns format string is accepted by `formatDate`; return `{ ok, errors }`. |
| validate | `validateCategorization` | A categorization's shape: its cases' rules and values, `match`, `default`; `{ ok, errors }`. |
| validate | `assertValidRule`, `assertValidNarrowing`, `assertValidFieldMaps`, `assertValidValue`, `assertValidCategorization` | The throwing form of each rule/schema/value/categorization validator (`formatDate` throws `UsageError` directly on invalid format strings). |
| bind | `bindRule`, `bindLens` | Substitute supplied bindings into a rule, or a lens's narrowing conditions. |
| bind | `listBindings`, `listLensBindings` | The bind names a rule or lens reads, sorted (`{ required }` drops `bindOptional`). |
| list fields | `listFields` | The paths a rule reads from the row it is checked on, sorted: leaf fields and value-side `{ path }`s; a relation node's inner rule is relative to its rows and not listed. |
| narrow | `narrowRule` | Inject a lens's clamps into a rule at their anchors. |
| re-root | `prefixConditionFields` | Move a condition onto a related record (a parent's where read from the child); refuse shapes it cannot move. |
| re-root | `conditionForRootRowsWithRelatedRows` | Build a related-rows join-key condition and re-root it onto the lens root, selecting root rows whose relation path reaches any of the given rows (single/composite FKs, multi-hop to-one and to-many, or a terminal joined bridge); null when no row carries non-null join keys. |
| clamp | `clampLens` | AND clamps into a lens's first narrowing over the base, where they read the whole schema; later layers kept. |
| coerce | `coerceRule` | Stamp each field rule with its field's `coerceType` from the lens. |
| coerce | `coerceValue` | Stamp each `distinct` / `min` / `max` over a DateTime column with `coerceType: 'DateTime'` from the lens, so ISO date strings read as dates. |
| project | `projectLens` | What a lens exposes: by path along the relations turned on (`by: 'path'`), or flattened into a Lens (`by: 'model'`). |
| project | `projectRows` | Rows cut to what a lens shows: hidden columns, relations that are off or omitted, and hidden rows removed. |
| project | `lensVisit` | One visit as `projectLens` (by path) gives it, at a relation path from the anchor, resolved on demand (nothing enumerated); null when a relation on the path isn't shown. |
| re-anchor | `subLens` | Re-anchor a lens at a shown relation path from its current anchor (`{ parent, at }`), keeping the exact same visit exposure, visit-and-below clamps, and model-default tree without widening; returns the same lens on `''`, and null wherever `lensVisit` is null. Narrowings and further `subLens` calls stack below it; ancestor clamps above the new anchor do not run on standalone element rows, so compile, fetch, and source-materialization postures refuse a sub-lens. |
| walk | `walkLensPath` | Resolve a dotted path through a lens, hop by hop; it crosses only relations turned on. |
| walk | `toManyHop` | The first to-many relation among the hops a path crosses before its end; undefined when it reads one row. |
| walk | `mapCondition`, `mapLeafSources` | Rewrite a condition tree across every grammar slot (`all` / `any`, `if` / `then` / `else`, `condition` / `filter`), pre-order (`rewrite`) and post-order (`after`), without mutating the input; rewrite every value-source slot on a field or date leaf (the leaf itself, its `offset`, and rolling date unit amounts). |
| read | `readLensValue` | One value off a row, as a lens shows it: gated path, clamps checked per row, own properties only. |
| walk | `getLensRoot` | The base lens a narrowing chain is rooted at. |
| describe | `describeRule` | A rule's sources, bridge crossings, compile targets and `modelVisits` (`{ mapName, model, path }`) under a lens. |
| describe | `clockUnit` | The finest clock unit (`CLOCK_UNITS`) any relative date in a rule names, at any depth; null when it reads no clock. |
| describe | `inferValueType` | The type a value expression returns (`{ kind, isList, nullable }`), from the lens where it reads a column; throws when it has none. |
| describe | `aggregateResultType` | The type an aggregate produces from items of a given kind (`{ kind, isList, nullable }`), given optional `coerceType` and `take`; null when the mode cannot read those values. |
| describe | `valueClockUnit` | The finest clock unit over every date expression and condition a value expression holds. |
| describe | `describeValue` | A value expression under a lens: its type, the dotted paths and `modelVisits` (`{ mapName, model, path }`) it reads, its clock unit, and every issue (shape, lens gate, type), without throwing. |
| describe | `describeCategorization` | A categorization under a lens, as `describeValue` describes a value: the type `categorize` returns (every case's value and the default unified, a list under `match: 'all'`, nullable with no default), the paths and `modelVisits` it reads, its clock unit, and every issue at the case it is in. |
| describe | `valueExpressionShape` | Which value-expression shape a node is: `literal`, `date`, `source`, `aggregate`, `if`, `list`, or null. |
| describe | `listItems` | A list value's items, bare or `{ list }`. |
| describe | `describeRuleSources` | The literal values a rule names at each source the lens declares. |
| materialize | `materializeSources`, `materializeSourceQuery` | Turn fetched rows into source option sets — sorted by value, or (`materializeSourceQuery` with `order: SourceOptionOrder.query`) in the order the query returned its rows. |
| create | `createLens` | Build a lens from field maps and bridges. |
| store | `storeLens` | A composed lens as the records it's stored in: one per layer, each listing the ids it composes with (the base lens first). |
| compose | `composeLens` | A stored layer and the records it lists, resolved into the composed lens every other function takes. |
| stitch | `stitchFieldMaps` | Join field maps across bridges: a joined bridge on a field of each side, a supplied bridge with none. A supplied bridge whose first endpoint names only its map starts from every model of that map. |
| name | `endpointKey`, `parseEndpointKey` | The `map:Model` name of a bridge endpoint, and the map and model a name holds. |
| name | `relationTargetOf` | The model a relation or bridge entry leads to, in its map or across a bridge; null for a column. |
| classify | `isJoinedBridge` | Whether a bridge joins on a field of each side (`JoinedBridge`), or its far row is supplied on the record (`SuppliedBridge`). |
| index | `indexBridges` | Index raw rows (keyed `<fieldMap>:<Model>`) by each joined bridge endpoint's `on` value, for `recordWithBridgeData`. |
| read | `declaredEnumValues` | An enum field's values: its own, else the map's for its type. |
| embed | `recordWithBridgeData` | A record with its bridges filled: every key it carries naming a model of the set's maps dropped, each bridge's far row put under its endpoint key from the one `data` `indexBridges` takes (joined by `on`, supplied as the one row given), far rows without bridge keys of their own; a caller filling many records passes the dictionary it built once. |
| read | `parseScopeRef`, `readScopeRef`, `pathSegments`, `readOwnPath` | Parse a `$`-prefixed ref; read which scope it names; split a path into the keys `check()` reads; read a path of own properties only, as `check()` reads it. |
| compare | `isEqualValue` | Deep value equality as `check()` compares values, including Prisma `Decimal` (`[object Decimal]`) and `Buffer`/`Uint8Array` byte equality. |
| classify | `isEmptyValue` | Whether a value is empty as the `isEmpty` operator reads it: null, undefined, `''` or `[]`. Text of only spaces, 0 and false are not. |
| order | `orderRecords` | Records sorted by an `OrderBy` as every rail orders a window: own-property paths (or the caller's key reader), NULLs last, stable. |
| classify | `isDateExpr`, `isPeriodExpr`, `isEdgeExpr` | Whether a date value is a relative expression rather than an absolute date, and whether it names a period (`{ this/last/next }`) or an edge of one (`{ start/end }`). |
| classify | `isRelativeUnit`, `isPeriodUnit` | Whether a string is a rolling unit (`days`, `hours`, … — a key of `RELATIVE_UNITS`) or a period unit (`day`, `isoWeek`, … — one of `PERIOD_UNITS`). |
| read | `rollingShift`, `namedPeriod`, `edgePeriod` | A rolling expression's units and direction (`ago` is -1, `ahead` 1; null for any other form); the unit a period expression names; the period an edge expression wraps. |
| build | `rollingExpr` | A rolling expression from units and a direction: -1 is `{ ago }`, 1 `{ ahead }`. |
| classify | `picksOne` | Whether a `pick` window returns one value (`take === 1`) rather than a list. |
| look up | `getOperatorsForKind`, `getArrayOperators`, `getAggregateOperators`, `getValueShape`, `getConditionShapeKeys` | Read the operator and condition-shape catalogs. `getOperatorsForKind(kind, target, { positive })` leaves out the operators `validateRule({ positive })` refuses: under `'strict'` the ones that hold on a missing value, under `'guardedExclusions'` the same less `notEquals` and `notIn`, which it still refuses without an `exists` beside them. |
| look up | `aggregateModesForKind` | The aggregate modes that read values of a kind (`sum` and `avg` read `Json` in memory and SQL, not Prisma); `{ comparable: true }` keeps the ones an aggregate rule compares, `{ compiled: true }` the ones it compiles to SQL and Prisma. |
| look up | `isCompiledAggregateMode` | Whether an aggregate rule in a mode compiles on `toSql` / `toPrisma` (`sum`, `avg`; `pick` is check() only). |

Realm-wide settings are the `jsonRules.*` ones of `engineGlobals`, from `@inixiative/globals`;
`src/engineGlobals.ts` registers and reads them. `Operator`, `DateOperator`,
`ArrayOperator`, `FieldKind`, `RuleTarget`, `ValueShape`, `ConditionShape`, `NUMERIC_KINDS`, `ALL_KINDS`,
`CLOCK_UNITS`, `RELATIVE_UNITS`, `PERIOD_UNITS`, `AGGREGATE_MODES`, `VALUE_AGGREGATE_MODES`, `ORDERED_VALUE_KINDS` and `DISTINCT_VALUE_KINDS` are
the catalog's constants; `SqlDialect` names the inline predicates' dialects and
`SourceOptionOrder` the order a source's options come back in.

Two error classes say whose input is wrong (each sets `name`, so `instanceof` or `error.name`
tells them apart):

- `LensRefusal` — what the lens itself can't do: a clamp a later layer may not read, a clamp or
  source a compile can't hold, a link a source's path can't carry, a rule that reads through a
  clamp it can't carry. It carries a `code`; a fault in the lens itself, `validateNarrowing` reports
  as an issue before anything runs.
- `UsageError` — the caller's input missing or malformed: no `now` for a relative date, an invalid
  `now`, date value, date format or time zone, a bind that was never bound.

A setting json-rules can't use throws a plain Error when it is set (`prismaOptions.anyNull` is taken as
given); a per-call `datasource.provider` throws one when a rule that reads it compiles. Any other
Error is a rule-shape problem the validators report (`validateRule`).

## Internal verbs and their owners

| Verb | Owner | Rule (`test/verbs.test.ts`) |
| --- | --- | --- |
| traverse a condition tree / structural key | `src/traverse.ts` (`visitCondition`, `someCondition`, `mapCondition`, `elementRefs`, `valueRefs`, `canonicalKey`) | No `'all' in` / `.all.map(` descent elsewhere — except the evaluators and compilers, whose descent is their semantics. |
| read a tagged Json column's type | `src/lens/typeJsonRules.ts` | — (convention; not checked) Both compilers, the lens gate and `validateRule` go through it. |
| read a field-map record | `@inixiative/field-map` (`own`, `modelOf`, `fieldOf`) | No `.models[` / `.fields[` / `.maps[` read anywhere in json-rules: own-property only. |
| split a path into its segments | `src/scope.ts` (`pathSegments`; `fieldSegments` refuses a field that names no column) | No `.split('.')` elsewhere. |
| read a path, a row by key; write keys back as one path | `src/scope.ts` (`readOwnPath`, `readPath`; `formatPathSegments` brackets a key where it needs it) | No `get` / `has` / `keyBy` / `groupBy` / `property` from `es-toolkit`, `es-toolkit/compat`, or `lodash-es`: read own properties through `src/scope.ts`. |
| read a binding | `src/valueSource.ts`, `src/bindings.ts` | `Object.hasOwn(bindings` only there. |
| walk a field path | `src/fieldMap/walk.ts` (`walkMaps`, under `walkFieldPath`, `resolvePolicyPath` and `relationHops`) | No hand-split path walked against a map elsewhere. |
| cross a relation under a lens | `src/lens/policy/` (`visitSurface`: each layer over the policy above it. The first narrowing turns relations on, every layer's `omits` hides, a model-default tree enters each model once under each path spelled in `root`; `resolveVisit` adds the clamps, sources and order; read by `resolvePolicyPath`, `hiddenRelationPrefix` and `visitsOnSurface`) | — (convention; not checked) The exposure is computed in one place. The menu, the policy above the first narrowing, shows every relation, so only that narrowing's own `where`, `orderBy` and source `where`s cross one that is off. |
| compare a column with a column on Prisma | `src/toPrisma/columnRef.ts` (`columnCompare`, `{ __field }` resolved by `executePrismaPlan`), `src/columnCompare.ts` (`columnCompareProblem`) | — (convention; not checked) `toPrisma` and `validateRule` judge Prisma support through it. |
| classify a field-map entry | `src/fieldMap/entry.ts` (`isJsonEntry`, `isRelationEntry`, `declaredEnumValues`) | No `kind === 'object' \|\| … 'bridge'` (or its negation) elsewhere. |
| name a bridge endpoint | `src/fieldMap/endpointKey.ts` | `map:Model` built nowhere else. |
| define an operator, kind or unit set | `src/operatorCatalog.ts` | No list of operators (enum or string) elsewhere; the catalog tables read nowhere else. |
| recurse into a child condition | `src/toSql/recurse.ts`, `src/toPrisma/recurse.ts` | One forward declaration per rail. |
| build a Prisma logical constant | `src/toPrisma/logical.ts` | — |
| default the time zone | `src/dateExpr.ts` (`DEFAULT_ZONE`) | `'UTC'` nowhere else. |
| parse a date | `src/date.ts`, `src/dateExpr.ts` | No `Date.parse` / `fromWallUtc` elsewhere. |
| format a date | `src/date.ts` | No `formatDateFns` / `ISO_DATE_FORMAT` elsewhere. |
| shape a rolling expression | `src/dateExpr.ts` (`rollingShift`, `rollingExpr`), `src/types.ts` | No `'ago' in` / `{ ago: … }` elsewhere. |
| re-export a module | — | No `export * from`: every public name is listed. |
| compare two values for equality | `src/equal.ts` (`isEqualValue`) | — (convention) Every deep equality check uses `isEqualValue` so `Decimal` and byte-array values match `check()`. |
| compare (SQL) | `src/toSql/compare.ts` | — |
| offset | `src/offset.ts`, one module per rail | — |
| normalize boolean arms | `src/algebra.ts` (`normalizeBooleanArms`) | Shared by `src/traverse.ts`, `src/simplify/`, `src/toPrisma/logical.ts`, `src/toPrisma/foldRelations/`, and `src/toSql/logical.ts`. |
| prune absent arms in a conjunction | `src/algebra.ts` (`pruneAbsentArms`) | Shared by `src/simplify/presence.ts` and `src/toPrisma/foldRelations/index.ts`. |
| tighten ordered intervals | `src/simplify/intervals.ts` (`simplifyAllIntervals`) | Tightens ordered numeric, Date, and `sum`/`avg` aggregate intervals under `all`. |
| fold Prisma relation filters | `src/toPrisma/foldRelations/` | Post-compile Prisma to-one/to-many and absent-hop folding. |
| prune Prisma plan steps | `src/toPrisma/pruneSteps.ts` (`pruneUnreachableSteps`) | Drops unreachable `groupBy` steps and compacts `{ __step }` refs. |
| scope Prisma groupBy steps | `src/toPrisma/scopeSteps.ts` (`scopeGroupBySteps`) | Pushes sibling parent-key filters into unshared `groupBy` steps to narrow scans by FK. |
| short-circuit forward FK walks | `src/fieldMap/walk.ts` (`forwardFkColumns`, `forwardFkWalk`, `walkFieldUnwrappingForwardFk`, `rewriteForwardFkRule`) | Rewrites `rel.id` / `rel` existence on single-column forward FKs to the owning model's FK column. |
| memoize field-map walks per compile | `src/fieldMap/walk.ts` (`walkFieldCached`), `src/toPrisma/walk.ts`, `src/toSql/walk.ts` | Call-scoped memo over `walkFieldPath`, keeping `walk` out of compiler leaf signatures. |
| emit PostgreSQL rawWhere leaves on Prisma | `src/toPrisma/rawWhere/` (`compile.ts`, `terminal.ts`, `payload.ts`, `capabilities.ts`), `src/toPrisma/execute.ts` (`materializeRawWhere`) | Opt-in via `engineGlobals` `jsonRules.prismaOptions.rawWhere`; delegates single-model leaf gaps to `src/toSql/` as immutable `{ __rawWhere }` sentinels backed by a WeakMap. |

Public names never start with `resolve`: it named five different verbs before 3.0.
