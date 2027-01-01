## 4.21.0 — a bridge joins on a dot path, or on a list of keys

- **The second endpoint of a `oneToMany` bridge may hold a list of keys** (`on: 'tagIds'`), in a list column or a Json one tagged `@jsonArray`. Its row joins the row of each key once, and rules read them as a list with an `arrayOperator`. Before, such a bridge was stitched as to-one, and `recordWithBridgeData` looked the whole list up as one key and found nothing. A list on any other endpoint now throws when the bridge is stitched.
- **`on` is a dot path, as a rule's `field` is**: through to-one relations (`on: 'address.countryId'`) and into a Json column (`on: 'meta.countryId'`). Before, it had to be a column of the endpoint's own model. A column with a dot in its name is now quoted there, as in a rule: `on: '["plan.id"]'`.
- `conditionForRootRowsWithRelatedRows`, `modelVisits` and source queries read both. `modelVisits` also lists the models that a join column is below, as a change there joins another row.
- An `on` that names a relation now throws when the bridge is stitched. It never joined anything.
- **`validateRuleInLens` now refuses a malformed rule**, with the issue `validateRule` gives: `atLeast` without a `condition`, an unknown operator, no value, a pattern that doesn't parse, `if` without `then`, an `error` that isn't text. It only checked what the rule reads, so such a rule could be saved and then threw in `check()` and the compilers. `describeRule` and `describeCategorization` report them too. What the lens refuses is reported first, as before. A key that nothing reads is still let be, such as an editor's own, or a `count` left on `any`: `validateRule` refuses it. It also refuses a `sum` or `avg` over related rows that names no `aggregate.field`, and a rule with no `field` is refused instead of throwing a `TypeError`.

## 4.20.0 — `equals` at a Json path uses an index on the column

- **A GIN index on a Json column now serves `equals` at a dot path into it**, such as `meta.zone.name`, on Postgres. `toSql` adds `"meta" @> '{"zone":{"name":…}}'` beside the comparison, which it keeps, so the rows are the same and an index on the path alone still works. On 60,000 rows a selective search went from 14 ms to 0.5 ms.
- **`toPrisma` does the same in `rawWhere` mode**, as Prisma has no filter for `@>`. Such a rule is then a raw leaf, which only runs in the process that compiled it. Without `rawWhere` nothing changes.
- Other operators, a position in a list (`meta.days[0]`) and case-insensitive text compile as before.

## 4.19.1 — `isEmptyValue` is exported

- **`isEmptyValue(value)`** says whether a value is empty as the `isEmpty` operator reads it: null, undefined, `''` or `[]`. It is the check `check()` already runs, now public, so a consumer that asks the same of a value outside a rule gives the same answer.

## 4.19.0 — `preResolve`: a rule with part of its row known

- **New public API: `preResolve(rule, known, checkOptions?)`** answers every test that reads only what `known` holds, writes known paths and supplied binds into the tests that are left, and simplifies the result. A path `known` has no value for is not known yet; `null` says it is known to be empty. The result holds on the rest of the row exactly when the rule holds on the whole of it, so a server can work out what depends on who is acting and send the rest without them. See `docs/REFERENCE.md`.

## 4.18.2 — a lens with no bridges holds the maps it was given

- **`createLens` and `stitchFieldMaps` no longer copy the field maps when there are no bridges.** The copy exists so bridge fields can be added without touching the caller's maps, and with no bridges there is nothing to add. An app that builds one lens per model copied its whole schema for each. On a map of 170 models with 25 fields each, a lens goes from 0.78 ms to 0.005 ms, and every lens shares one map in memory. Such a lens now holds the caller's own `maps`, so a change made to a map afterwards shows in the lens. With bridges the maps are still copied, then stitched.

## 4.18.1 — `andCondition` and `orCondition` refuse an absent condition

- **`andCondition` and `orCondition` throw a `UsageError` on null or undefined.** The types already forbade both, but a cast or untyped data got them through: `andCondition([a, undefined])` built a condition that only threw once `check()` or a compiler ran it, and `andCondition([undefined])` returned `undefined`. They are not dropped, because what an absent condition means is the caller's to say. A missing guard dropped from an AND widens access, and in an OR absent can mean "always" or "no grant". Write `condition ?? true`, or `?? false`.

## 4.18.0 — `subLens(lens, path)` with narrowing support

- **New public API: `subLens(lens, path)`** re-anchors a lens at a shown relation path from its current anchor, returning a serializable layer `{ parent, at }` (identity on `''`, `null` wherever `lensVisit` returns `null`). Because it stays in the original policy stack rather than re-rooting a fresh base lens, model-default trees, omits, clamps, and `strictSources` dotted-label restrictions carry through without widening.
- **Narrowings and deeper `subLens` calls stack below a sub-lens:** layers below author their `root` relative to the sub-lens anchor, validate through `validateNarrowing`, round-trip through `storeLens` / `composeLens`, bind through `bindLens` / `listLensBindings`, and run through `validateRuleInLens`, `coerceRule`, `narrowRule`, `describeRule`, `describeRuleSources`, `lensVisit`, `projectLens`, `walkLensPath` (with anchor-relative `relPath`), `readLensValue`, and value expressions.
- **Parent-fetched `sourceValues` attach cleanly on sub-lens projections** (`lensVisit` and `projectLens` look up options by the base lens's absolute visit path emitted by `toSourceQueries` / `materializeSources`, avoiding self-relation path collisions).
- **Standalone element-row contract:** ancestor clamps above the new anchor do not run on standalone element rows (`narrowRule` / `readLensValue` assume elements already admitted through the parent lens). Compile, fetch, source-materialization, and `clampLens` postures (`toPrisma`, `toSql`, `toLensSelect`, `projectRows`, `toSourceQueries`, `toLensWhereSql`, `materializeSources`, `materializeSourceQuery`, `conditionForRootRowsWithRelatedRows`, `clampLens`) refuse a sub-lens with `LensRefusal` (`unsupported_sub_lens`).

## 4.17.0 — labelled sources move as a pair, and strict mode blocks rules on source labels

A labelled source pairs a key column (`id`) with its display label (`name`): people pick by name and rules store the key.

- **Labelled sources show both halves or neither (`invalid_source`).** `validateNarrowing` refuses a layer that declares a labelled source (directly, via `mapDefaults`, or by pointing at `mapDefaults` for the first time) while showing only one of the key and its label. Declared `groupBy` axes on a shown sourced column must also be shown; the own-layer hiding exemption is removed. Unlabelled sources (`sources: { id: true }`) still need only their own column.
- **Rules cannot compare a source's label under strict mode (`source_label_not_comparable`).** `validateRuleInLens`, `describeRule`, and the `{ lens }` compilers refuse rules that compare a source's label column — on either side (LHS, RHS `path` / `offset` / magnitude refs, aggregate comparisons, scalar-list array rules, and dotted labels). Presence tests (`exists`, `notExists`, `isEmpty`, `notEmpty`, literal `null`), lens and source `where` clamps, window `orderBy`, and value reads (`describeValue` path reads and non-comparison aggregates) stay allowed. Monotonic across layers: hiding the key, shutting the source, or relabelling it never reopens an earlier label.
- **New `engineGlobals` setting: `jsonRules.lens.strictSources` (default `true`).** Relax inside `engineGlobals.with({ 'jsonRules.lens.strictSources': false }, fn)` for ephemeral one-off filters that are never saved.
- **A later layer that hides the label shuts the source.** It offers nothing, where it offered each value with no label. The field stays readable, and `describeRuleSources` still reports what a rule names there. Hiding a `groupBy` axis drops the grouping alone; hiding the key drops the source and leaves the label readable.
- **Options fetched under a wider lens no longer bring back what a later layer hides.** Handed to `projectLens` as `sourceValues`, they reopened a source shut with `false`, and returned hidden labels and groups. `SourceValues` now carries the `label` and `groupBy` its options were fetched with. A later `where` still isn't applied to them.
- **`projectLens(…, { by: 'model' })` takes from each path only what that path offers, and all of it.** It took options from any `path` given, one the lens doesn't have included. An enum value one path hides came back through another, or was lost where the path that hides it came first. Given one path and field twice, it takes the last, as the form by path does.

## 4.16.5 — a lens refuses a blank field name

- **`validateRuleInLens` refuses a rule whose `field` is blank** (`not_in_lens`), as it refuses any other name the lens doesn't show. So does the column an aggregate reads, and one an `orderBy` sorts by. It skipped all three, so `{ field: '', operator: 'equals', value: '' }`, which an editor writes for a row nobody finished, was valid, and `toPrisma` compiled it to a filter on a column named `""`. Below a Json column any key is allowed, a blank one too, as before.

## 4.16.4 — toManyHop is exported

- **`toManyHop(hops)`** gives the first to-many relation among the hops a path crosses. It is the check every rail already refuses a plain path by, now public, so a consumer that lists the paths a query may order by or search asks the library instead of walking the field map itself: `toManyHop(walkLensPath(lens, path).hops.slice(0, -1))`.

## 4.16.3 — an aggregate over a relation is refused for `toSql`

- **`validateRule` with `target: 'toSql'` refuses a `sum` or an `avg` over a relation** (`unsupported_sql_aggregate_field`), with the message `toSql` throws. It called the rule valid, and `toSql` then threw. `describeRule` no longer lists `toSql` in `supportedTargets` for such a rule. An aggregate over a list column or a Json array is valid for `toSql` as before, and so is one over a relation for `check()` and `toPrisma`.
- **Inside an `if` that touches a bridge it is refused too,** as an array rule over a relation already was, though `toSql` compiles that whole `if` to `TRUE`.

## 4.16.2 — a condition on a list's items

- **`$` names the item itself in an array rule's `condition`,** for a list of plain values: `{ field: 'ratings', arrayOperator: 'any', condition: { field: '$', operator: 'greaterThan', value: 5 } }`. It takes every field operator, on a list column (`Int[]`) or a Json array, tagged or not, and every date operator: on a `DateTime[]` or `String[]` column everywhere, in a Json array in `check()` alone.
- **`toSql` compiles `all`, `any`, `none`, `atLeast`, `atMost` and `exactly` over a list's items,** as `EXISTS` or a count over the unnested list. It threw on all six. Over a relation it still throws.
- **`toPrisma` compiles the same six over a list's items in `rawWhere` mode.** Without it they still throw: Prisma has no filter for them.
- **`getArrayOperators('toSql')` lists those six.** `validateRule` says where one doesn't compile.
- **`check()` runs a constant `condition` on a list of plain values:** `atLeast 2` with `condition: true` counts them. It refused, so a rule could pass before `simplifyCondition` and fail after. A condition that names a field of a plain value is still refused.
- **An aggregate over a single value is refused** by `toSql` and `validateRule`. It compiled, and Postgres failed on it.
- **A lens refuses a field named inside a list column's condition.** It read the name as the parent row's.
- **A field literally named `$` is written `["$"]`.** The bare name is the item: `parseScopeRef('$')` gives `{ depth: 1, path: '' }`, where it gave `null`.

## 4.16.1 — a misspelled lens is refused

A lens with a typo in it used to pass, or run, and hide nothing.

- **`validateNarrowing` reports a key nothing reads as `unknown_key`:** on a layer, a map's defaults, an enum's narrowing, a node and a source. `root: { omit: ['password'] }` was valid and hid nothing. A key set to `undefined` counts as absent.
- **`validateNarrowing` refuses `enumPicks` and `enumOmits` on an enum whose values the map doesn't list** (`not_in_lens`), as it does for `mapDefaults.<map>.enums`. They hid no value. A projected lens lists them in its `options`.
- **A first layer's `where` that reads a path the maps don't have throws a `LensRefusal`** wherever the lens is read, as a later layer's does: a misspelled column, or one read straight through a to-many relation (`posts.title`). `nope notEquals 1` returned every row. `validateNarrowing` already reported each of these.
- **An amount or offset read from a column of the wrong kind is `operator_kind_mismatch`,** where it was `not_in_lens`: `days` read from a `Float`.

Still allowed: a first layer's `where` on a column it hides, on any key inside a Json column, and across any relation.

**Before upgrading,** check stored lenses for stray keys: `composeLens` refuses such a layer. A first layer's `where` on `name.length`, `tags[0]` or `posts.length` worked in `projectRows` if the lens was never validated, and now throws.

## 4.16.0 — a Json column whose type is known

- **`contains` on a Json column tagged `/// @jsonArray(type: String)` looks for the list item alone.** Without the tag it looks for text and for an item at once, which an index on the list can't answer. `@inixiative/field-map` reads the tag.
- **`/// @json(typeBy: key)` and `/// @jsonArray(typeBy: key)` cover a column whose type differs by row.** The map's new `jsonTypes` says what each key holds: `{ Setting: { value: { topics: 'String[]', seats: 'Int' } } }`, or the items' type on a `@jsonArray`. A rule beside `key equals 'topics'` in the same `all` is read as that type. With no such `equals`, or a key with no type listed, a `@json` column is searched as before.
- **What the type has no use for is refused:** `startsWith` on a list, a number looked for in a list of text, one item compared with the whole list.
- **Prisma can negate `contains` on a known list, and a range or an order on a known value** (`notContains`, `notBetween`, not greater than). Any other negation on a Json column still throws.
- **A comparison of dates in a tagged Json column throws in `toPrisma` and `toSql`.** JSON keeps a date as text. `check()` compares it.
- **`contains: null` finds a null item in a list,** written or from a `bind`. An optional `bind` nobody supplied is still no value. `check()` finds one in any list; it found nothing before. `toPrisma` and `toSql` look for one where the type has a `?`: `@jsonArray(type: Boolean?)`, or `'Boolean?[]'` for a key. On any other list or Json column they throw, where they matched no row before. Needs `@inixiative/field-map` 0.4.1.
- **A `coerceType` that contradicts what a tagged column holds compiles nowhere,** as on any other column. `check()` runs it.
- **A search for a number in a Json column names the type,** so Postgres can use an index over the numbers alone. `toSql` writes `jsonb_typeof(value) = 'number'` on every Json column, and `toPrisma` on PostgreSQL and CockroachDB sends `equals 7` on one whose type is known as `gte: 7, lte: 7`, to which Prisma adds the same.
- **With a map, `validateRule` takes a number or a boolean for `contains` on a Json column or a list that holds them** (`Int[]`). It asked for text.

## 4.15.8 — `validateNarrowing` judges a layer by what its parent shows

- **`validateNarrowing` refuses a layer that names a field or an enum value a model default's relation object hides.** It passed, and did nothing. The same goes for a model default's `groupBy` that regroups the options a path above had grouped.
- **It accepts a layer that restates the axes in force,** which it held to a default those axes had replaced, and a `groupBy` on a model that none of the parent's paths show.
- **A refused layer lists more issues at once.** A refused `where` or `orderBy` hides fewer of the layer's other problems.
- **A relation turned on to a model the map lacks** is `not_in_lens` at `…relations`, in a later layer too, where it was `not_visible`. The messages for an enum value and for an `orderBy` on a to-one relation are reworded.
- **`toPrisma` compiles an average over a required column** with `exists`, `notExists`, `equals` or `notEquals` null, and a negated operator with nothing to compare with. Prisma refused the query: ``Argument `not` must not be null``.
- **`toPrisma` refuses an aggregate over a column that is a list** (`scores Int[]`), and so does `validateRule` for that target. A `sum` compiled to a match on every row for `exists`; an average failed in Prisma.
- `src/lens/narrowing.ts` is now the folder `src/lens/narrowing/`, one file per job. No API change.

## 4.15.7 — a bracketed path reads the same key on every rail

- **`toSql` reads a Json key with a dot in its name.** `settings["billing.closed"]` was read as `settings.billing.closed`: a wrong answer with no error. A lens clamp on such a key let the rows it hides through, because a negated clamp keeps a row whose key is missing.
- **`toSql` reads an element of a Json array.** `meta.list[0]` and `meta.list.0` read nothing in SQL, so `equals` matched no row, and a negated rule or clamp matched every row. A key that is a number compiles to `"meta"->'list'#>>'{0}'`, in an object too (`meta.2024`), so an expression index on the old form needs the new one; every other Json path compiles as before.
- **The SQL that `toPrisma` writes for `rawWhere` reads both the same way.** It had the first bug and the second.
- **`toPrisma` takes a name in brackets,** in a rule's `field`, its `path` and a relation's `aggregate.field`. `["name"]` was sent to Prisma as a field spelled with the brackets, and the query failed. `org["code"]` with `exists`, on a required column behind an optional relation, matched every row.
- **A column with a dot in its name is one name in `toSql` and `toPrisma`,** and so is a relation in `toPrisma`. They were split at the dot and the query failed.
- **`aggregate.field` in brackets, `["amount"]`, adds up `amount` in SQL.** It added nothing and gave 0. In `toPrisma` an unbracketed `line.total` no longer reads a column named `line.total`: `check()` reads `line`, then `total`.
- **A quoted key may hold a line break.** `meta["a\nb"]`, with a real line break, read as the key with its quotes on.
- **A field of dots and brackets alone is refused by both compilers:** `Field '.' names no column`. The query failed before.

## 4.15.6 — lens fixes: names with a dot, and bridges

- **A lens narrows a relation or bridge with a dot in its name** (`crm:Event.payload`). The `where`, `picks` and `omits` written under it were dropped, and `validateNarrowing` accepted the lens, so its reader saw every row and column there. `fieldMapFromJsonSchema` names nested objects this way, so a bridge to one is named so.
- **A clamp on a bracketed Json key, `settings["billing.closed"]`, is fetched.** `toLensSelect` left its column out, so `projectRows` checked the clamp on a row without it and could keep a row the clamp hides.
- **Two relation paths that print alike keep their own clamps.** `crm:Event` then `payload`, and `crm:Event.payload`, shared one key, so one visit's `where`, sources and SQL predicate replaced the other's. **For callers:** a relation with a dot in its name is now in brackets in a projection, source or model-visit `path` (`Org.["crm:Event.payload"]`) and in the `columns`, `tables` and `relations` keys of `toWhereSql` and `toLensWhereSql` (`["crm:Event.payload"].kind`). In those keys a name bracketed without need is plain (a `where` on `org["name"]` reads `columns['org.name']`), and a bracketed one takes double quotes. Every other path is spelled as before.
- **`toLensWhereSql` keeps a parent's clamp on a to-one relation with a dot in its name.** A later layer's `where` read the related row without it, and one that crossed a relation the lens hides was compiled instead of refused.
- **`conditionForRootRowsWithRelatedRows` reads a relation or key with a dot in its name.** It refused a path through such a relation, and its condition on such a key matched no row.
- **`materializeSources` offers a relation or column with a dot in its name.** It returned no options.
- **A label written in brackets, `org["name"]`, reads as `org.name` does.** Validation refused it, and a lens run without validating read the related row without its clamps.
- **`describeRule` sees a path that crosses a bridge and comes back** (`crm:Account.app:User.name`). It reported no bridge, one source, and `toPrisma` and `toSql` as targets.
- **An axis with a bracketed relation, `org["nope"].name`, is checked.** It passed validation and then selected a relation that isn't there. One that is there, `org["name"]`, is accepted.
- **`readLensValue` reads a bracketed Json key.** `meta["a.b"]` returned the value at `meta.a.b`.
- **A lens anchored at a model with a dot in its name offers its sources.** Every one was refused.
- **`toLensWhereSql` reports each clamp where it was written** when one narrowing object is used as a relation of one model default and as another model's default. It reported both under the model.
- **A BigInt in a model default's `where` no longer throws.**
- **`toSql` and `toPrisma` no longer loop forever on a foreign key named as the path it stands for** (`plan.id`, the key of `plan`). They still write such a column as a Json path, so the query fails.
- **`validateNarrowing` accepts a later default on a model whose parent default reads a relation only a path turns on.** The parent validated and ran, and the layer over it was refused, though it ran too.
- **A path source that offers its model's own (`from: 'mapDefaults'`) is refused where no layer declares that one,** also when the lens's model has a relation named `__offpath__`.
- **A null in a stored layer where an enum's narrowing, or its list of omitted values, belongs** narrows nothing when the lens runs. It threw a TypeError.
- **A refused layer can list more issues at once.** In a later layer, a malformed source in a model default hid what was wrong with that default's `where` and its other sources.
- `src/lens/policy.ts` is now the folder `src/lens/policy/`, one file per job. No API change.

## 4.15.5 — es-toolkit replaces lodash-es

- **`isEqualValue(a, b)` is exported:** the equality `check()` uses, so `@inixiative/permissions` and `@inixiative/transitions` can compare values the same way. It compares Prisma `Decimal`s with their own `equals`, and a `Buffer` with a `Uint8Array` by their bytes.
- `es-toolkit` is bundled where `lodash-es` was. No rule matches or validates differently.

## 4.15.4 — a guarded exclusion keeps its `coerceType`

- **`positive: 'guardedExclusions'` accepts `coerceType` on the exclusion and on its `exists`.** `coerceRule` stamps it on every field rule it can, so a rule an editor saved was refused although the same rule without the stamp passed. A missing, undefined or null value still fails the `exists`, whatever the stamp.
- **A caller that reads the excluded values itself must read a stamped exclusion too.**

## 4.15.3 — malformed rules are reported, not thrown on

- **`validateRule` no longer throws on two kinds of malformed rule when it is given a map and model:** a field or date rule with a `path` and no string `field` (toPrisma and toSql), and an `orderBy` entry that is not an object, with `take: 1` (toPrisma). Each reports its issue.
- **A date `between` or `notBetween` on one expression, such as `{ this: 'week' }`, reports `invalid_date_range`.** It passed validation, and then `check()` threw on any row with a date and both compilers threw always. `within` and `notWithin` take one expression; a `between` takes two ends.
- **A rule whose `error` is not a string reports `invalid_error`.** `check()` returns `error` where a rule fails, so `error: true` made it hold on every row, and validation accepted it, under `positive` too.
- **`positive` checks a field with an empty name** compared with another read. It was skipped, so `{ field: '', operator: 'equals', path: 'nope' }` was accepted and held on every row.
- **A `notPositive` issue is at the rule that can hold on a missing value** (`$.all[1]`), as the other `positive` issues are. It was always at `$`, so an editor could not mark the rule. A rule refused for that reports nothing else about `positive`, and an `if` is reported once, not again for what is inside it.
- `src/validate.ts` is now the folder `src/validation/`, one file per part of a rule. No API change.

## 4.15.2 — `positive` is `'strict'` or `'guardedExclusions'`

- **`validateRule(rule, { positive: 'guardedExclusions' })` accepts a literal `notEquals` or `notIn` with a plain `exists` on the same field beside it in the rule's outer `all`.** The `exists` fails on a missing, undefined or null value, so the rule still can't hold on one. The field is a column of the row itself, and the values are strings, booleans or finite numbers. Every other negation stays refused.
- **`positive: true` is now `positive: 'strict'`,** the same check under a name; callers rename it. Leave the option out, or pass `false`, for no check.
- `getOperatorsForKind` takes the same values. Under `'guardedExclusions'` it also offers `notEquals` and `notIn`.
- `'guardedExclusions'` is the rule `@inixiative/permissions` 1.5.0 applied to permission rules and entitlements, moved here so other packages can use the same check.

## 4.15.1 — package upgrades

No API changes. `re2js` moves to ^2.11.0.

## 4.15.0 — unknown rule keys are refused (breaking)

- **`validateRule` reports a key the grammar does not name as `unknown_key`**, always, as `validateValue` and `validateCategorization` already did. It covers every rule node and the objects inside one: `aggregate`, `orderBy` entries, `offset`, `fuzzy` and relative-date amounts. A misspelled option used to pass and be ignored. A key set to `undefined` counts as absent, there too.
- **`validateNarrowing` reports one in any `where`.** `composeLens` throws on it.
- **Before upgrading, check stored rules.** `check()`, `toPrisma()` and `toSql()` do not validate a rule passed to them, so they run it as before. Anything that validates a stored rule again now refuses it, `composeLens` refuses a stored lens holding one, and `toLensSelect` throws on one in the `where` of a to-many relation or a source. An editor that keeps its own keys on a rule strips them before validating.
- **An `offset` on an aggregate rule reports `unknown_key`**; `unexpected_offset` is gone.
- **`caseInsensitive` and `fuzzy` are typed on an aggregate rule.** `check()` already read both under `pick`.

## 4.14.0 — settings move to `@inixiative/globals` (breaking)

- **`engineGlobals` and `registerEngineGlobals` come from `@inixiative/globals`**, a new peer dependency. json-rules no longer exports them, nor `EngineGlobalsState`, `EngineGlobalValues`, `EngineGlobalPath` and `EngineGlobalDefaults`.
- **Every setting sits under `jsonRules.`**: `'sql.dialect'` is `'jsonRules.sql.dialect'`. The store is shared by every library, where a bare name could collide.
- **`with()` takes paths only**: `{ string: { fuzzy: true } }` is `{ 'jsonRules.string.fuzzy': true }`. `withAsync()` runs async work in a block. A value is held as given, never copied, and an override replaces the outer value instead of merging into it: `{ 'jsonRules.string.fuzzy': { maxDistance: 1 } }` drops an outer `maxRatio`.
- **A bad `jsonRules.sql.dialect` or `jsonRules.clock.finestUnit` throws when it is set**, instead of at the first rule that reads it. It is a plain `Error`, no longer a `UsageError`.
- **A bad `jsonRules.prismaOptions.datasource.provider` throws when it is set**, and a bad per-call `datasource.provider` when a rule that reads it compiles. `'postgres'` was accepted, and case-insensitive rules silently compiled without `mode: 'insensitive'`.
- **A `jsonRules.string.*` value of the wrong type throws when it is set.** `'false'`, a string, used to turn the option on.
- **Bugfixes:** `set()` inside `with()` was silently discarded and now throws. A namespace registered inside `with()` lost its defaults when the block ended. Two versions of json-rules in one realm shared a store they read differently.
- **Bugfix:** a raw-where plan compiled by the ESM build was refused as forged by the CJS build's `executePrismaPlan`, and the other way around. The references a compile emits are now shared by every copy in the realm; a cloned plan is still refused.

## 4.13.0 — `prismaOptions.rawWhere` mode, `__*` reserved-key rejection (#82), and `bindOptional` null fix (#83)

- **Bugfix (`toPrisma`, #83):** normalize `{ ...rule, value: null, path: undefined, bind: undefined }` before calling `requiredPresenceWhere` when an optional binding (`bindOptional: true`) resolves to `null` on a required column (`isRequired: true`). Previously (`4.12.0`), `isNullMatchingExistenceTest` required a literal `rule.value === null`, causing `equals` with an unsupplied `bindOptional` on a required column to compile to `MATCH_ALL` (`{}`) instead of `matchNothing()` (`{ OR: [] }`) and collapse enclosing `OR` filters.
- **`prismaOptions.rawWhere` mode (#82):** adds `prismaOptions.rawWhere` (`boolean | RawWhereRuntime`, plus `rawWhere` compilation in `src/toPrisma/rawWhere/`) to compile supported Postgres Prisma queries into raw SQL `WHERE` payloads verified on PGlite, enforcing `isRawWhereClient(client, 'postgres')` in `executePrismaPlan`, and rejects `__*` reserved keys in rule values across `validateRule` and `toPrisma` sentinels.

## 4.12.0 — optimize `toPrisma` & `toSql` query plans and export `simplifyCondition` (#81)

- **Exported `simplifyCondition(condition)` (`src/simplify/`):** target-agnostic algebraic simplifier for evaluation/compilation (never mutates input): folds constants, flattens and absorbs boolean groups, drops redundant `exists` checks and dead absent arms, intersects/unions same-field `equals`/`in` membership, tightens ordered numeric, `Date`, and `sum`/`avg` aggregate intervals, merges plain unwindowed array rules, and factors common conjuncts out of `any`.
- **Postgres & Prisma query-plan optimizations:**
  - **Forward-FK short-circuit (`src/fieldMap/walk.ts`):** rewrites single-column forward-FK target keys (`org.id` → `orgId`) and relation existence (`org exists` → `orgId IS NOT NULL`) directly onto the owning FK column across `toPrisma`, `toSql`, and `validateRule`, avoiding unnecessary joins; upgrades required forward-FK chains in `toSql` from `LEFT JOIN` to `INNER JOIN`.
  - **Parent-key pushdown & `groupBy` plan optimization (`src/toPrisma/`):** pushes sibling parent-key `equals`/`in` filters into unshared `groupBy` steps (`scopeGroupBySteps`), deduplicates identical `groupBy` steps (`stepIndexByKey`), prunes unreachable steps (`pruneUnreachableSteps`), and executes independent `groupBy` waves concurrently in `executePrismaPlan`.
  - **Index-friendly Postgres predicates (`src/toSql/`):** emits GIN-indexable `col @> $1` for non-enum scalar list `contains`/`notContains`, drops `NULLIF(..., 'null'::jsonb)` on positive non-null JSONB comparisons, uses `= ANY($1::jsonb[])` for multi-value JSONB `in`/`notIn`, omits redundant `OR col IS NULL` on root required columns, uses `=`/`<>` on required-vs-required column comparisons, and rolls back `params`/`joins` cleanly on dropped/absorbed branches.
  - **Prisma relation folding & DateTime/window support (`src/toPrisma/`):** folds sibling to-one and to-many (`some` under `OR`, `none` under `AND`) filters into single joins/subqueries, prunes dead absent-hop arms, supports same-model `DateTime` column comparisons via `prisma.fields`, and supports filtered extremal window rewrites.

## 4.11.0 — unify `toWhereSql` / `toLensWhereSql` relation reads on `tables` (`RelationTable`) and drop `toMany`

- **One rule for every relation (to-one and to-many alike), and `toMany` removed:** in `toWhereSql` and `toLensWhereSql`, a relation absent from `tables` is read on the caller's join (`columns`), and a relation named in `tables` (`RelationTable = { from, columns }`) is read in an uncorrelated subquery carrying its own lens clamps. One `toLensWhereSql` call can mix joined relations (such as a root `LEFT JOIN` to-many filter) with subqueried relations (such as a model default reading a hidden to-one relation). Giving each subqueried table its own `columns` map prevents column-namespace collisions (e.g. Omni's `${view.dim}` joined refs vs. raw or `_raw` subquery columns) and ensures a missing `tables` entry fails loudly instead of silently falling back to a join.
- **One uncorrelated subquery form for both to-one and to-many (`IN` + `IS NOT TRUE`):** `<here> IN (SELECT <there> FROM <from> WHERE …)` and `(<here> IN (…)) IS NOT TRUE` replace correlated `EXISTS` / `NOT EXISTS` and handle NULL outer FKs, dangling FKs, NULL inner keys, and composite row-value keys `(a, b) IN (SELECT x, y …)` uniformly. Single-leaf inner negations (`all(leaf)` and unclamped absent-holding to-one leaves) emit the leaf's null-safe complement via `negate()` rather than `(leaf) IS NOT TRUE`, matching `check()` on Postgres and MySQL 8.4 while avoiding Omni's bare-leaf `IS NOT TRUE` rewrite.
- **Partition `all` conjuncts by subqueried to-one hop:** conjuncts in an `all` crossing the same subqueried to-one hop (such as `[group exists, group.deletedAt notExists, group.origin notIn [...]]`, even beside root-column arms) compile into a single subquery, while multi-column `any` stays ungrouped outside the subquery.
- **Hidden hops allowed when subqueried:** because a subqueried relation carries its clamps from layers above, `toLensWhereSql` allows reading through a hidden to-one or to-many relation named in `tables`; joined reads still refuse hidden hops, and mixed joined-then-subqueried paths (`a` in `columns`, `a.b` in `tables`) vet the joined prefix. Verified against `check()` / `projectRows()` on MySQL 8.4 and PGlite.

## 4.10.0 — compose and traverse condition trees (`andCondition`, `orCondition`, `conditionShape`, `mapCondition`, `mapLeafSources`, `hasNoOperand`)

- **`andCondition(conditions)` / `orCondition(conditions)`**: compose `Condition` arrays while folding `true` / `false` (and plain empty `all` / `any` groups), flattening plain nested groups of the same kind (preserving groups that carry `error`), and dropping structurally duplicate arms in first-seen order — the condition-level twin of `andWhere` / `orWhere`.
- **`conditionShape(value)` / `mapCondition(condition, opts, scope)` / `mapLeafSources(node, fn)` / `hasNoOperand(rule, value)`**: exported from `src/traverse.ts` and `src/field.ts` so consumers like `@inixiative/permissions` classify, rewrite, substitute leaf value sources, and fold missing operands (across both field and date rules, including settled null offsets) through the engine's own grammar helpers instead of re-implementing them.
- **Bugfix (scope-separated positivity):** `validateRule({ positive: true, rowKey })` now keys `exists` and `rowKey` checks by `(depth, path)` instead of stripping `$` prefixes, so an `exists` in one scope (`version` / `$.version`, `id` / `team.id`) cannot satisfy a match or null check in another (`$$.version`, `$$.team.deletedAt`), and `nullCheckWithoutRowKey` names the exact required row-key field.

## 4.9.4 — reject invalid numeric UTC offsets

- `formatDate`, `check`, `toPrisma` and `toSql` now reject ISO dates with offset hours above 23 or minutes above 59. Previously, `+02:60` silently shifted the instant by three hours.

## 4.9.3 — the date-expression readers are exported

- **`isDateExpr`, `isPeriodExpr`, `isEdgeExpr`, `rollingShift`, `rollingExpr`, `namedPeriod`, `edgePeriod`, `isRelativeUnit`, `isPeriodUnit`, `RELATIVE_UNITS` and `PERIOD_UNITS`** are public, so a rule editor reads and writes `{ ago: { days: 30 } }` / `{ last: 'month' }` with the library's own readers and unit lists instead of copying them (template's rule builder date window).

## 4.9.2 — isMatchAll and isMatchNothing are exported

- **`isMatchAll(where)` / `isMatchNothing(where)`**: whether a compiled Prisma WHERE is the constant that holds on every row, or on none. They are the predicates `andWhere` / `orWhere` already fold by, now public, so a consumer asks the library instead of comparing against `{}` or `{ OR: [] }` itself (a lens can turn a source off with a `false`, and its reader has to see that).

## 4.9.1 — a condition slot reads `true`, `false`, `null` and `undefined` the same on every rail

- **`false` is a condition, not a missing one.** Five places tested a condition by truthiness and read `false` as "no condition": toPrisma's `any` / `all` / `none` (threw "requires a condition"; contributed by Lucas Feijó, #72), and an aggregate's `condition` in `check()`, toPrisma and toSql, plus a window rewrite. **The aggregate case returned wrong rows on both check() and toPrisma**: `sum(posts.views) > 0` with `condition: false` summed every post instead of none. Every slot now tests `=== undefined`. toSql, which has no aggregate condition filtering, now refuses an aggregate `condition: false` where it silently dropped it.
- **A condition node that is not a boolean or an object throws `Condition must be a boolean or object`** (`null`, a number, a string, an array), wherever a rail reads it: any position in `all` / `any` / `if` / `then` / `else`, an array rule's or an aggregate's condition. `check()`, `toPrisma`, `toSql` and `toWhereSql` throw it instead of a raw TypeError (or, for an array, the ambiguous-node message, or for an aggregate's `null`, silently no condition). `check()` stays lazy: it throws only for a node it reaches. `negate()` throws for a node it rewrites; a condition it carries unchanged (an array or aggregate rule's) is read by the rail that compiles the result. `conditionShape` returns null for anything that is not a plain object, class instances included. An `undefined` condition still throws `requires a condition`; `validateRule` keeps its two codes, `missing_condition` and `invalid_condition`.
- **toPrisma refuses an array rule over a declared field that is not a list** (a scalar column, a to-one relation), count operators included, with the lens gate's own message (`arrayFitViolation`), where it emitted a filter Prisma rejects at query time; check() already threw for these. A path through a to-many relation keeps its own refusal, and an undeclared field is unchanged (template INFRA-053).
- **toPrisma folds a constant that holds on every row or none:** `any: false` compiles to match-nothing, `none: false` and `all: true` to match-all, with no relation subquery. This is canonicalisation, not a fix: the unfolded `some: { OR: [] }` already executed as check() reads it. It applies after the relation filter is built, so every refusal on the path still runs. `all: false`, `any: true` and `none: true` read whether the relation has rows.

## 4.9.0 — aggregateResultType, picksOne, and consistent sum/avg over Json

- **`aggregateResultType(mode, itemKind?, options?)`**: exports the exact `{ kind, isList, nullable }` an aggregate produces for a mode, item kind, optional `coerceType`, and window `take` (matching `inferValueType` without building an expression or lens, and returning `null` for unsupported combinations).
- **`picksOne(window)`**: exports whether a `pick` window returns a single value (`take === 1`) rather than a list.
- **Consistent `sum`/`avg` over `Json` and non-numeric columns**:
  - `aggregateModesForKind('Json')` now includes `sum` and `avg` (and excludes them under `{ compiled: true }`, matching `toPrisma`'s refusal of `Json` while `check()` and `toSql` accept it).
  - `inferValueType` and `aggregateResultType` return `Float` for uncoerced `sum` and `avg` over `Json`.
  - `validateRule` and `validateRuleInLens` now reject `sum` and `avg` over non-numeric, non-`Json` columns (such as `String`, `Boolean`, `Enum`, `DateTime`) unless a numeric `coerceType` is provided, and reject related-model list columns with `invalid_aggregate_field`.

## 4.8.0 — date-fns + @date-fns/tz, date math in value expressions, formatDate, and modelVisits

- **Internal date runtime:** replaced `dayjs` with `date-fns`, `@date-fns/tz`, and host-TZ-independent `Intl` wall-clock arithmetic across all date parsing, wall-clock DST shifting (matching Postgres `AT TIME ZONE`), and period boundary evaluation.
- **Date expressions & offsets in value expressions:** `evaluateValue`, `validateValue`, `inferValueType`, `valueClockUnit`, `describeValue`, and `describeCategorization` now accept `DateExpr` (`{ ago }`, `{ ahead }`, `{ this/last/next }` → start of period, `{ start/end }`) and optional `offset` (`ValueOffset = DateOffset | NumberOffset`) on value sources (`{ path, offset }`, `{ value, offset }`, `{ bind, offset }`), honoring `now`, `timeZone`, `weekStart`, and `clock.finestUnit`.
- **`formatDate` & `validateDateFormat`:** format any `DateInputValue` (Date, ISO string, naive string anchored in `timeZone`, or epoch ms) in an IANA time zone with a date-fns format string (defaulting to UTC and ISO 8601 `"yyyy-MM-dd'T'HH:mm:ssXXX"`), throwing `UsageError` on invalid dates, time zones, or format strings.
- **`describeRule(...).modelVisits`**, **`describeValue(...).modelVisits`** and
  **`describeCategorization(...).modelVisits`**: every model visit (`{ mapName, model, path }`,
  with `''` for the lens root itself) a rule, value expression or categorization reads through the
  lens, sorted by `path`, `mapName`, `model`. Uses the same lens gate as `validateRuleInLens`
  (invalid 4.0 to-many plain paths stay silent). Each crossed relation records its target visit, and
  a hop whose join key sits on the near model (a forward FK or a joined bridge) also records the
  near visit so root-side FK edits invalidate rules reading through it.
- **`conditionForRootRowsWithRelatedRows(lens, path, rows)`**: builds the structural root-level
  `Condition` selecting root rows whose relation `path` reaches any of `rows` (arbitrary N-hop
  to-one and to-many paths, single and composite FKs, or a terminal `JoinedBridge`), binding join
  keys with `caseInsensitive: false` and `distinctValues` dedup; `null` when no row carries
  non-null join keys; `LensRefusal` on the root path (`'root_path'`), columns, unresolved paths,
  supplied or non-terminal bridges, or missing/ambiguous join keys. Composes directly with
  `check()`, `toPrisma(..., { map: root, mapName: root.mapName, model: root.model })`, and
  `narrowRule(...)` (for example with an immutable tenancy/with-deleted lens so evictions are never
  filtered out).
- **`relationKeys`** now fails closed (`null`) when multiple reverse relations exist between two
  models without a `relationName`, instead of silently picking the first field.

## 4.7.0 — a supplied bridge may start from every model of a map

Why: permissions kept a second group of field maps (the "supplied" ones) only so it could invent a
supplied bridge from each model to each of them. Aron, 2026-11-23: "why is the supplied field map
different than field maps?… I was hoping that we would make some sort of pseudo-bridge that just
lets you jump to them", and "it could be from any prefix, so any map… a decoration or helper for
one individual map." The bridge is the concept; an app declares it.

- **A supplied bridge's first endpoint may name only its map** (`{ fieldMap: 'db' }`):
  `stitchFieldMaps` puts the bridge field on every model of that map, but the far model itself
  when both ends are in one map. It still runs one way, and its row is still the one the data gives.
- Only a supplied bridge may leave the model out (a joined bridge gives its far end a field back to
  one model, so a model-less joined bridge is refused), and the far end always names a model.
- A model already bridged to the same far model is refused, as before: two bridges to one model
  would fill one key.
- `recordWithBridgeData`, lens projection and source reads match a bridge's near end by its map,
  and by its model when it names one.
- Additive: every bridge written before means what it meant.

## 4.6.0 — the positive gate accepts a null check beside its row's key

Why: refusing every null check (4.3) left a rule no way to say "this row has no role", so apps moved
that test out of their rules. A null check is unsafe because it also holds where the value is
missing (a record that never loaded the column, a relation that is not there). Aron, 2026-11-22:
"`row exists and key is null` is another valid check."

- **`validateRule(rule, { positive: true, rowKey })`** accepts `equals null` and `in` with null
  where an `exists` on the key of the row the column is read on sits beside it in an `all`
  (`id` for `role`, `org.id` for `org.deletedAt`), counted from any `all` above and never from an
  `any`. A null check without it is refused as `nullCheckWithoutRowKey`. Without `rowKey` every
  null check is refused, as before; every other shape the gate refuses stays refused.

## 4.5.1 — a supplied bridge stitches one way

Why: 4.5.0 was published before this fix merged (#62).

- **A supplied bridge stitches one way.** `stitchFieldMaps` gave its second endpoint a field back to
  the first, which `recordWithBridgeData` never fills (a supplied bridge fills from its first
  endpoint only), so a lens accepted a rule through it that could never hold. Only the first
  endpoint gains the field now. **`readOwnPath(root, path)`** is exported: the engine's own path
  read, own properties only.

## 4.5.0 — `pick`: the window's values; a lens orders the rows it reads

Why: a window could filter, order and cut a relation's rows, but a value over it could only be an
aggregate of them, so neither a template nor a rule could say "the winning value" or "the top 3
values". Aron: "a pick-N aggregate on the existing window (`orderBy` / `take` / `skip` / `filter`)
that returns the picked values: one value for take 1, a list otherwise. Usable as a value expression
and in rules", and "`orderBy` on to-many relations in the lens".

- **`aggregate: { mode: 'pick', field? }`** returns the window's `aggregate.field` values (or the
  items themselves) in its order, NULLs skipped as every mode skips them: one value for `take: 1`
  (null over no row), else a list (`[]` over none). Any kind; `coerceType` reads each value as its
  kind. A value expression (`evaluateValue`, `categorize`) and an aggregate rule: a take-1 pick
  compares as a field holding the value does (the aggregate comparisons, `in` / `notIn`,
  `contains` / `notContains`, `equals null` the is-null sentinel); a list pick takes `contains` /
  `notContains` of one value. Over no row a positive comparison fails and a negated one holds;
  `negate()` adds the "no value" arm, as for `avg`. `inferValueType` / `describeValue` type it as
  the column's kind, nullable for take 1, else a list; `coerceValue` stamps it over a DateTime
  column.
- **A `take: 1` pick over no row is absent**, as a path the row doesn't carry is (Aron,
  2026-11-20): in a rule it reads as null by default and as unknown under `absent: 'unknown'`,
  as is a picked row that doesn't carry the field, while a row that holds NULL is null under both. A value (`evaluateValue`) reads either as null.
- **A pick with no `orderBy` picks in the order the rows are in**, as every other mode over a cut
  window does: there is no pick-only rule for it. A window orders its keys as the rows carry them,
  so values in mixed forms order oddly; coerce the rows first (Aron: "If you order by things that
  you haven't touched, expect it to be weird").
- **`pick` is check() only, refused when the rule is validated.** It is what its window orders, and
  neither compiler compiles an ordered window: `toSql` compiles no window and no relation aggregate,
  and a Prisma `where` has no "first row of a relation by X" read. `validateRule({ target })`
  reports `unsupported_sql_aggregate_mode` / `unsupported_prisma_aggregate_mode`, and `toSql` /
  `toPrisma` throw the same message before anything else. `AGGREGATE_MODE_CATALOG` entries carry
  `compiled`; `aggregateModesForKind(kind, { compiled: true })` and `isCompiledAggregateMode(mode)`
  read it. `getAggregateOperators(mode?, { list? })` gives a pick's operators.
- **A lens orders the rows it reads**: `orderBy: [{ field, dir }]` on the root, on a to-many
  relation's object, or on a model default (which applies at the root and every to-many visit of
  its model). `toLensSelect` returns `{ select, orderBy? }` (new type `LensQuery`): spread it into
  `findMany` and the root rows come back ordered; `projectRows` orders the root rows the same way.
  A key's `field` is a column of the node's model or a path to one through to-one relations
  (`org.seats`): Prisma's nested `orderBy` in the query, the path fetched even where the relation
  is off or hidden, a row with no related one last. A key is its dotted names (`invalid_order_by` otherwise).
  Refused: a to-many hop, a bridge, a path into
  Json, a required column behind an optional relation (Prisma states NULL placement only on a
  nullable column), and — in a later layer — a path across a relation its parent clamps. `toLensSelect` writes it as the relation's Prisma `orderBy` (a nullable column
  `{ sort, nulls: 'last' }`), and `projectRows` sorts each list by it, a NULL last either way, ties
  as fetched (a total order is the caller's to give). The select carries the order's columns even
  when the visit hides them and `projectRows` cuts them, so the database and in-memory rails return
  the same order (PGlite differential in
  `test/rails.lens.test.ts`), when the rows carry each column as its own kind. A later layer's
  order replaces an earlier one's; it names only columns its parent shows at every visit it applies
  to, on the path or as a model default (`not_visible`: the rule a `where` follows, so a layer may
  order by a column it hides itself), and only number and date columns (`wrong_kind`: a string's
  code-unit order would disagree with a collation, as for `min` / `max`). An `orderBy` written on a
  to-one relation is refused (`wrong_kind`): it is one row. `validateNarrowing` checks it, a malformed
  one included (`invalid_order_by`, the window's own shape check), and every posture refuses a
  column it refuses (`LensRefusal`) rather than order by it. An empty `orderBy` leaves an earlier
  layer's order in place. New types `LensOrderBy`, `LensOrderKey`.
- **Under a lens a pick of one is checked as a field rule on the column it picks**:
  `validateRuleInLens` checks its operator and value against that column's kind and its allowed
  values (an enum the lens narrows). A list pick tests the list, and a pick with no
  `aggregate.field` a scalar list's elements: neither is checked this way.
- `AggregateMode` is `'sum' | 'avg' | 'pick'`; `orderRecords` takes an optional key reader.
  `AGGREGATE_MODE_CATALOG` entries also carry `nullOverNoValues`, which `negate()`, the value
  typer and both compilers read (a pick only when it picks one).

## 4.4.0 — the engine fills bridges; a match needs exists

Why: Aron 2026-11-21, on how bridge data gets into a check: "the engine should bridge your data,
so we need to expose it", named "record with bridge data". And on rules: "write an existence check
for everything that needs to exist. It's not just matches, it also exists", "make actor checks
involve existence". A review found `orgId equals path actor:User.orgId` holding when both are null
(R-2026-11-21-07).

- **`recordWithBridgeData(set, at, record, data)`** returns the record with its bridges filled from
  one `data` (rows keyed `map:Model`, as `indexBridges` takes them): keys naming a model of the set's
  maps are dropped, each joined bridge's far row (by `on`, indexed once per data) and each supplied
  bridge's one row go under the far endpoint key, and far rows lose bridge keys of their own. A
  supplied bridge runs from its first endpoint to its second, whose row the data gives; more than
  one row there throws. Far rows have their own bridges filled in turn, so a rule reads across a
  chain of sources (`crm:Contact.sec:Device.risk`, and back the other way); a chain never re-enters
  an endpoint it came through. A related row (`org`) is filled and stripped as a row of its own
  model, so no row anywhere in the record brings its own bridge row; a looping row graph is safe.
  `endpointKey`, `parseEndpointKey` and `declaredEnumValues` are exported. The README no longer
  tells callers to embed by hand.
- **`recordWithBridgeData` takes the `indexBridges` dictionary** as an optional fifth argument, so a
  caller filling many records from one `data` (a permission check, a rule per node) indexes it
  once. **`relationTargetOf(entry, map)`** is exported: the model a relation or bridge entry leads to.
- **The positive gate refuses a match without an `exists`** (`matchWithoutExists`): a field
  compared with a `path` or `bind` needs an `exists` on it, because two missing values match. A
  comparison with a literal needs none: a missing value already fails it, across a bridge or not.
  The `exists` names the exact field, in an `all` above the comparison; an `any`'s does not count.
  Null semantics are unchanged. `__actor.*` is no longer an unchecked path
  in `ConditionOn`; a bridged read (`actor:User.id`) is.

## 4.3.0 — supplied bridges: a bridge with no join

Why: permissions reads who is acting as a bridge to an `actor` map (`actor:User.email`, Aron
2026-11-19: "a different type of bridging where it doesn't need the `on`"). The actor is not found
by a key; it is the presented credential.

- **`Bridge` is `JoinedBridge | SuppliedBridge`.** `JoinedBridge` is the bridge as it was
  (`endpoints` carry `on`, now `JoinedBridgeEndpoint`). `SuppliedBridge` has endpoints with no `on`
  and is `oneToOne`: the caller puts the far row on the record under its endpoint key.
  `BridgeEndpoint` is now `{ fieldMap, model }`.
- **`isJoinedBridge(bridge)`** tells them apart. `stitchFieldMaps` checks join fields for a joined
  bridge only and refuses an `on` on one side or a supplied bridge that is not one-to-one;
  `indexBridges` skips a supplied bridge; a source read across one fetches no local key.
- A type change for code that read `endpoint.on` off any `Bridge`: narrow with `isJoinedBridge`.
- **The positive gate refuses a null check** (`equals null`, `in` with null, a `{ value: null }`
  literal). Aron 2026-11-19: "It's just too easy to make a role that gives you access to
  everything. If you have a null check, everything that matches that null check matches." Name the
  value that is there instead. `check` without `{ positive }` still evaluates them.

## 4.2.0 — the schema map from field-map, typed conditions, and what a builder reads

Why: rules-builder 0.33 composes one editor per primitive (conditions, value
expressions, categorizations) for derived enrichments and Kingdom's Signet grants, and an
editor may only offer what the engine admits, read from here, never a copy of its own.

- **The schema map comes from [`@inixiative/field-map`](https://github.com/inixiative/field-map)**
  (Aron, 2026-11-18: one schema package, "with prisma-map folded into it as the Prisma reader",
  and typed paths; kept a minor: "Version 4 is brand new").
  - `FieldMap` and `ModelEntry` are field-map's and are no longer exported here; json-rules reads a
    map as a `LensFieldMap` (`LensModelEntry`): a `FieldMap`, its bridges stitched in
    (`BridgeEntry`), a projection's `options` / `groupBy`. A field-map map passes with no cast.
  - `own` / `modelOf` / `fieldOf` are field-map's; `src/own.ts` is gone.
  - Stays here: `FieldKind`, `validateFieldMaps` / `assertValidFieldMaps` (path grammar),
    `FieldMapSet`, bridges, stitch.
  - `field-map` is a dependency, externalized, so the building blocks share one copy.
- **Typed spellings over a literal map**: `ConditionOn<M, Model>` (field rules name a
  `ScalarPath`; array and aggregate rules a `RelationPath`, their condition, window and
  `aggregate.field` read the related model; `{ path }` reads the root), `ModelNarrowingOn`,
  `LensNarrowingOn`; scope refs, bridges, `__actor.*` and brackets pass through as `UncheckedPath`.
  Each is assignable to its untyped twin. `createLens` over a literal map refuses an anchor model
  the map doesn't have. `test/types/conditionOn.test-d.ts` holds them, over
  `test/fixtures/railsMap.ts` (written by `field-map generate`, checked against the rail client).
- **`describeCategorization(categorization, lens)`**, as `describeValue` describes a value: the type
  `categorize` returns (every case's `then` and the `default` unified; a list of them under
  `match: 'all'`; nullable with no default), the paths its conditions and values read, its clock
  unit, and every issue (shape, lens gate on each `if`, each value's own, type mismatch) at the case
  it is in. A list value under `match: 'all'` is `nested_list`: `categorize` returns one list.
  `validateCategorization` stays shape only.
- **A literal can name its kind** (`tickets/FEAT-008`): `{ value: '2027-01-01', coerceType:
  'DateTime' }`, the field rule's own key. `evaluateValue` (and so `categorize`) reads it as that
  kind with the reader aggregates use; `inferValueType` types it as that kind, refusing one that
  can't read what is written (`coerce_kind_mismatch`); `validateValue` takes `coerceType` on a
  `{ value }` source only. Nothing in json-rules stamps it: as `check()` honours a rule's
  `coerceType`, these honour a literal's, and the editor stamps it from the caller's target kind.
  New type `CoercedLiteral`.
- **`aggregateModesForKind(kind, { comparable? })`**: the modes that read values of a kind.
  `AGGREGATE_MODE_CATALOG` entries now carry `kinds`, and `inferValueType` refuses a mode by the
  same table, so the lookup and the type check can't disagree.
- **`getOperatorsForKind(kind, target, { positive: true })`** leaves out the operators that hold
  on a missing value, the ones `validateRule({ positive })` refuses.
- **Exported:** `valueExpressionShape`, `listItems`, `AGGREGATE_MODES`, `ORDERED_VALUE_KINDS`,
  `DISTINCT_VALUE_KINDS`, and the `ValueExpressionShape` and `CategorizationDescription` types.

## 4.1.0 — `categorize`: a row's category from ordered cases

- **`categorize(categorization, row, options)`**: `{ cases: [{ if, then }], match?, default? }`.
  `match: 'first'` (the default) gives the value of the first case whose rule holds, and checks no
  later case; `match: 'all'` gives every holding case's value, in order, as a list. With no case
  holding, the `default` (a list of it under `all`), else null (`[]`). Each `if` is checked as
  `check()` checks a rule and each `then` computed as `evaluateValue()` computes it, with their
  options. A case that throws stops it, never falling through to a later case or the default.
  Why: the same ordered "rule → value" loop was being written by hand (derived field maps;
  template's delete lifecycle, which cancels a deleted party's open
  inquiries), and a nested `if` / `else` chain is hard to read and edit as a list of cases
  (Aron, 2026-11-17). In memory only: no compile to SQL or Prisma until more uses show the shape.
- **`validateCategorization` / `assertValidCategorization`** check it without data.
- **`CATEGORIZATION_MATCHES`** and the `Categorization`, `Category`, `CategorizationMatch` types
  are exported.

## 4.0.0 — the lens gate refuses a plain path through a to-many relation

The principle, in [docs/LENS.md, Address vs cross](docs/LENS.md#address-vs-cross-to-many-relations):
a path may address through a to-many relation; a rule may only cross one under an iterator.

- **`validateRuleInLens` refuses a plain path that continues past a to-many relation**: a field
  (`messages.authorId`, `messages.author.name`, `["messages"]["authorId"]`, `org.members.name`),
  a value `path` or offset, a `$`-scope ref, and an `orderBy` / aggregate field. The issue is
  `not_in_lens` with the compilers' own message (`'messages.authorId' reads through the to-many
  relation 'messages'; compare its rows with an arrayOperator rule on 'messages'.`). A path may
  still end on a to-many relation as an array rule's `field`, and that rule's `condition` reads
  the related rows' columns. Scalar list and Json columns are unchanged. Why: the rails
  disagreed on such a path. The gate admitted it; `check()` read the array's missing property, so
  `messages.authorId equals null` held on a conversation with messages; `toPrisma` / `toSql`
  threw `toManyHopError`; `readLensValue` refused it with `reason: 'list'`. What the gate admits
  must run on every rail, and the field map's `isList` is the one place that says a relation is
  to-many. `walkLensPath` still resolves such a path (template's `each` reads through a list);
  `lensPathEnd`, which only the gate's steps use, returns null for it and `unresolvedIssue`
  words the refusal.
- **`describeRuleSources` walks a rule as the gate does**, scope by scope with `stepIntoField`,
  instead of joining each scope's segments into one dotted path from the root. An array rule's
  condition still reaches its source (`tagAttachments` → `tag.id`); a plain dotted path through
  a to-many relation (`tagAttachments.tag.id`), which the gate refuses, is silent, as every
  other path the gate refuses already was. Why: it documented and tested the dotted spelling as
  valid, a rule no caller could get past the gate.
- **`validateNarrowing` names a path once.** It prefixed every gate message with the issue's
  path, so a message that already names it (the to-many message, `relationNotValue`,
  `relationsNotValue`) read `'messages.authorId' 'messages.authorId' reads through …`.
- **One "to-many hop before the end" check.** `toManyHop(hops)` (`src/fieldMap/walk.ts`) replaces
  the copies in `toWhereSql`, the `toSql` join, `toPrisma`'s nested filter and group step,
  `readLensValue` and the value-expression path typer. `toManyHopError` takes the hop's prefix.
- **Breaking:** a rule the gate used to admit is now refused, and `describeRuleSources` reports
  no sources for one; hence a major version, which no existing `^3.x` range picks up. Rewrite `posts.title` as
  `{ field: 'posts', arrayOperator: 'any', condition: { field: 'title', … } }`.
  `check()` itself is unchanged: it takes no field map, so it can't tell a to-many relation
  from a Json array, and still reads such a path as `undefined`.

## 3.23.0 — `pathSegments`; the lens gate splits a path as `check()` reads it

- **`pathSegments(path)` is exported**: the keys a path reads, as `check()` reads them (dotted
  names, bracket indices, quoted keys). Why: `@inixiative/permissions` walks every path a rule
  reads through the relations hydration loads, and a `split('.')` of its own missed
  `["messages"][0]["authorId"]`, which `check()` reads as `messages.0.authorId`. One segmenter
  means a walker and the reader can never disagree on what a path names.
- **The lens gate segments a path as `check()` reads it.** `walkMaps` (so `walkFieldPath`) and
  `resolvePolicyPath`, `unresolvedIssue` and `relationHops` split on `.`, so
  `validateRuleInLens` read `["org"]["plan"]` as one missing key while `check()` read
  `org.plan`. They use `pathSegments` now; dotted paths are unchanged.
  `toSourceQueries` selects a re-check's reads by `pathSegments` too (`meta["a"]` selected a
  column named `meta["a"]`).

## 3.22.0 — aggregate and negate fixes; aggregate coerceType

A minor rather than 3.21.1: aggregate rules take a new optional key, `coerceType`, which
`AggregateRule`, `validateRule` and `getConditionShapeKeys('aggregate')` now list.

- **Aggregate rules take `coerceType`** (a numeric kind: `Float`, `Int`, `Decimal`, …), as field
  rules do: `check()` parses each item through check()'s own coercion before adding it, so a Json
  array of numbers stored as strings (`["1", "2.5"]`) sums and averages as SQL's `::numeric`
  reads it. Without it the items must be numbers and `check()` throws, as before. An item that
  won't parse keeps the error. `validateRule` refuses a kind that isn't numeric and, with a map,
  one that can't read what the items are declared to hold (the value expression's coercion
  table; a Json array's items have no declared kind). `toSql` casts every item with `::numeric`
  under it — a Json array's already were, and a native String list now is (it raised
  `sum(text) does not exist`). `toPrisma` aggregates a related column as stored and can't cast: a
  relation `aggregate.field` that isn't a numeric column is refused with or without `coerceType`,
  and `validateRule` (target `toPrisma`, with a map) now refuses it — and a missing
  `aggregate.field` — with the compiler's own message, `unsupported_prisma_aggregate_field`.
  Under `Decimal`, a numeric string past 15 significant digits throws, as a Decimal object does,
  rather than round. `negate()`'s "no values" arm keeps `coerceType`.
- **A bigint item adds as a number** in `sum` / `avg` (it threw "must be a finite number"), as a
  bigint compares — refused past the safe integer range.
- **`negate()` never reads a date amount from data**: `check()` reads it only where the date has a
  value, so the complement of a rule with `{ ago: { days: { path } } }` is check()'s own
  `{ if, then: false }` there, and no longer throws on a row whose amount isn't a number but whose
  date is NULL (or inside an `all` over an empty array).
- **A value expression's `sum` / `avg` take `coerceType` too**, exactly as the aggregate rule does:
  each item is parsed before it is added, through the same `sumOrAverage`, so a value and a rule
  over the same rows compute the same number. `validateValue` takes a numeric kind there (it
  refused any `coerceType` on `sum` / `avg`); `inferValueType` and `describeValue` check it against
  the item's declared kind, a Json item taking any numeric kind, and report it as the kind.
- **`toPrisma`: an array rule's `notEmpty` on a Json value that isn't an array no longer holds**,
  as on SQL (`array_contains: []` holds on an array only). Prisma has no filter for "not an
  array", so its `empty` still doesn't match one; README, Where the Rails Differ.

- **An aggregate `equals` / `notEquals` `null` validates**: it is the is-null sentinel, as on a
  field — whether the aggregate has a number — and every rail already evaluated it so. `bindRule`
  with a null binding produces it. A range missing an end (`notBetween [null, 3]`) and an ordered
  comparison with null are still refused by `validateRule`, as they are on a field; the rails
  settle them as reading nothing.
- **`toPrisma` refuses an aggregate rule compared against a column** (`path`), at compile time and
  in `validateRule`, with one message: Prisma computes the aggregate in a `groupBy`, whose `having`
  can't read the parent row. A positive comparison matched nothing; a negated one threw a generic
  path error.
- **`toPrisma`: a `sum` never equals null**, as in `check()` (a sum over no values is 0). Prisma's
  `_sum` over only NULL items is NULL, so `sum equals null` matched those rows and
  `sum notEquals null` dropped them.
- **`negate()` is the exact complement under `check()` for bound and pathed operands.** One settle
  reads every operand through the rail's reader: `check()`'s reads binds and the row's paths
  (`toPrisma`'s, as before, its literals and optional binds). A date rule whose unit amount reads
  nothing — a missing optional bind in `{ ago: { days } }`, in the value or the offset — settles as
  reading nothing on every rail; `toPrisma`'s `else` of `within` such an amount matched only the
  NULL dates instead of every row.
- An aggregate over a Json value that isn't an array stays a data error, as for an array rule:
  `check()` throws, SQL reads it as an empty array. Differential rows pin it.
- **`listFields` reports what a rule reads from the row inside a relation.** It stopped at a
  relation node, so a hydrator loading only the paths it listed dropped a relation the rule
  reaches through a scope ref, and `check()` saw no rows. It now lists a scope ref that climbs
  back to the row (`$$.` one relation down, `$$$.` two down) and a bare value `path` inside a
  relation, which `check()` reads from the root row. Bare `field`s and `$.` refs inside a relation
  still read the related row and are not listed. A top-level `$.x` is reported as `x`, not `$.x`.

## 3.21.0 — avg over no values is NULL (FEAT-007)

- **An aggregate rule's `avg` over no values is NULL on every rail**, as SQL's `AVG` and the value
  expression's `avg` already were; `sum` stays 0. A positive comparison (`lessThan`, `equals`,
  `between`, …) no longer matches a row with no values; a negated one (`notEquals`, `notBetween`)
  does, under the ruling that negation keeps NULL rows. `check()` returns null from `sumOrAverage`
  for it, `toSql` drops the `COALESCE(AVG(…), 0)` and keeps NULL arms on a nullable aggregate, and
  `toPrisma` computes its empty-group case against NULL. To count no values as low, write it:
  `any: [count == 0, avg < 3]`.
- **`negate()` over `avg`**: an opposite-operator flip (`lessThan` ↔ `greaterThanEquals`,
  `greaterThan` ↔ `lessThanEquals`) gains a "no values" arm — the same aggregate with
  `notExists` — as a field rule's negation gains `notExists`. Complement pairs (`equals` /
  `notEquals`, `between` / `notBetween`) stay a plain flip.
- **Aggregate rules take `exists` / `notExists`** on every rail: `avg exists` where an item it reads
  has a value, `sum` always. `getAggregateOperators()` lists them.
- **An aggregate with nothing to compare against** (`notBetween [null, 3]`, a missing bind) settles
  as a field does: a negated operator holds where the average has no number, a positive one nowhere.
  `negate()` and `toPrisma` used to leave it unsettled, matching nothing.
- Differential tests (check vs PGlite SQL vs Prisma) cover a positive and a negated comparison over
  no values, and an `if` / `else` whose `else` reads the negation.

## 3.20.0 — coerceValue

- **`coerceValue(expression, lens)`**: stamps each `distinct` / `min` / `max` over a DateTime column
  with `coerceType: 'DateTime'` from the lens (through `inferValueType`), so rows that carry dates
  as ISO strings — plain JSON rather than Date objects — order and dedupe as dates instead of
  throwing. The value-expression counterpart of `coerceRule`. Other kinds are left alone (a
  Decimal `min` / `max` still returns the value as stored), as is an aggregate that names its own
  `coerceType` or that the lens can't type.

## 3.19.1 — one join per to-one relation

- **`toPrisma` folds sibling filters on one to-one relation** under the same AND into a single
  relation filter (`{ AND: [{ rel: A }, { rel: B }] }` → `{ rel: { AND: [A, B] } }`), recursing into
  the folded relation. Prisma emits one join per relation-filter object, so a lens clamp, a
  `deletedAt` scope and a leaf on the same hop now cost one join instead of three. To-many
  `some` / `every` / `none` siblings, OR and NOT are never folded across; nothing folds without a
  field map; an unfoldable where comes back as the same object.
- **Dead absent-relation arms drop.** An OR arm requiring a relation absent (`rel: { is: null }`,
  or a deeper hop) is removed when a sibling requires that path present; an OR left with one arm
  becomes that arm. `isNot`, a bare `{}` and `is: null` siblings are left alone.

## 3.19.0 — value expressions

- **`evaluateValue(expression, row, options)`**: a value computed from a row, in memory, with
  check()'s options. An expression is a bare literal (`5`, `'gold'`, `true`, `null`, a Date: a
  stored value reads as itself), a value source (`{ value }`, `{ path }`, `{ bind }`), an
  aggregate rule's shape without its comparison (`{ field, aggregate: { mode, field? }, filter,
  orderBy, take, skip, condition }`: the aggregate is the value), `{ if, then, else? }` (first
  match as if / else; no `else` is null), or a list of them (experimental, match-all: an `if` with
  no `else` that doesn't hold adds nothing; `{ list, distinct: true }` drops repeats). Relative dates in a filter need `now` and are held to
  `clock.finestUnit`, as in check().
- **Aggregate modes `count`, `min`, `max`, `distinct`** for value expressions (`VALUE_AGGREGATE_MODES`, the
  catalog's `AGGREGATE_MODE_CATALOG`). `count` counts the rows, or with `aggregate.field` the rows
  whose field has a value; `min` / `max` order numbers or dates and return the value as
  stored, null over no rows (numbers and dates only; a string column orders through `coerceType`);
  `distinct` lists the distinct values of strings, enums, dates, booleans or numbers (first seen
  first, NULLs skipped as every mode skips them, `[]` over no rows; Json and Bytes are refused at
  save). Values compare as stored, so `1` and `Decimal('1')` are two values; `coerceType` on
  `distinct` / `min` / `max` reads them as one kind first, and `caseInsensitive` (default
  `string.caseInsensitive`) folds case for `distinct`. `sum` is 0 over no rows; `avg` is null over no values (an aggregate
  rule still compares `avg` as 0).
  An aggregate rule still compares `sum` / `avg` only (`AGGREGATE_MODES` is unchanged).
- **`inferValueType(expression, lens?)`**: `{ kind, isList, nullable }` without data — a path's
  column kind through the lens, `count` `Int`, `sum` the column's numeric kind, `avg` `Float`,
  `min` / `max` the column's kind; `avg` and `min` / `max` nullable; `distinct` a list of the column's kind. Branches and list items must
  agree (two numeric kinds read as `Decimal` when either is, else `Float`); a path that doesn't
  resolve, reads through a to-many relation or names rows, a binding, and an aggregate over a
  non-list are refused.
- **`valueClockUnit(expression)`**: `clockUnit` over every condition an expression holds.
- **`describeValue(expression, lens)`**: its type, the dotted paths it reads (a relation's rows
  under the relation), its clock unit and every issue, without throwing.
- **`validateValue` / `assertValidValue`**: the shape check, each condition it holds checked by
  `validateRule`.
- Types: `ValueExpression`, `BareLiteral`, `AggregateValue`, `IfThenElseValue`, `ListValue`, `ValueAggregateMode`,
  `ValueType`, `ValueDescription`. The aggregate rule and the aggregate value share one item
  selection in `check.ts`.

## 3.18.0 — listFields

- **`listFields(rule)`**: the paths a rule reads from the row it is checked on, sorted — each
  leaf's `field` and each value-side `{ path }`. A relation node (`arrayOperator`, `aggregate`)
  contributes its own field and not its inner rule, which reads the related rows. Built on the one
  structural walk; for a caller that loads what a rule reads before checking it (permissions'
  hydrator).

## 3.17.0 — one engine interaction point

- **`registerEngineGlobals(namespace, defaults)`**: a library built on the engine (permissions,
  transitions, rules-builder) registers its own namespace of settings in `engineGlobals`, and adds
  its paths to `EngineGlobalValues` by module augmentation — now an `interface`. Defaults go in
  under any value already set; the same defaults again are a no-op, different ones throw, as do a
  dotted namespace and json-rules' own roots.
- **One store per process.** The store and the registry live on `globalThis` under
  `Symbol.for('@inixiative/json-rules/engineGlobals@3')`, so a second installed copy, or the CJS
  and ESM builds side by side, no longer hold separate settings.
- **`reset()`** restores every registered namespace's defaults with the engine's.
- **`with()`** takes flat paths (`{ 'sql.dialect': 'mysql' }`) as well as the nested shape.

## 3.16.0 — toLensWhereSql reads a to-many relation through the caller's join

- **`toLensWhereSql(lens, { columns, toMany: 'join' })`**: the root's `where` reads a to-many
  relation on the row the caller's LEFT JOIN brings, not an `EXISTS` subquery — for a caller that
  can't run a correlated subquery (an Omni topic rebuilds one as its own query). The option only
  switches what the predicate reads: the caller joins each to-many relation the root's `where` reads
  (a relation the lens declares), ON the map's `relationKeys` AND `relations[path]` AND the related
  model's `mapDefaults` entry, and `tables` is not read. A join the `where` does not read only fans
  the rows out (count distinct); a read of a relation the caller did not join fails loudly (a
  missing column). `notEmpty` is the first key column `IS NOT NULL` (a matched row's key is
  never NULL, an unmatched row is all NULL); `any(cond)` is `(<key> IS NOT NULL AND cond)`, `cond`
  on the joined columns and free to hold on a missing value. `toMany: 'subquery'`, the default, is
  unchanged.
- Join mode refuses, each naming what to write instead: `empty`, `none` and `all`, which can hold
  with no rows and take an anti-join; the counts; `exists` / `notExists` on the relation and a field
  read through it (a to-many relation keeps the one `arrayOperator` spelling); a to-many relation
  read by a relation path's `where` (it sits in that relation's ON, ahead of the joins below) or by
  a model default (one predicate for every path, joined only where the lens shows it); a relation
  read inside a joined `any`; two `any` rules on one joined relation, which would need one
  joined row to meet both where `check()` lets each find its own; and a joined relation whose model
  has a default `where` that a second alias in the root's `where` needs too — a to-many
  self-relation, or two joined relations that reach one model — since `mapDefaults` holds one
  predicate per model, on one alias. `exists` / `notExists` on the relation names `notEmpty` for a
  row and `toMany: 'subquery'` for no rows, not `empty`, which join mode refuses.
- **The layer guard.** The ON carries every clamp on a joined relation, from every layer, while
  `check()` reads a `where` through the layers above its own. A root `where` whose joined relation
  has a clamp (its path `where` or its model's default) in the same layer or a later one throws,
  naming the path and both layers; one layer up, the ON is exactly what `check()` reads.
- **`any(cond)` hides rows.** The joined rows that fail `cond` are gone from the rest of the query,
  which `check()` doesn't do; where you can, write the condition as the relation's `where` and read
  `notEmpty`. A joined to-many relation fans the parent rows out: count distinct.
- Operator catalog: every `ARRAY_OPERATOR_CATALOG` entry declares `holdsOnNoRows` (`all`, `none`,
  `empty` and the counts, at a count of 0), checked against `check()` by the integrity test;
  `HOLDS_ON_NO_ROWS_OPERATORS` is derived from it, beside `HOLDS_ON_ABSENT_OPERATORS` and apart from
  it (`notEmpty` is a field operator too). `validateRule({ positive: true })` is unchanged.
- `toWhereSql` names the spelling for a to-many relation read as a field
  (`{ field, arrayOperator: 'notEmpty' }`) instead of "the list".
- `test/whereSql.mysql.test.ts` / `test/whereSql.postgres.test.ts`: the join cases run `SELECT
  DISTINCT … LEFT JOIN … ON <key> AND <relations[path]> AND <model default> WHERE <root>` on mysqld
  and PGlite and match `projectRows` — a live regular row, prospect only, regular and prospect,
  an ended regular row, a soft-deleted row and no rows, the relation's clamps a layer above the root's
  `where`.

## 3.15.1 — every date comparison is held to the clock floor

- **`clock.finestUnit` has no exemptions**: an offset finer than the floor fails on a row-to-row
  compare (`{ path: 'createdAt', offset: { value: { ahead: { minutes: 10 } } } }`) and on an
  absolute date too, not only on a relative one. `clockUnit` still returns null for a rule that
  reads no clock, and throws on any finer unit the rule names.

## 3.15.0 — the clock floor holds on every rail; engineGlobals typed per path

- **`clock.finestUnit` is checked on the rule as written**, where each rail first reads the
  comparison, not after its amounts resolve: an amount read from the row or a binding
  (`{ ago: { minutes: { path: 'n' } } }`) now fails on `toSql` / `toLensWhereSql` too, and on
  every row, a null amount included. A bound whole expression is held to the floor once bound.
- **An offset on a clock-relative value counts**: `{ ago: { days: 1 } }` offset by
  `{ ago: { minutes: 5 } }` fails under `'hour'`, and `clockUnit` reads the offset's unit. A
  comparison that reads no clock (an absolute date, a column compare) is still never refused.
- **`clock.finestUnit` takes a unit singular or plural** (`'hours'` reads as `'hour'`); any other
  value throws when a rule reads the clock instead of switching the floor off.
- **`engineGlobals.set` / `get` are typed per path**: `EngineGlobalPath` and `EngineGlobalValues`
  are exported, and so is `RelativeUnit`. A path outside the list, or a value its path doesn't
  take, no longer typechecks.
- `validateRule` reports `clock_unit_below_floor` once per comparison, at the rule's path.

## 3.14.0 — a rule finer than clock.finestUnit fails

- **`engineGlobals` `clock.finestUnit`** is now the finest clock unit a rule may read, not a unit
  `clockUnit` chops to: a rule whose relative date names a finer unit fails to evaluate. `check`,
  `toPrisma` and `toSql` throw, `validateRule` reports `clock_unit_below_floor` at the date
  expression, and `clockUnit` throws. Column-compare offsets read no clock and are unaffected.

# Changelog

## 3.13.0 — clockUnit: what clock a rule reads

- **`clockUnit(rule)`** returns the finest clock unit a rule's answer can change by while its
  data stays the same: the smallest unit any relative date in the tree names, at any depth
  (`all` / `any`, `if` / `then` / `else`, a relation's `condition` and `filter`, both ends of a
  range). `{ ago: { hours: 2 } }` reads `hour`, `{ this: 'week' }` and `{ next: 'isoWeek' }` read
  `week`, `{ start: { this: 'month' } }` reads `month`. It is `null` for a rule that reads no clock:
  absolute dates, column compares and their offsets, `dayIn`. A store of rules can re-evaluate each
  one on its tick without walking the tree itself.
- **`engineGlobals` `clock.finestUnit`** (default `'second'`): the floor `clockUnit` reports at. A
  finer unit reads as the floor, with no rounding, so a caller whose finest tick is an hour sets
  `'hour'` once at boot instead of mapping the result itself.
- **`CLOCK_UNITS`** (`second` … `year`, finest first) and the `ClockUnit` type are exported. The
  operator catalog owns which clock unit each relative and period unit moves by.

## 3.12.2 — a count of one or zero compiles as presence

- **`toPrisma`** compiles `atLeast 1` as `any` and `atMost 0` / `exactly 0` as `none`: a relation
  filter (`some` / `none`, an `EXISTS`), not a `groupBy` step whose matching parent ids
  `executePrismaPlan` inlines into the WHERE as `id IN (...)`. That list grew with the table: a few
  such rules in one query passed MySQL's 65,535 placeholders for a tenant with 9k users. Results are
  unchanged; `check()` already read them this way.
- `countPresenceOperator` / `countsInAStep` (operator catalog) are the one definition: the
  validator and the lens's clamp refusal use them too, so a column comparison inside `atLeast 1`
  is supported on every rail that compiles it. A boolean `condition` keeps the count.

## 3.12.0 — projectRows reads a Decimal column as a number

- **`projectRows`** converts the value of every column the map declares `Decimal` to a number: a
  Decimal.js-like object (Prisma's `Decimal`, anything with `toNumber()`) or a numeric string, and a
  list column element by element. Projected rows stay plain JSON, and `check()` compares the value
  as the number it is, so a caller no longer converts a fetched row's Decimals before checking it.
  A non-numeric value and every other column pass through as they are.

## 3.11.0 — absent: 'unknown', positive rules

- **`check(rule, row, { absent: 'unknown' })`** reads a value the row doesn't carry as unknown,
  not null: `null === null`, and `undefined` is not null. Every operator fails on an unknown field
  or compared `path` (`equals null` and `in [null]` included), except `isEmpty`, `notExists` and
  the negations, which hold on a missing value as before. The default stays `'null'`, as the
  compiled rails read a column. `@inixiative/permissions` checks a grant against a pseudo record
  this way, so a writer's rule passes only on what the requested `where` pins.
- **`validateRule(rule, { positive: true })`** refuses every shape that can hold on a missing
  value: `if`/`then`/`else`, array and aggregate rules, the negations, `isEmpty` and `notExists`.
  A rule that means "no value" says `equals null`. Permission rules and entitlement `where`s are
  validated this way.

## 3.10.0 — prefixConditionFields is public

- **`prefixConditionFields(condition, prefix, { paths? })`** re-roots a condition onto a related
  record: a parent's `where` read from its child (`name = X` on a space becomes `space.name = X` on
  the space's integration). With `paths: true` a plain record `path` moves too (`path:
  'defaultProvider'` becomes `path: 'space.defaultProvider'`), for a condition whose root becomes the
  child; without it a `path` is refused, as narrowRule needs. A scope ref (`$.`, `$$.`) and a
  relation node that reads the row being re-rooted are always refused, never guessed. It was
  internal to `narrowRule`; `@inixiative/permissions` uses it to carry a writer's contributing
  filters down to a child when granting.

## 3.9.0 — toWhereSql / toLensWhereSql: an array rule on a to-many relation as EXISTS

- **`toWhereSql`** writes `any`, `all`, `none`, `empty` and `notEmpty` on a to-many relation of the
  model as one subquery on the relation's table: `any` / `notEmpty` `EXISTS`, `none` / `empty`
  `NOT EXISTS`, `all` `NOT EXISTS` of a row whose condition `IS NOT TRUE` (a NULL result fails, as
  in `check()`). The row and its related rows are keyed by the map's `relationKeys` (a composite
  key ANDs every pair); the condition compiles with the same operators and NULL rules, and a
  to-many relation of the related rows nests. A new option, **`tables`**, maps a to-many
  relation's path to the caller's table (`{ affiliations: 'ShopperAffiliation AS a' }`); its
  columns read `'<relation>.<field>'`. Still refused: `atLeast` / `atMost` / `exactly`, windows, a
  fieldless array rule, and a relation behind another one (`profile.affiliations`).
  `WHERE_SQL_ARRAY_OPERATORS` lists the five, and the refusal message names them.
- **`toLensWhereSql`** takes `tables` too. The subquery carries the relation's clamps (its path
  `where` and the related model's default), which have no join to sit on: those of the layers
  above the layer that wrote the `where`, as `check()` reads it, never its own layer's or a later
  one's. They are still reported at their own path and model. `VisitEffect.pathWheres` /
  `modelWheres` now hold `{ where, layer }`. An array rule on a relation the lens hides throws, and its
  condition's fields are checked from the relation. A model default compiles to one predicate, so
  it throws when a to-many relation it reads carries different clamps on two paths to its model.
- `test/whereSql.mysql.test.ts` / `test/whereSql.postgres.test.ts`: a `ShopperAffiliation` table
  (no rows, an ended regular row, prospect-only, regular and prospect, a soft-deleted row, a NULL
  affiliation) under the same matrix and under lenses, `check()` (`projectRows`) against the
  executed SQL on mysqld and PGlite: a clamp a layer above the `where` (the row is invisible to
  it), in the same layer (visible), and a layer below a `none` (it adds no parent).

## 3.7.0 — toWhereSql / toLensWhereSql: a lens's row filters as SQL predicates

- **`SqlDialect`** (`postgres`, `mysql`) and the engine global **`sql.dialect`**, default
  `postgres`: the dialect the functions below write. `toSql` still writes PostgreSQL only.
- **`toWhereSql(condition, { columns, map, mapName?, model })`** writes `equals`, `notEquals`,
  `in`, `notIn`, `exists` and `notExists` inside `all` / `any` as a predicate in `sql.dialect`:
  values inline (`'` doubled; `\` too on MySQL), every field read from the caller's `columns` map
  (a missing path throws), no joins, negations keeping NULL rows. The map is required: it types
  each value by its column, refuses an undeclared path, anything Json (a stored JSON null is not a
  SQL NULL) and a date or list *value*; a date's or list's existence compiles (`deletedAt
  notExists` is a lens's soft-delete `where`). A rule with no value throws, as on every rail,
  instead of writing a NULL test. Everything else throws, naming
  it.
- **`toLensWhereSql(lens, { columns })`** returns the lens's `where`s where the lens wrote them:
  `{ root, relations: { [path] }, mapDefaults: { [map]: { models: { [model] } } } }`. A model
  default compiles once however many paths reach its model and reads `columns['<Model>.<field>']`;
  a path `where` reads them by its path. Each is the `where` as its layer wrote it: a parent's
  clamp on a hop is reported at that hop's path, never inside a later layer's clause.
  `VisitEffect.pathWheres` / `modelWheres` (the lens policy) hold them that way, beside the
  narrowed `whereClauses`. A where that reads through a relation the lens hides is refused: its
  hop's clamps have no path to report at, and `check()` still carries them.
- A value that does not fit its column's kind (`score = TRUE`, `affiliation = 1`, `name = 0`) is
  refused through `leafFitViolations`, as `validateNarrowing` checks it: MySQL would cast it and
  match rows `check()` never does. An undeclared path is refused for the same reason.
- `test/whereSql.mysql.test.ts` / `test/whereSql.postgres.test.ts`: the same matrix, differential
  against a real `mysqld` (`mysql-memory-server`, a dev dependency; CI caches the binary through
  `lib-ci`'s new `cache-path` / `cache-key` inputs) and against PGlite.

## 3.6.0 — the condition shapes and their keys are public

- **`ConditionShape`** is now a const object like `ValueShape` (`all`, `any`, `if`, `field`,
  `aggregate`, `array`, `date`), the names `conditionShape` already classified nodes by.
- **`getConditionShapeKeys(shape)`** returns `{ required, optional }`: the keys a node of that shape
  must have and the keys it may. Each list is checked against its rule type at compile time, so a
  key added to a type can't be left out. With `getOperatorsForKind` and `getValueShape`, a caller can
  publish the whole grammar without restating it. `test/conditionShape.keys.test.ts`.

## 3.5.4 — SourceOptionOrder is a named constant

- **`SourceOptionOrder`** is now a const object like `Operator`, so the choices read at the call
  site: `SourceOptionOrder.value` (sorted by value, the default) and `SourceOptionOrder.query` (the
  order the query returned its rows in). 3.5.3's `'rows'` is renamed `'query'`; nothing consumed it.

## 3.5.3 — materializeSourceQuery keeps the query's row order on request

- **`materializeSourceQuery(query, rows, { order: 'rows' })`** returns options in the order each
  value first appears in the rows, deduped as before, instead of sorted by value. A caller whose
  query ranks its rows — most-held first, most recent first — keeps that ranking without
  rebuilding it from a side map. The default (`'value'`) is unchanged. The ranking stays in the
  query: nothing is counted here, so no caller has to fetch every row to get an order.
  `SourceOptionOrder` is exported. `test/sources.rowOrder.test.ts`.

## 3.5.2 — compose compiled WHEREs: andWhere / orWhere exported

- **`andWhere`, `orWhere`, `matchAll`, `matchNothing` are public.** A consumer that ANDs a compiled
  WHERE with its own filters (a scope, an eligibility floor, a clamp) wrote `AND: [floor, where]`,
  and when the rule compiled to `false` the `{ OR: [] }` match-nothing sat as an AND arm — which
  Prisma drops, so the AND matched every row (measured on Prisma 7 + Postgres in the rails, and on
  Prisma 6 + MySQL, where a request whose top priorities match no one listed the whole eligible
  pool). The compiler never nests a constant itself; consumers now compose with
  the same fold. `test/rails.compose.test.ts`.
- The `logical.ts` note no longer says `{ OR: [] }` composes everywhere: it holds at the top level,
  as an OR arm, under NOT and in a relation filter, not as an AND arm.

## 3.5.1 — review fixes: bridged fetches, to-many paths, JSON re-checks; clampLens

Fail-closed and doc findings from the 3.5.0 adversarial review, and one lens-layer op the
consumers each kept a copy of.

- **`clampLens(lens, clamps)`** (and `LensClamps`): the lens with clamps ANDed into
  its first narrowing over the base lens (one is added over a bare lens) — a `root` where, and
  per-map model-default wheres and source wheres (a source's `where` ANDs; its `label` /
  `groupBy` win and a source clamp on a field with none adds it; a bare `Condition` entry reads as
  its `where`, as the engine reads it). Only the
  first layer's clamps read the whole schema, so a clamp on something a later layer hides goes
  there. Later layers are returned as they were. Replaces the `intoFirstLayer` copies in template
  (`@template/db/lens`: email registry slot clamps, `scopeEmailLens`), Kingdom and Tribe (their
  ports), and in notification audience resolution.

- **`toLensSelect` selects a bridged source's local reads.** It skipped every column a source across
  a bridge reads, so `materializeSources` over its rows plus the far side threw `UsageError: lacks
  'age'` for `any: [age > 35, crm:Profile.tier = gold]` when the lens hides `age`. It now selects
  what the source reads on this side, hidden or not, and each crossed bridge's local `on` key, as
  fetch-only columns: `projectRows(…, { keepClampColumns: true })` keeps them and a viewer's
  projection drops them.
- **A `label` or `groupBy` across a to-many relation (local or bridged) is refused by every
  posture.** `validateNarrowing` reported it (`invalid_source`), but `toSourceQueries` and
  `materializeSources` still ran and returned unlabeled or ungrouped options. One check
  (`toOnePathError`) now serves validation and the source plans, so the postures throw the same
  `LensRefusal` (`invalid_source`) and `validateNarrowing` is ok exactly when none refuses. The
  plans' separate unresolvable-hop and to-many-clamp refusals fold into it.
- **A re-check reading into a Json column selects the column whole.** `toSourceQueries` emitted a
  nested `select` into the Json column (`meta: { select: { a: … } }`), which the typed Prisma
  client rejects. It selects `meta: true`; flat SQL rows hold that column, so the SQL query is no
  longer refused for it. A read through a relation still is, and the message says why per read
  (through a relation, or not a column of the model).
- **`SourcePrismaQuery.steps` is present whenever the where needs `executePrismaPlan`**: a count
  step, as before, or a column reference (`{ __field }`) to resolve. A column-reference source used to
  ship an unresolved where that Prisma rejects.
- **A count operator across a bridge says so**: "'crm:Event' crosses a bridge: count operators
  aren't supported across a bridge", not "is not a relation … Count operators require a relation
  field".
- **`validateRule` requires a count operator's `condition` and `count` on every target.** It
  required them only for `check`, so `{ field: 'posts', arrayOperator: 'atLeast', count: 2 }`
  validated for `toPrisma` (and a lens source holding it passed `validateNarrowing`) while the
  compile, like `check`, refuses it. Now `missing_condition` / `missing_count` on every target, so
  `validateNarrowing` and `toSourceQueries` agree.
- README: both source-query snippets destructure `query.prisma` and run `steps` through
  `executePrismaPlan` (the bridge snippet called `prisma[query.model].findMany(query.prisma)`,
  which Prisma rejects); a test runs that shape against the rails harness. `orderRecords` notes
  that strings sort in JavaScript code-unit order, which can differ from a database collation.

## 3.5.0 — grant → clamp

A lens `where` only ever narrows: a row is hidden unless it holds. "Grant" read as permission
given, so the concept is now a **clamp**. The `where` key is unchanged. A hard cut, no aliases.

- **`keepClampColumns`** replaces `keepGrantColumns` (`ProjectRowsOptions`, `projectRows`).
- **`LensRefusal.code` `unsupported_clamp`** replaces `unsupported_grant`.
- **Messages** say clamp: "a later layer's clamp reads what its parent does not show", "the scope
  ref … climbs out of the clamp", "cannot re-root a relation clamp …", "cannot enforce the clamp
  on to-many relation …", "the clamps above can't be carried down to it", and the rest.
- Docs (README, LENS, VERBS, TIMEZONE), JSDoc, internal names and tests follow.

## 3.4.2 — orderRecords

- **`orderRecords(items, orderBy)`**: records sorted by an `OrderBy` exactly as a window orders them
  on every rail — each key in turn, own-property path reads, `dir` order, NULL or absent last in
  either direction, ties in input order; a new array. The comparator windows already used, now
  public so callers don't keep a second copy. First consumer: agent-session capacity routing
  (ordering candidates by priority and utilization).

## 3.4.1 — sources across a bridge over-fetch and re-check

"When you're doing an in-memory check, you have to overfetch. You shouldn't be pre-filtering
because that way the rules break." (Aron, 2026-10-08)

- **`toSourceQueries` returns a real query for a source across a bridge** (its where, a grant
  carried across one, its label or an axis). What reads across the bridge compiles to TRUE, so the
  query's rows are a superset of the options, and the query carries **`recheck`**: the conjuncts of
  `composedWhere` that read across a bridge (`true` when only the label or an axis does). If
  `recheck` is present the rows are candidates, not options; a source that reads no bridge has no
  `recheck` and is unchanged. The query selects local columns only — the value, local label and
  axes, the local columns `recheck` reads and each bridge's local `on` key — and drops `distinct`.
- **`SourceQuery.prisma` is non-null again** (3.4.0 made it `SourcePrismaQuery | null`): `prisma`
  and `sql` are always present. A type change back, no compatibility path.
- **`materializeSourceQuery(query, rows, { lens, … })` applies `recheck`.** It takes the lens and
  the clock/bindings (`CheckOptions`); for a query with `recheck` it requires the far side on each
  candidate under its bridge field (missing, partial, or a list where the bridge names one row →
  `UsageError`, as `materializeSources` reports it), keeps the candidates the re-check holds, and
  reads a bridged label or axis from the far side in either row shape. No `lens` → `UsageError`.
- **A source past a bridge** is queried against its own model; the grants above it are carried
  back across the bridge through the far model's bridge field and land in its `recheck`.
- **`materializeSources` refuses every pointer** (`from: 'mapDefaults'`), a bridged one included —
  it has a query now. Path sources across a bridge still materialize from root rows holding the
  far side.

## 3.4.0 — relations are fields, off by default; `context` removed

Breaking, with no compatibility path (no users).

### Relations

Before, the gate resolved visibility per model: with `root: { picks: ['id', 'org'] }` a rule on
`org.parent.name` passed because Org's fields were visible — a lens that showed one relation handed
a rule the whole map, back and forth. The fetch opened such a relation "shallow", and 3.2's `rules`
option opened whatever re-checked rules read. Now relations are fields, off by default, and every
posture — the gate, `walkLensPath`, `readLensValue`, the projections, the sources, the fetch —
reads one exposure from `src/lens/policy.ts`.

- **Off until turned on.** A bare lens reads its anchor's columns only. The first narrowing over
  the base lens turns a relation on through the relation object — along the path
  (`root.relations.org`) or at the model default (`mapDefaults…models.Org.relations.users`, which
  `ModelDefaultNarrowing` now takes, nested relation objects included). A relation that is off is
  `hidden`: `walkLensPath` / `readLensValue` say so, the gate refuses with `not_in_lens`, `{ lens }`
  compiles throw, and `projectLens` / `toLensSelect` / `projectRows` leave it out.
- **Later layers narrow.** exposed₁ = layer 1 turns it on ∧ ¬ layer 1 hides it; exposedₖ =
  exposedₖ₋₁ ∧ ¬ layer k hides it. A later layer hides a relation with `omits`, or restates one its
  parent shows to narrow that hop (a restatement hides nothing else); naming one its parent doesn't
  show is `not_visible`.
- **`picks` names columns only.** A relation in `picks` is `wrong_kind`; `omits` may name a
  relation beside `picks`.
- **The model defaults grow a tree.** From the anchor and every path spelled under
  `root.relations`, model-default turn-ons are followed breadth-first, each model at most once — at
  its nearest reach, ties to the earlier parent and then field order — never one already on the
  spelled path. Anything else is spelled. Every posture walks the same tree (exact agreement, at
  most spelled nodes × models visits).
- **Grants.** The first narrowing's `where`s and source eligibility `where`s may read any relation
  on the schema; a later layer's only what its parent shows (a delegate can't probe what it can't
  see) — `validateNarrowing` reports it and every runtime posture throws rather than apply it. A
  bare value `path` reads the root row, so only `root.where` may hold one; in a relation grant, a
  model default or a source's eligibility `where` it is `invalid_value_source` and a runtime throw.
  A grant reads its own row: a scope ref that climbs out of it (`$$.` at its top) is
  `scope_out_of_bounds` and a runtime throw.
  One check decides a later layer's grant — the gate over its parent's surface, relations and
  columns — and `validateNarrowing` and every posture make it at the same visits: the ones the
  grant applies at, including those a layer-1 grant or source crosses off the shown tree. A grant
  narrowRule can't re-root under a to-one hop is refused by `validateNarrowing` and by
  `validateRuleInLens` (with narrowRule's message), as the compile would.
  `validateNarrowing` runs the postures the runtime runs — the projection by path and by model,
  `lensVisit` at every shown path, the source plans, the fetch select, and a rule reaching each
  shown visit narrowed — and reports each refusal they raise as an issue, so `ok` holds exactly
  when no posture refuses. Nothing compiles there, so an unbound lens validates as its bound
  runtime runs. Every refusal a posture raises is a `LensRefusal` — narrowRule's, the source
  planner's (a label or axis hop it can't guard, an empty `sources: {}`), the fetch select's — and
  the validators report it as an issue and never throw on a well-formed lens or rule; the runtime
  postures throw it.
- **The fetch's root.** A root that shows no column is selected by its `id`, hidden or not (a
  viewer's projection drops it), since Prisma can't select nothing.
- **`lensVisit(lens, relationPath)`** (new; first consumer: rules-builder 0.30): one visit as
  `projectLens` by path gives it, resolved on demand without enumerating; `null` when the path
  isn't shown. `projectLens` by path keeps a map's declared option labels and groups.
- **Sources.** A dotted `label` / `groupBy` crosses only relations shown at each visit it is
  projected (else `invalid_source`, and the projection drops it); a source keyed on a relation, or
  a bare `label` naming one, is `wrong_kind`. A source `where` is narrowed under the whole lens as
  `narrowRule` narrows a rule — each relation it crosses carries its grants, inside an array
  condition and on every hop and terminal relation of a dotted path — so an option never comes
  through a row the lens hides (before, a grant on a relation read inside the source's array
  condition, or on the relation a path ends on, was not applied). A source's label and axes read
  what every layer but the one declaring them shows, the chain kept whole (before, dropping the
  declaring layer from the chain lost the first narrowing's turn-ons when it was the one).
  `toSourceQueries`' SQL selects from the model's `dbName`, as its joins do. A source whose query
  holds a window toPrisma can't compile — its own `where`'s or a grant carried into it — is refused
  by its shape (a `LensRefusal`, which `validateNarrowing` reports), by both materializers.
  The source pipeline is one set on every rail: `toLensSelect` fetches what each projected source
  reads (value, label, axes, and its condition's columns and relations — the inverse relations
  that carry the grants above included), `projectRows(…, { keepGrantColumns: true })` keeps them,
  and `materializeSources` checks the condition the option query compiles (the visit's own grants
  included), so fetched rows offer what the database does. A path source is linked down its path
  through each declared inverse even where no grant sits above, so its query offers only rows
  reached down the path. `toSourceQueries(lens, options?)` takes the clock. A source where across
  a bridge has no query (`prisma: null`, `sql.error`) rather than one folded to `TRUE`. Every rail
  labels a value by its least label and orders ties by value. What toPrisma can't compile in a
  to-many relation's grant (the fetch select) or a source's condition is read by `validateRule`
  (toPrisma, with the map) — which now also reports a case-insensitive list comparison and a
  count or aggregate over a relation that can't carry a group step — and refused as a
  `LensRefusal`. A relation node re-roots under a to-one hop by its field (`users any …` on an Org
  is `org.users any …` on its User), so a path going to-one then to-many ("users in my org")
  carries its link and grants; one whose inner ref climbs to the re-rooted row is refused, never
  an empty list. The fetch reads a source below its visit only — the fetched tree is the path's
  link, so `materializeSources` walks it, each level's grants met, and checks the source's
  condition at its visit. `materializeSources` throws on rows missing a key its sources or the
  grants on their paths read (a viewer's projection), and materializes a source across a bridge
  (a bridged pointer included) from caller-supplied rows holding the far side; `toSourceQueries`
  routes a bridged where, label or axis to it (`prisma: null`). A compile of a lens's own grant or
  source that fails on a literal is a `LensRefusal`; a missing clock or unbound bind stays the caller's
  usage error. `validateRule` (toPrisma) also reports a case-insensitive comparison on
  Json, a list literal holding null, and an element condition over an array column, and accepts a
  case-insensitive set of members on a list column. Errors say whose input went wrong:
  `UsageError` (a missing or invalid `now`, an invalid time zone, a bind never bound) and
  `LensRefusal` (with a `code`) are exported, each with its `name`. A rail that can't hold the
  lens's grants on a rule refuses it (`LensRefusal`, code `unsupported_target`) rather than throw a
  plain Error. `materializeSources` requires every key a read walks — through relations and list
  elements to the column — and each relation as one row or a list, as the map declares it. A
  grant a source's path can't carry down (no inverse declared) is a `LensRefusal`; a path across a
  bridge is routed to caller rows. A to-one row that is null while its key is set (a viewer's projection hid
  it), or a relation missing or misshapen on a source's own path, is a `UsageError` too, as are a
  row path given as the time zone, a lens passed with `map` / `mapName` / `model`, and a model
  source handed to `materializeSources`.
- **Fetch.** `toLensSelect` / `projectRows` open exactly what is turned on, plus the columns grants
  read. The `rules` option and the shallow fetch are removed. A to-many relation's grant the select
  can't carry as its `where` — a count or an aggregate (a counting step), or a window toPrisma has
  no form for — is refused before anything compiles. A relation that shows no column is
  selected by its key alone (the join key, else `id`, hidden or not), never another column; a model
  with no key is not fetched, and presence on it can't be re-checked from fetched rows.

### `context` removed

`check(rule, data, { context })` (since the first commit) read a bare `path` from a second object, and 3.0 made
the compilers read it from `options.context` — a second caller-value channel beside binds, which
`narrowRule` read as a column. It is gone from `CheckOptions`, `ToPrismaOptions` and
`ToSqlOptions`.

- **Caller values are binds:** `{ bind }`, `check(…, { bindings })`, `bindRule` before compiling.
  `timeZone` is a string or a `{ bind }`.
- **A bare `path` is a root-row column on every rail,** gated and narrowed like a field:
  `check()` reads the root row; `toSql` compiles a column (equality, ordered); `toPrisma` compiles a
  Prisma field reference (`{ __field }`, resolved by `executePrismaPlan` to
  `prisma.<model>.fields.<column>`) between two columns of the same model at the same visit (a bare
  path at the root, `$.` in a relation filter), of exactly the same type, with `equals` /
  `notEquals` / `lessThan(Equals)` / `greaterThan(Equals)` and no offset — NULL rows as
  `IS [NOT] DISTINCT FROM`. Anything else throws, and `validateRule(rule, { target: 'toPrisma',
  map, model })` / `describeRule` report it first. A substring, pattern or set operator against a
  column throws on both compilers (save a list column's membership on SQL), and `validateRule` /
  `describeRule` say so. A negated comparison (`if`, `all`) compiles to its
  complement with NULL arms. An enum column compares only with an enum column of its own type, by
  equality (natively on SQL); ordered and enum-to-text comparisons are refused, and a list column compares with no column. Inside a counting step (a count or relation aggregate condition) a
  column comparison has no Prisma form and throws.
- **The plan's references are unforgeable.** Each step records where its own `{ __step }` /
  `{ __field }` references sit (`refs`), and `executePrismaPlan` resolves only those locations; a
  rule value holding a `__step` / `__field` key is refused at compile.

Migration: turn on every relation you cross with `relations` (path or mapDefaults) on the first
narrowing; remove relation names from `picks`; drop `rules` from `toLensSelect` / `projectRows`;
pass caller values as binds, not `context`.

## 3.3.1 — browser bundles, own-property reads, CJS types

- **No top-level `node:module` import.** `toPrisma`'s Prisma `AnyNull` lookup imported
  `createRequire` from `node:module` at the top of the bundle, which broke every browser bundle
  that reaches json-rules (Vite: "Module 'module' has been externalized for browser
  compatibility"). The loader now comes lazily from `process.getBuiltinModule('module')` (Node
  ≥20.16, Bun), with the CJS build's `require` as before; on the server a Json null check still
  uses the installed `@prisma/client`'s `AnyNull`. `engineGlobals.set('prismaOptions.anyNull', …)`
  still overrides it.
- **Path reads are own-property only.** A path step read inherited non-function values (a class
  getter), contradicting the own-property ruling and `readLensValue`'s contract. It now reads own
  properties only — an array's index and `length` and a string's `length` included — so `check()`
  and `readLensValue` agree inside Json. A getter on a class instance (in a row or in `context`)
  reads `undefined`; pass plain data.
- **CJS consumers get CJS types.** `exports["."].require` now resolves `dist/index.d.cts`
  (`node16` from CJS was "Masquerading as ESM").
- **Docs:** the `{ lens }` compile example no longer claims it equals
  `toPrisma(narrowRule(rule, narrowing), …)` — on the compile rails a bare value `path` is read
  as the caller's `context`.
- **Tooling:** `prepare` installs lefthook only inside a git checkout.

## 3.3.0 — read a value through a lens

- **`readLensValue(lens, row, path, options?)`**: one value off a row as the lens shows it. The
  path is gated by the walk `validateRuleInLens` uses (hidden / missing / past a column refused);
  each row on the way, the root included, is checked against its visit's grants, so a row a grant
  hides reads `null`; only own properties are read, into Json too; a path ending on a relation or
  crossing a list is refused. First consumer: template's email interpolation, which read token
  values with lodash `get` over rows `projectRows` had cut.

## 3.2.0 — compile and fetch under a lens

Additive. Each function replaces code template wrote around the lens.

- **`getLensRoot(lensOrNarrowing): Lens`**: the base lens of a narrowing chain (a lens is its own),
  throwing on a cyclic chain. It is the internal `getRoot`, now public. Replaces template's
  `rootLens` and its repeated `'parent' in lens ? rootLens(lens) : lens`.
- **`toPrisma` / `toSql` take `{ lens }`**: the rule is gated by the lens (`validateRuleInLens`; a
  rule it refuses throws, so `{ lens }` can't compile a read of a hidden column; a bare value
  `path` is the caller's `context` on these rails, not a column, and isn't resolved through it) and compiles
  narrowed by it (`narrowRule`), against the base lens's maps, `mapName` and `model`. Passing `lens` with `map` / `mapName` /
  `model` throws. Replaces the `toPrisma(narrowRule(rule, lens), { map: root, mapName, model })`
  call sites in template (`compileSegmentWhere`, `resolveUsers`, `validateRuleForLens`).
- **`bindLens` keeps its input's type**: `bindLens<T extends Lens | LensNarrowing>(lens: T, …): T`,
  so template's `bindLens(…) as LensNarrowing` casts go.
- **`toLensSelect(lensOrNarrowing, options?)`**: Prisma `findMany` select args for the rows a lens
  shows. It selects each projected path's visible columns, the relations its declared paths open
  (a visible relation off them brings its visible columns), and every column a `where` on the way
  reads. A to-many relation carries its visit's grants, compiled, as its `where`, so related rows
  come pre-narrowed, unless a grant reads that list (a grant reads it whole, as the database does).
  `rules` opens each relation the given rules read past the declared paths as a declared one, so a
  re-check of those rules has every row and column it reads, grants applied. A to-one relation can't take a `where` in Prisma; `projectRows` drops the
  rows its grant hides. A relation that shows no column is fetched whole; bridges are skipped. A
  relation grant that needs a counting step throws. `options` carries the clock (and context) for
  the grants' compile. Replaces template's `includeFromLens`.
- **`projectRows(lensOrNarrowing, rows, { keepGrantColumns?, rules?, ...checkOptions })`**: rows cut to
  what a lens shows, recursively. Hidden columns and relations are removed, and every row a
  visit's `where` hides is gone: a root or list row is dropped, a to-one row is null.
  `keepGrantColumns` keeps the exact columns those `where`s read, and a hidden to-one row, or a hidden row of a list a grant reads, as those
  columns alone instead of `null`, so a later `check(narrowRule(rule, lens), row)` re-tests the
  grants as the database does (a negation or `notExists` through it doesn't admit it). That output
  carries hidden values — for re-checks, never for a viewer. It takes `toLensSelect`'s `rules`, for
  the rules it will be re-checked with. Replaces template's `prune`; with
  `toLensSelect` and `toPrisma(true, { lens })`, `fetchLens` becomes three calls.

- **`exists` / `notExists` on a required column compile on Prisma.** They read `{ not: null }` /
  `{ equals: null }`, which Prisma rejects on a required column; a required column is null only
  where the row it sits on is missing, so they now ask that (`{ is: {} }` on the path above, or
  always / never at the root).

- **A null read from a source, on Prisma:** `equals` / `notEquals` against an unbound optional bind
  or a path reading null on a required column, an aggregate threshold with no operand (it matches
  nothing, as `check()` says), and a negated date range missing an end now agree with `check()`.
- **SQL reads a non-array Json value as an empty array for `empty` / `notEmpty`**, as it already
  did for an aggregate (it read it as non-empty).
- `check()`'s failure text prints a RegExp pattern as written (it printed `{}`).
- **A narrowing is what has a `parent`.** A narrowing carrying a stray `model` (e.g. spread from a
  row) was read as the base lens, dropping every layer above it; one carrying `model` / `maps` now
  throws.
- **A pointer escapes only the layer that declares it.** Layers after it carried nothing into its
  options, so a tenant layer added after a platform pointer (scoping by a root `where`) left other
  tenants' rows in the picker. Every layer but the pointing one now carries its grants. A later
  layer scoping by a root `where` reaches the pointer only down the path: it then offers linked
  rows only, and nothing across a bridge. Scope tenancy through `mapDefaults` to keep unlinked rows.
- **`{ lens }` reads a bare value `path` as context in the narrowing too.** `narrowRule` read it as
  a row path and wrapped a relation's grant around it, so a context key named like a relation
  (`org.id`) changed what a rule matched under the lens.
- **`resolvePolicy` tells a base lens from a narrowing as `isLens` does** (by its own `parent`).
- **`composeLens` refuses a stored record carrying its own `parent`.** The record's `parent`
  replaced the composed chain, so a forged layer dropped every layer above it (a tenancy grant
  with it); a layer composes only through `parents`.
- **A source `label` / `groupBy` is exempt only for the layer that set the value in force.** A
  layer could restore a label on a column an ancestor hides after a layer between replaced it
  (`name` → `age` → `name`); restating the value in force still keeps it.

## 3.1.1 — a pointer never widens what a parent layer gave

- **Security:** a child layer could turn a parent's path source into `from: 'mapDefaults'` and drop
  the grants the parent carried down the path — its tenancy included, so another tenant's rows
  showed. A pointer now drops the path's carried grants only from the layer that points on; the
  layers before it still carry theirs, so a child's pointer can only narrow what it was given.
- A pointer folds a child's narrowing of the relations below its path (a dotted label through a
  narrowed `org` is guarded, as a path source's is).
- An undeclared pointer throws when projected even where a layer hides its field, as
  `validateNarrowing` reports it.
- A relation's existence compiles to `{ is: {} }` (present) / `NOT { is: {} }` (missing), required
  or not: no `null` filter for Prisma to reject on a required relation, and no requiredness to know
  — a hand-written map without `isRequired` gets it right too. Replaces 3.0.1's shortcut.

## 3.1.0 — a path source can offer its model's own source

A source declared down a relation path offers the rows reachable from there (3.0 carries every
grant above it). `{ from: 'mapDefaults' }` on a path source offers the model's own source instead:
`mapDefaults[map].models[model].sources[field]` for the map and model the path reaches — every row
the lens lets the model show, linked or not, under that source's tenancy, label and axes, its own
`where` and child layers only narrowing it. It resolves where it sits, so it names nothing; one
whose model declares no source fails `validateNarrowing` (`invalid_source`) and throws when
projected or compiled. Across a bridge it compiles against the far map alone. `ProjectedVisit`
gains `sourceFrom`; `materializeSources` refuses a pointer (query it instead). First consumer:
template's Tag and Segment references, which a rule names before anything links them.

## 3.0.1

- **`exists` / `notExists` on a required to-one relation compile on Prisma.** A required relation
  is there whenever its row is, so `toPrisma` read it as `{ isNot: null }` / `{ is: null }`, which
  Prisma rejects on a required relation's filter. It now compiles through the optional hops above
  it alone: `exists` matches wherever none is missing, `notExists` only where one is. This is what
  a source's carried ancestor grant (`{ field: <inverse>, operator: 'exists' }`) emits through a
  required inverse.

## 3.0.0 — one verb, one name, one implementation

A consolidation release. Every operation has one public name and one implementation;
`docs/VERBS.md` is the catalog and `test/verbs.test.ts` keeps it that way. `src/` grew by about
1,250 lines (12%) over 2.27.0. The growth is the rails agreeing: typed Json comparisons in SQL,
enums, case-insensitivity, RE2 patterns and the refusals each rail now states where it can't
express a rule.

### Breaking: renamed and reshaped API

| 2.x | 3.0 |
| --- | --- |
| `applyLens(rule, lens)` | `narrowRule(rule, lens)` |
| `checkRuleAgainstLens(rule, lens)` → `{ ok, violations: { path, reason }[] }` | `validateRuleInLens(rule, lens)` → `{ ok, errors: { path, message, code }[] }` |
| `stampCoercions(rule, lens)` | `coerceRule(rule, lens)` |
| `resolveBindings(rule, bindings)` | `bindRule(rule, bindings)` |
| `resolveLensBindings(lens, bindings)` | `bindLens(lens, bindings)` |
| `bindingNames(rule)` → `Set` | `listBindings(rule)` → sorted `string[]` |
| `requiredBindings(rule)` → `Set` | `listBindings(rule, { required: true })` → sorted `string[]` |
| `lensRequiredBindings(lens)` → `Set` | `listLensBindings(lens)` → sorted `string[]` |
| `projectByPath(lens, opts)` → `Map<path, ProjectedVisit>` | `projectLens(lens, opts)` → `Record<path, ProjectedVisit>` |
| `exposedSurface(lens, opts)` | `projectLens(lens, { ...opts, by: 'model' })` |
| `ruleSourceValues(lens, rule)` | `describeRuleSources(rule, lens)` |
| `sourceQueries(lens)` | `toSourceQueries(lens)` |
| `sourceValuesFromRows(lens, rows, opts)` | `materializeSources(lens, rows, opts)` |
| `sourceValuesFromQueryRows(query, rows, opts)` | `materializeSourceQuery(query, rows, opts)` |
| `executePrismaQueryPlan(plan, delegates)` | `executePrismaPlan(plan, delegates)` |
| `resolveLensPath(...)` | `walkLensPath(...)` |
| `resolveScopeRef(ref, scopes)` | `readScopeRef(ref, scopes)` |
| `validateNarrowing(n)` — throws | `validateNarrowing(n)` → `{ ok, errors }`; `assertValidNarrowing(n)` throws |
| `validateFieldMapSet(set)` — throws | `validateFieldMaps(set)` → `{ ok, errors }`; `assertValidFieldMaps(set)` throws |
| `validateFieldMap(map, name)` | `assertValidFieldMaps({ maps: { [name]: map } })` |
| `buildBridgeDictionary(set, rawData)` | `indexBridges(set, rawData)` |
| `RuleLensViolation`, `RuleLensCheck` | `ValidationIssue`, `ValidationResult` (`{ path, message, code }`) |
| `describeRule(...).violations: string[]` | `describeRule(...).errors: ValidationIssue[]` (the lens gate's issues) |
| `getValueShape(operator)` | `getValueShape(operator, family)` — `family` is `'field' \| 'date' \| 'array'` (`between` is in two) |
| `getAggregateOperators(target)` | `getAggregateOperators()` — every target compiles them all |
| `getWindowSupport`, `WindowSupport`, `WINDOW_SELECTOR`, `WindowRuleType` | `validateRule(rule, { target })` reports an unsupported window |
| `isOperatorSupportedForTarget`, `isAggregateSingleOperator`, `isAggregateRangeOperator` | `getOperatorsForKind(kind, target)`, `getAggregateOperators()`, `validateRule(rule, { target })` |
| `isCalendarUnit`, `isRelativeUnit`, `RelativeUnit` | `validateRule` reports an unknown or fractional unit |
| `FIELD_OPERATOR_CATALOG`, `DATE_OPERATOR_CATALOG`, `ARRAY_OPERATOR_CATALOG`, `CatalogEntry`, `ArrayCatalogEntry` | `getOperatorsForKind`, `getArrayOperators`, `getAggregateOperators`, `getValueShape` |
| `BuildOptions`, `SqlResult` | `ToPrismaOptions`, `ToSqlResult` — beside `ToSqlOptions`, all named for their verb; both options extend `CompileOptions`, whose `context` is a `Row` |
| `ProjectOptions` | `ProjectLensOptions` |
| `CreateLensInput` | `Lens` — `createLens` takes and returns one |
| `ProjectedVisit.modelName`, `LensPathHop.modelName` | `model`, as on `Lens`, `SourceQuery` and the compile options |
| `SourceValue` (a `sources` entry), `RuleSourceValues` | `SourceEntry`, `RuleSourceDescription` — `SourceValues` (materialized options) keeps its name |
| `FieldMap`, `FieldMapEntry`, `SourceOption` from the `toPrisma` / `toSql` entry points | one export each from the package root, with `ModelEntry` |
| `readBinding`, `validateBindNames`, `resolveCaseInsensitive`, `resolveFuzzy`, `supportsQueryMode`, `fuzzyContains`, `maxFuzzyDistance`, the catalog's internal operator / kind / unit sets | no longer exported |

Every validator returns `{ ok, errors: { path, message, code }[] }` and has an `assert*`
form that throws. Lens issues carry codes (`not_in_lens`, `operator_kind_mismatch`,
`invalid_value`, `value_not_allowed`, …).

`validateNarrowing` reports a code per problem (`not_in_lens`, `not_visible`,
`conflicting_selection`, `wrong_kind`, `value_not_allowed`, `invalid_source`, `invalid_binding`, and
the lens gate's own codes for a `where`). `toSql` takes a FieldMapSet with `mapName`, as `toPrisma`
does. Newly exported types: `Row`, `CheckData`, `OperatorFamily`, `ToSqlOptions`, `CompileOptions`,
`ModelEntry`, `SourceSelect`, `ValidateRuleOptions`, `ListBindingsOptions`,
`MaterializeSourceQueryOptions`. `assertValidRule` labels its error
`validateRule:` like the other asserts.

`getAggregateOperators()` takes no target: every target compiles every aggregate comparison
(`toPrisma` gained `notBetween`), and the `unsupported_prisma_aggregate_operator` code is gone.

### A lens has three forms: composed, stored, projected

`StoredLens` is a lens as a database holds it: one record per layer, each with its `id` and the
ids of every layer it composes with, the base lens first (stored as itself, no parents).
`storeLens(lens, ids)` writes a composed lens out; `composeLens(id, records)` resolves the records
back into the composed lens every evaluator takes, validating each layer and failing closed on a
missing, misplaced or stale record. Projections stay output only.

### Json null checks on Prisma use `Prisma.AnyNull`

A Json column holds a DB NULL or a JSON `null`, and a path inside it can be absent; `check()`
reads all three as null. Prisma matches them together only with its `AnyNull` instance, which
`toPrisma` takes from your installed `@prisma/client` (a new optional peer dependency). Set
`engineGlobals.set('prismaOptions.anyNull', …)` only to use a different client's.

### Security

- **A value ref must read a column.** A `path` (or offset / amount ref) ending on a relation
  passed the lens gate, and `check()` printed the whole related row — hidden columns included —
  in its error text. The gate rejects it and `toSql` refuses it.
- **A to-many relation takes array operators only.** `posts contains { … }` (or `equals`, `in`) passed
  the gate and compared whole child rows in `check()` — hidden columns included; the gate, `toSql`
  and `toPrisma` now refuse a field or date rule on a to-many relation.
- **A to-one relation as a field only exists or not.** Ordered and range comparisons on one
  passed the gate and `toSql` compiled them against the relation's key, which a narrowing can
  hide.
- **Option lists honor every ancestor's grant.** A source declared on a relation path read its
  model's rows with only its own visit's `where`; the grants above it (the root `where`, a
  parent relation's) now carry down through the inverse relation, and a grant no inverse can
  carry offers nothing.
- **The lens gate refuses a node of two kinds** (`operator` and `dateOperator`, `arrayOperator`
  and `aggregate`, logical and leaf), as `validateRule` does — one shape detector serves both.
- **Patterns run on RE2** (`re2js`, a runtime dependency), in time linear in the input: no pattern
  can stall `check()` (`.*.*.*.*!` and `(a+)+` took seconds on short text). What RE2 can't run — a
  backreference, a lookaround, a flag other than `i` — is refused on every rail; `validateRule`
  reports `unsupported_pattern`. A RegExp's `i` flag compiles to `~*` / `!~*`.

- **A layer can't revive what a layer above it hid.** A source `label` or `groupBy` axis reads
  only what every layer but its earliest declaration shows. A grandchild re-declaring an ancestor's
  label on a column a layer in between omitted shipped that column's values as option labels;
  `projectLens` and `validateNarrowing` now drop and report it through one check.
- **A value ref ending on a bridge relation** is refused, as one on a local relation is.
- **A missing related row is not a hidden one.** `narrowRule` AND-ed a to-one relation's grant
  onto every rule through it, so `author notExists` could never hold and a negation through the
  hop lost its NULL rows. A row outside the grant still fails the rule; a relation that isn't
  there reads as absent.
- A sourced field named after an `Object.prototype` key no longer inherits a label or axes.
- A hidden `groupBy` axis drops from the projected fields as well as from `sourceGroupBys`.
- A `$`-scoped field through a granted to-one hop reads a missing relation as absent too.

### Breaking: the rails agree

`check()`, `toSql` on Postgres, and `toPrisma` on Prisma 7 now agree on every rule they all
compile. `test/rails.agreement.test.ts` runs all three against one database: PGlite for SQL,
and real Prisma through PGlite's socket server with a FieldMap that `@inixiative/prisma-map`
reads off the generated client.

- **An absent path reads as NULL in `check()`**, as a column does in SQL: a missing key or a
  path through an absent to-one relation. `org.name equals null` matches a user with no org;
  `notIn [null]` no longer does. `toPrisma` adds the relation's `{ is: null }` arm to
  `equals null`.
- **A NULL or absent array is empty** in `check()` (it threw "must be an array"), and an
  aggregate skips NULL items, as SQL's `SUM` / `AVG` and Prisma's `_sum` / `_avg` do (it threw).
- **A string or set operator with nothing to compare against** (a context path or optional bind
  that reads nothing) matches no row, and its negation keeps the NULL fields only — as ordered
  comparisons already did. `toSql` bound the string `'null'` (so `contains` matched "nullable")
  and `toPrisma` emitted `contains: null`, which Prisma rejects.
- **A to-many relation inside a plain field path is an error** on both compilers
  (`posts.title equals …`): `toSql` matched any child and `toPrisma` emitted an invalid filter.
  Compare its rows with an array rule on `posts`.
- **Prisma relation aggregates keep parents with no children** (their sum and average are 0).
- **A relation `all` fails a child whose condition reads NULL**, as in `check()`: Prisma's
  `every` passed it. `all` compiles to `none` over the exact complement of its condition.
- **A bridged condition over-fetches** in `none`, `all`, `atMost` and `exactly` (a matching child
  can make them false); `none: {}` under-fetched. A bridged `isEmpty` no longer emits
  `OR: [{}, {}]`, which Prisma reads as match-nothing.
- **A to-one relation is a field that exists or not**: `org exists`, `org.parent notExists`,
  `isEmpty` / `notEmpty`, and `equals` / `notEquals` null compile on both compilers (they emitted
  a missing column and an invalid filter).
- **Empty is `null`, `''`, or `[]`** on every rail: a list or a Json array with no elements is
  empty, as `isEmpty` / `notEmpty` and the array operators read it.
- **Fuzzy containment is refused by the compilers whether the rule or the engine-global default
  sets it** (a global default made `check()` match fuzzily while both compilers compiled an exact
  match).
- **`notStartsWith` / `notEndsWith`** complete the negated operators: every operator now has an
  exact complement, which Prisma uses for an implication's antecedent and a relation `all`
  (an implication or `all` over `startsWith` / `endsWith` threw on Prisma).
- **`caseInsensitive` applies to `in` / `notIn`** on every rail (all three ignored it).
- **Values compare as JSON does**: by value (a list or an object deeply — `check()` compared them
  by reference) and never across types. `"3"` never equals `3`, and an ordered comparison or a
  range only holds between two numbers, two strings or two dates (`check()` coerced `"3" > 1`).
  `toSql` compares a Json value as `jsonb` against the operand's JSON (it compared `->>` text, so
  `3` equalled `"3"` and `true` equalled `"true"`); string operators read strings only.
- **`contains` on a list or a Json array is membership**, and `caseInsensitive` applies to it like
  to any text: `check()` lowers every string on both sides, a list's members included (it lowered
  the operand only); SQL compares lowered members. Prisma's list filters have no case-insensitive
  mode, so a case-insensitive list comparison is refused there. On Prisma, `contains` on
  Json is `string_contains` OR `array_contains`; `notContains` and `notBetween` on Json have no
  Prisma form (its Json filters can't test a value's type) and throw.
- **An enum compares exactly, as its column does.** String, pattern and ordered operators don't
  apply to an enum (the catalog said so; the compilers emitted `LIKE` on an enum, or a filter
  Prisma rejects) and are refused. A case-insensitive equality or membership — or one naming a
  value the enum doesn't declare, which the database refuses to read — compiles to the declared
  values it matches (`IN (…)`, plus the NULL arm for a negation); the map lists them (prisma-map
  does).
- **A string literal on a number or Boolean column without `coerceType` is refused** by the
  compilers (`toSql` cast it, `toPrisma` handed it to Prisma, `check()` compared it strictly);
  stamp `coerceType` to compare it.
- **`in` / `notIn` with a scalar, and an unknown period unit, throw on every rail** (they compiled
  to an empty set and to a millisecond).
- **`toSql` array `empty` on a Json value holding JSON null** no longer fails
  (`jsonb_array_length` of a scalar); array and field emptiness share one form.
- **A string of digits is epoch milliseconds** on the date rail too, as a `coerceType: DateTime`
  field rule read it (`'1700000000000'` parsed as a year).
- **`indexBridges` reads own properties only**: a row keyed `constructor` was a spurious duplicate,
  and a map named after an `Object.prototype` member wrote onto it.
- **Dates in Json read as `check()` reads them on SQL** — digits as epoch milliseconds, a zoned
  string as its instant, a zoneless one as wall time in the evaluation's zone (it read in the
  database session's zone). Prisma compares Json as text, so a date rule on Json is refused there.
- **A Json value compares against an operand known at compile time**, an offset included (an
  offset made SQL compare `->>` text); a per-row operand on Json is refused on SQL.
- **Refused where a database would answer differently:** an ordered comparison or range against a
  boolean, list or object (Prisma panicked); the complement of an ordered comparison on Json on
  Prisma (it drops the other types); membership of an object or list in a Json array on Prisma
  (`array_contains` matches partially — SQL now compares members exactly); `startsWith` /
  `endsWith` on a list; a number or boolean literal on a String column without `coerceType`;
  an aggregate mode other than `sum` / `avg` on Prisma.
- **`toPrisma` escapes `%` and `_`** in `contains` / `startsWith` / `endsWith` (and Json `string_*`):
  Prisma matches with LIKE and passed them through as wildcards.
- **A scalar list `exists` / `notEquals`** compile on Prisma (`{ not: null }` is not a list
  filter).
- **A narrowed `all` compiles on Prisma.** `narrowRule` puts an `all` grant in the window `filter`;
  `toPrisma` folds a filter-only window into the rule (`all` through the exact complement of its
  condition, the rest as `filter AND condition`). Both compilers threw on it.
- **A window sorts NULLs last** in both directions: `orderBy views desc, take 1` is the largest
  value, as "latest" reads (a NULL sorted first). The extremal `all` rewrite on Prisma is exact
  under it: the array is empty, or some element has a value and none with one breaks the bound.
- **A `Date` field value compares as DateTime** in `check()` without a `coerceType`, as the
  compilers read a DateTime column: `createdAt greaterThan '2026-10-05T00:00:00Z'` compared a
  `Date` with a string.
- **An implication with a NULL antecedent** holds on every rail (`NOT(if)` was NULL in SQL).

Prisma filters by column kind, from the map (a stamped `coerceType` is the fallback):

- **Json**: `contains` / `startsWith` / `endsWith` compile to `string_contains` / … ; `in` /
  `notIn` to one `equals` / `not` per value; negations on a path keep absent paths.
- **Scalar lists**: `contains` compiles to `has`; `empty` / `notEmpty` to `isEmpty` (a NULL list
  is empty). Element conditions over a list or a Json array have no Prisma form and throw.
- **`caseInsensitive`** applies to text only; `mode: 'insensitive'` on an Int column was a
  Prisma error, and `toSql` no longer emits `LOWER()` on a non-text column.

On the SQL rail:

- **A whole Json column's JSON `null` is NULL** (`NULLIF(col, 'null'::jsonb)`): `meta exists` no
  longer matches it.
- **A Json path compared against a number compares numerically**; it compared `->>` text, so
  `'3' > '25'`.
- **A scalar list `contains`** compiles to `array_position(col, $n) IS NOT NULL` (it emitted
  `LIKE` on an array).
- **No session-zone dependence.** A `Date` parameter binds as its ISO-8601 instant (drivers
  serialize a `Date` in the host zone, which a `timestamp` column then reads as wall time). A
  date compared against a per-row operand, or a weekday, reads a DateTime column through its
  epoch, which a `timestamp` column holding UTC wall time and a `timestamptz` share; it was cast
  `::timestamptz` through the session zone.

- **A case-insensitive equality matches only its value.** Prisma compiles one to ILIKE and passed
  `%` and `_` through as wildcards; String columns escape them, and on Json, which Prisma matches
  as JSON text where an escape is itself escaped, a value with `%`, `_` or a backslash is refused.
- **`contains` on Json:** a string holds only a string (SQL matched `"a1b" contains 1`); an array
  holds a member, case-insensitively under the flag (SQL lowers each element; Prisma, whose
  `array_contains` can't, refuses). A number or boolean compiles to `array_contains` alone.
- **Patterns mean the same on Postgres.** `toSql` translates RE2's dialect: `.` stops at a
  newline, word boundaries and `\d` `\w` `\s` and POSIX classes stay ASCII, `\z` becomes `\Z`,
  `\x41` and octal escapes are characters (not Postgres's longer hex or a backreference), a `-`
  after a class is literal, a zero-led repeat count is literal text, and `\Q…\E` and named groups
  translate. A Unicode class, a flag group or a repeat past 255 is refused, and
  `validateRule(…, { target: 'toSql' })` reports it.
- **A list `in` / `notIn` a set of lists** compiles as the equalities it means (both compilers
  threw); Prisma refuses a list holding `null`, which its list filters can't take.
- **A case-insensitive Json comparison with a list operand** lowers the list's strings on SQL, as
  `check()` does, and is refused on Prisma; a Json value holding a quote or a control character is
  refused there too (Prisma's JSON text escapes them).
- **Operands read per row on SQL:** a list `contains` one; a column compared with a Json value
  read per row, a set or a pattern read per row, and a date rule on (or read from) a number or
  boolean column are refused with a clear error rather than a raw Postgres one. A padded epoch
  string in Json reads as `check()` reads it.
- **Clear refusals, never raw database errors:** a date rule reads only a DateTime, text or Json
  path (an enum, a list or a whole Json column is refused); a list `contains` a member read per
  row only when the member is text and the list holds strings; a string operator on a non-text
  column, an offset against text, a range end that doesn't order and a quantified anchor in a
  pattern are refused on SQL.
- **A date rule on a non-DateTime column** (String, a number) is refused on Prisma, which sent it
  a `Date`; a Json epoch with a fraction reads on SQL.
- **An unknown aggregate mode** throws on every rail; `toSql` computed it as AVG, and `check()`
  returned a failure a negation could turn true.

Three differences remain, all outside the rules' control:

- Case-insensitive comparison follows each engine's case mapping: JavaScript's `toLowerCase` and
  Postgres's `LOWER` under the database collation can differ on letters like `İ`.
- An array or aggregate rule on a Json value that isn't an array is a data error: `check()`
  throws on it, and SQL, which can't raise per row, reads it as an empty array.
- Ordered string comparisons (`lessThan`, `between` on text) follow each engine's order:
  `check()` compares UTF-16 code units, Postgres the column's collation.

### Fixed

- **`narrowRule` (was `applyLens`) skipped grants on a relation node with no `condition`**
  — emptiness, an aggregate, a filter-only node — and never rewrote its `filter`, so grants on
  relations the filter reached were not injected. Grants now scope its rows through `filter`.
- **`projectLens` (was `projectByPath`) projected a relation a child layer hid.**
- **Own-property reads everywhere.** Field-map, narrowing and map-default lookups, and every
  row / context / item / `orderBy` path read (lodash `get` is gone): a name on
  `Object.prototype` reads as absent. `coerceType: 'toString'` fails validation.
- **One map walk for every compiler leaf.** `toSql` array and aggregate rules join dotted
  fields and qualify their columns like field rules; `toPrisma` date and array rules are
  map-aware (Json sub-paths, bridges). A path past a non-Json column is an error on both
  compilers; `toSql` read it as a JSON path and `toPrisma` dropped the tail.
- **The bridge check in an implication sees `filter`.**
- **One default zone, never the host's.** With no `timeZone`, periods and `now` read in UTC
  (they read in the host zone). The test suite runs under `TZ=Pacific/Kiritimati`.
- **A `coerceType: DateTime` field rule anchors a zoneless string in the evaluation zone**, as a
  date rule does (it read UTC).
- **Weekday lists** read any value source, and an unknown name throws on every rail
  (`check()` failed to match).
- **`describeRuleSources`** marks a leaf dynamic when an offset or a read amount moves its value.
- `validateRule` treats an empty `orderBy` as no window, like the compilers.
- **`describeRule`'s `supportedTargets`** are the targets `validateRule` passes (a bridge still
  limits it to `check`); its own copy of those checks missed an aggregate's `condition` on SQL.
- **`validateNarrowing` reads inheritance the way the lens resolves it.** An enum value an
  inherited narrowing hides is `not_visible` (the not-picked case was `invalid_source`), and a
  relation an ancestor narrows counts as picked for a child's picks / omits, as `projectLens`
  already read it.

### Output changes

- `toPrisma` leaves a single-arm OR unwrapped (`{ a: … }`, not `{ OR: [{ a: … }] }`).
- `toPrisma` leaves a single-arm AND unwrapped too.
- `toPrisma` writes `notContains` as `{ NOT: { f: { contains } } }` for every column kind, and a
  relation `all` as `{ none: <complement> }`.
- `toSql` binds `Date` parameters as ISO strings.
- A `toSql` array or aggregate column is alias-qualified when a map is given.

## 2.27.0 — one value-source type in every slot; `offset`; amounts and `timeZone` read any source

**First consumer:** alert incidents. The incident
lifecycle is a `@inixiative/transitions` map, and its auto-resolve guard reads its window off
the incident's own rule — self-contained, no caller-supplied bind:

```ts
{ field: 'lastBreachedAt', dateOperator: 'before',
  value: { ago: { seconds: { path: '$.alertRule.autoResolveAfterSeconds' } } } }
```

Design: `tickets/FEAT-006-value-sources-offset.md`.

- **One type, one reader.** `ValueSourceOf<T>` — `{ value } | { path } | { bind }` (with
  `bindOptional`) — is the shape of every slot that reads a value: a rule's comparison value,
  an `offset`, each unit amount, the evaluation's `timeZone`. The loose rule types share
  `ValueSourceFields<T>`; `PathRef` and the bind-only `TimeZoneConfig` are gone. Each rail reads
  it in one place (`check()`: `readValueSource`; the compilers' bind is a compile error unless
  optional), and a leaf's value-source slots are listed once, so `resolveBindings`,
  `bindingNames` and `requiredBindings` reach every one. Date and aggregate rules
  with a `bind` threw on `check()` while they compiled after `resolveBindings`; they now
  resolve with the field rule's key-presence contract (`Missing binding for "<name>"` unless
  `bindOptional`; a supplied `undefined` is `null`). A bound date value can be a date, a date
  expression (resolved against `now`) or a `[from, to]` pair.
- **`offset`** moves the comparison value, and is a value source of its own with the
  comparison value's contract: `{ value }`, `{ path }` or `{ bind }` (with `bindOptional`). A
  field rule's offset reads a number (a golf handicap: `grossScore <= $.par + $.handicap`); a
  date rule's reads `{ ago }` / `{ ahead }`, anchored on the comparison value. It shifts the
  comparison operators and both ends of `between` / `notBetween`, on any comparison value — a
  literal plus an offset names what the grammar can't alone (`start of this month + 4 days`).
  `resolveBindings`, `bindingNames` and `requiredBindings` cover offset binds.
- **Unit amounts are value sources.** Every `RelativeUnits` amount (in a `value` expression or a
  date offset) is a number or a value source — `{ path }` (`$.` from the row, bare from
  context), `{ bind }` or `{ value }`.
- **`timeZone` is a value source.** `string | { value } | { path } | { bind }`: read from context
  or bindings, once per evaluation (a `$.` path throws), on every rail. The compilers used to
  ignore a `{ bind }` zone and compile in UTC.
- **Rails.** `toSql` compiles a `$.` amount to `col ± make_interval(…)` / `col + n` and
  resolves a context amount; `toPrisma` resolves a context amount and throws on a `$.` one.
  Both compilers now refuse an unresolved required date bind, as they already did for fields.
- **Validation and lens.** `validateRule` accepts `bind` as a value source (it rejected every
  bind-only rule with `missing_value_source`), and gates offsets (`unsupported_offset_operator`,
  `invalid_offset`) and amount refs per target like `path`; a date offset read per row is
  check-only.
  `checkRuleAgainstLens` gates offset and magnitude refs through the lens, requires them to
  read a number, and requires an offset to fit the field's kind; `describeRule` and
  `applyLens` treat them as `path` refs.

**Behavior changes.**

- A date `path` that reads null (or nothing) fails closed. It used to compare against the
  current time (`parseDateValue(undefined)` is `dayjs()`), so `check()` matched rows SQL
  rejected. A null bind, offset or magnitude fails closed too; a negation keeps null fields.
- Relative units apply in Postgres interval order — months (years, quarters, months), then days
  (weeks, days), then time — instead of key order, so `check()` and `toSql` agree at month ends.
- A date `path` that reads a date expression now evaluates it instead of ignoring it.
- Relative shifts (`{ ago }` / `{ ahead }`, offsets) move on the wall clock of the evaluation's
  `timeZone` — UTC when none is set, never the host's zone — as Postgres moves a timestamp by an
  interval `AT TIME ZONE`: a day is 23 hours on a spring-forward day.
- Calendar units (years, quarters, months, weeks, days) are whole numbers: a fractional literal
  is an `invalid_relative_magnitude` and throws at evaluation (dayjs rounded it before).
- A `timeZone: { bind }` with no binding throws `Missing binding`, as every bind does; it fell
  back to UTC before. Mark it `bindOptional` for the UTC fallback. The compilers throw on an
  unresolved zone bind instead of silently using UTC.
- `validateRule` validates every value source alike: `ambiguous_value_source`,
  `missing_value_source`, and `invalid_value_source` (a non-string `path`/`bind`, or
  `bindOptional` without `bind`) — for an offset too, which reported `invalid_offset` for these.
- The missing-source error reads `No value, path or bind specified`.
- A `$.` value path (comparison value, offset or amount) reads the row the way a `field` does on
  `toSql`: relation hops join and a Json tail is a JSON path. It compiled to one quoted column
  (`"t0"."rule.windowSeconds"`) before.
- Nothing to compare against matches nothing on every rail, and a negation keeps null fields: an
  ordered comparison or a range that reads nothing, or a range missing an end. `check()` threw on
  a field range with a null end; `toPrisma` emitted `{ lt: undefined }` (every row) or
  `{ lt: null }` (rejected).
- A context path that reads nothing reads `null`, the is-null sentinel for `equals` /
  `notEquals`, as a supplied-but-undefined binding already did.
- Aggregate rules read `bind` on both compilers; `toPrisma` also reads a context `path`.
- `toSql` lowercases only string comparisons under `caseInsensitive` (`LOWER(int)` failed).
- Operator, kind and relative-unit sets are defined once in `operatorCatalog.ts`.
- The SQL rail treats a DateTime column as `timestamptz`. A plain `timestamp` column (Prisma's
  default) is read as UTC through the session zone, as Prisma writes it. `dayIn` / `dayNotIn`
  assumed `timestamp` and were off on `timestamptz`; a shift read per row assumed `timestamptz`
  and was off across DST on `timestamp`.

## 2.26.0 — `checkRuleAgainstLens` gates operator, value and array-operator fit

**Stricter validation.** A rule that passed the lens gate before can fail it now: one that
cannot evaluate: the compiled Prisma filter throws, Postgres rejects it, or `check()` cannot
iterate it. Literals are JSON values only. The gate reads the field kind from the resolved
`FieldMapEntry` (or the rule's `coerceType`) and the operator's catalog `kinds`, the data
the builder's operator picker already uses.

- **Operator ⇄ field kind.** A field or date operator whose catalog `kinds` exclude the
  field's kind is a violation:
  `operator 'contains' does not apply to DateTime field 'createdAt' (applies to: String)`.
  Date operators (`before`, `within`, `dayIn`, …) now fail on a non-DateTime column.
- **Value ⇄ field kind.** A literal operand that does not fit is a violation:
  `value 123 does not fit String field 'name' (expected a string)`. For `in`, `notIn`,
  `between` and `notBetween`, each element is checked.
  - String and enum columns take a string.
  - Int and BigInt take a safe integer (BigInt compares as Int, below). A `bigint` is not JSON
    and is rejected.
  - Float takes a finite number. Decimal takes a finite number or a numeric string
    (`'100.10'`), the lossless spelling a rule builder keeps.
  - An operator that compares one value (`equals`, `lessThan`, `contains`, …) rejects a list
    literal: `operator 'equals' compares one value, but String field 'name' was given a list`.
  - Boolean takes a boolean.
  - DateTime takes what `check()`'s DateTime coercion turns into an instant: day-only
    strings, ISO strings with or without a zone, epoch-ms numbers or digit strings, and
    `Date`.
  - `null`, `path` refs, `bind` tokens and regex patterns are not checked.
  - With a `coerceType` (a `stampCoercions` stamp, or an override) the literal fits as
    written or after `check()`'s own coercion, which the compilers now apply too (below), so
    a stamped `'5'` passes on an Int column and an unstamped one does not. `toPrisma` /
    `toSql` refuse an override at compile time (below).
  - The violation reads `value 'abc' does not fit field 'name' coerced to Int (expected an integer)`.
- **arrayOperator ⇄ cardinality.** An array operator on a field that is not a list is a
  violation, and its `condition` / `filter` are not walked:
  `arrayOperator 'any' needs a list, but 'account' is a to-one relation — a single related record; address its fields directly (e.g. 'account.<field>')`. The same applies
  to `… is a single String value` for a scalar. These count as lists: a to-many relation,
  a `oneToMany` bridge, a scalar list and a Json column. An object relation with no
  `isList` is treated as to-one.
- **Not gated:**
  - Json columns and Json sub-paths
  - fields inside an open scope
  - scalar lists (for field operators)
  - relation terminals (`exists` on a relation)
  - scalar types outside `FieldKind`
  - aggregate thresholds

**BigInt compares as Int, on every rail.** Prisma returns a BigInt column as a JS `bigint`,
and `check()` failed every comparison against one: `5n === 5` is false and a `bigint` was not
orderable, so an in-memory rule over Prisma rows never matched a BigInt column. `check()` now
turns a `bigint` (row value, literal, binding, path ref, list element) into a number; a stamped
BigInt digit string coerces like an Int literal, in `check()` and both compilers. The gate
holds BigInt to Int's fit: a safe integer, or a stamped digit string. A BigInt past ±2^53
cannot be held exactly by a number, so it throws (`RangeError: BigInt … is outside the safe
integer range`) rather than compare wrong; the gate reports it as a misfit.

**`toPrisma` / `toSql`: a stamped literal compiles the way `check()` coerces it.** With a
`coerceType`, Int, BigInt, Float, Boolean and String literals are coerced exactly as `check()`
does — the rule builder's text inputs emit `'5'`, which Prisma rejects on an Int column. Decimal
literals are emitted as written: Prisma and Postgres take the numeric string losslessly. Json sub-paths and scalar lists declare no kind and compile as before.

**`toPrisma` / `toSql`: DateTime field-operator literals compile to instants.** A field operator
(`equals`, `lessThan`, `in`, `between`, …) on a DateTime column used to pass its literal
through as written. Prisma accepts only a `Date` or a zoned ISO-8601 instant, so
`createdAt gt '2026-09-01'`, a zoneless ISO string and an epoch-ms number all threw at query
time ("Expected ISO-8601 DateTime"); Postgres cast a bare string in the session's zone
while `check()` anchors it in UTC. Both compilers now run the literal — and a context
`path` value — through `check()`'s own DateTime coercion, element-wise for lists, `null`
kept. `toPrisma` emits a `Date`; `toSql` emits the zoned ISO string, because a pg driver
serializes a `Date` param in the host's zone, which a `timestamp` (no time zone) column drops. The column is DateTime per the field map, or per a stamped
`coerceType: 'DateTime'` when no map is passed. An unparseable literal throws at compile
time: `Invalid date value for DateTime field 'createdAt': not-a-date`.

**`toPrisma` / `toSql`: a `coerceType` that overrides the column's kind throws.** The
compiled query compares the column as stored; neither compiler can cast it, so the override
used to be ignored silently and the query compared the raw literal against the column. Now:
`coerceType 'Int' overrides String field 'name', but toPrisma compares the column as stored —
evaluate it in memory with check(), or drop the override.` Only a compared literal is
refused: `exists`, `isEmpty`, `notEmpty`, `notExists` and `equals null` compile as before, as
do a stamp equal to the column's kind, a column the map does not type (Json, Json sub-paths,
scalar lists) and an unmapped field.

## 2.25.0 — `resolveLensPath`: one path through the lens, verified hop by hop

- **`resolveLensPath(lens, path)`** resolves a dotted path hop by hop and returns where it lands:
  `resolved` (with the hops, the terminal `FieldMapEntry` and a Json remainder), `hidden` (the
  model has the column, the narrowing does not expose it at that visit), `missing` (the map does
  not have it) or `pastScalar` — each failure with its segment index. It is the walk
  `checkRuleAgainstLens` gates a rule's `field` with, now exported for consumers that resolve
  paths of their own (template tokens, loop bindings, presence guards) so nobody rebuilds lens
  reachability beside the lens. The gate's internal walk delegates to it.

## 2.24.0 — `source.label` accepts a dotted to-one path

- A `SourceSpec.label` may name a dotted to-one path, like `groupBy`.

## 2.23.0 — Scope refs: `$$.` reaches the enclosing array element

- **`$$.`, `$$$.`, …** on `path` count scopes up the array-operator stack — `$.` is the
  current element, `$$.` the element of the enclosing array operator, and so on to the
  root row. Logical combinators add no level; array and aggregate rules (their `condition`
  and windowing `filter`) each add one. A bare `path` is still the root context.
- **`field` takes the same prefix.** A bare `field` is still the current element;
  `field: '$$.maxQty'` reads the enclosing element, so two ancestors compare directly
  (`field: '$$.a', path: '$$$.b'`). Array and aggregate rules accept it too — the ancestor's
  collection is iterated.
- **Out of bounds is an error on every rail.** `check()` throws naming the ref and the
  reachable depth; `validateRule` reports `scope_out_of_bounds` at the leaf (`.field` /
  `.path`, both when both overreach); `checkRuleAgainstLens` reports a violation.
- **Lens gate walks from the named scope.** A `$$.` ref is gated at the enclosing visit, a
  prefixed `field` on an array rule descends into the ancestor's relation, and a `$$.` ref
  from inside an open Json scope is gated at the declared ancestor it points back to.
- **Every lens walker carries the scope stack.** `applyLens` injects an ancestor relation's
  `where` into a prefixed array rule and re-roots to-one hop grants under the same prefix
  (`$$.customer.tenantId`), so narrowing cannot be sidestepped through a scope ref; a grant
  authored with a scope ref cannot be re-rooted and fails closed. `describeRule` resolves the
  ref, reports out-of-bounds as a violation, and drops the compile targets a scope ref
  cannot reach. `stampCoercions` stamps a prefixed field from the ancestor model.
  `ruleSourceValues` records a prefixed field's values at the ancestor source.
- **Compilers stay honest.** `toSql()` keeps `path: '$.x'` as a same-row column comparison;
  a `$$.` path or any prefixed `field` throws on both `toSql()` and `toPrisma()`
  (`validateRule` flags them as `unsupported_sql_field` / `unsupported_prisma_field` /
  `unsupported_prisma_path`). Prefix parsing lives in one place (`src/scope.ts`); `parseScopeRef`
  and `resolveScopeRef` are exported for consumers that draw a scope picker (the rule builder).

## 2.22.0 — `bindOptional`: a bind the caller may leave unsupplied

- **`bindOptional: true`** on a `{ bind }` leaf (`Rule`, `DateRule`, `AggregateRule` types). An
  unsupplied required bind stays a caller bug — `check()` throws `Missing binding`, `toPrisma` /
  `toSql` refuse a surviving token. An unsupplied optional bind resolves to `null` at the seam
  where absence is final: `check()` compares against `null`, both compilers compile the token as
  `null`. The leaf is evaluated as written and never pruned.
- **`requiredBindings(rule)`** now excludes names that are optional at every leaf (a name optional
  at one leaf and required at another is required); **`lensRequiredBindings`** follows. New
  **`bindingNames(rule)`** keeps every name, optional or not — `validateBindNames` uses it, so an
  optional bind still cannot collide with an ancestor's name and a `parent:` reference to one
  still has to resolve.
- `resolveBindings` drops the flag with the token it resolves; an unsupplied optional token stays
  in place (partial resolution is unchanged).
- `check()` bind lookup uses `Object.hasOwn`, matching `resolveBindings` — a bind named after an
  `Object.prototype` key no longer reads the prototype.

## 2.21.0 — `getAggregateOperators(target)`: the threshold list a target can compile

- **`getAggregateOperators(target?)`** — the aggregate threshold comparisons a target
  compiles, all of them when no target is given. `toPrisma()` builds the threshold as a
  Prisma `having` filter, which has no complement for a range, so `notBetween` drops
  there; `check()` and `toSql()` both handle it.
- **`validateRule` rejects off that list** instead of restating the `toPrisma` +
  `notBetween` pair inline, and its issue code follows the usual target slug —
  `unsupported_prisma_aggregate_operator` is unchanged, and another target's exclusion
  would name itself. Consumers that draw a threshold picker (the rule builder) can now
  derive the offered set for their own target instead of hardcoding the Prisma-safe
  subset for everyone.

## 2.20.0 — `ruleSourceValues(lens, rule)`: the values a rule names at each declared source

- The lens answers "which values does this rule use at source X" — keyed by its own source
  declarations (`projectByPath`'s `path` + `field` format), so a caller never spells a dotted
  path (the #9/#10 shape, rejected for exactly that). Resolution is `walkLensPath`, so
  visibility, the Json boundary, and `mapDefaults` all apply: a source declared in
  `mapDefaults` answers wherever its model appears, including relation chains
  `root.relations` never spelled. Nested and dotted relation spellings are one path; a
  windowing `filter` is walked at its relation anchor; an aggregate's threshold and an array
  `count` are not source values.
- Shape-aware via the operator catalog: only literal-naming shapes (`scalar`, `ordered`,
  `array`, `dayList`, `dateValue`) contribute `values`; substring / pattern / range / window
  operators — and operators the catalog does not know — mark the source `dynamic` instead of
  inventing values (`between: [a, z]` names a range, not two rows). `path` / `bind` at a
  source is `dynamic` by key *value*, not key presence (`path: undefined` is a literal leaf).
  Structured values dedupe by content (Dates, object literals).
- First consumer: the rule reference registry (template INFRA-030) — every
  edge's referenced model is the source's model, never a constant, and `dynamic` is the
  fail-closed signal its save gate refuses on. `test/lens.ruleSourceValues.test.ts`; the
  adversarial findings that shaped the final semantics are each pinned by a test.

## 2.19.8 — negations through an optional to-one carry the absent relation

- Negations through an OPTIONAL to-one relation carry `{ rel: { is: null } }` per optional hop.
  The null arm was only ever the leaf's `{ rel: { col: { equals: null } } }`, which Prisma
  satisfies only when the relation EXISTS — so a row with no relation fell out of `notEquals`,
  `notIn`, `notExists`, `notBefore`, `notAfter` (and `isEmpty`) through it, while check() (path
  → undefined → complement) and toSql (LEFT JOIN → `IS NULL`) both kept it. Proven against real
  Prisma/MySQL on `Shopper.lastBooking`: five rules diverged before, none after. Licensing is
  the relation entry's `isRequired: false`, the same authority as the column arm
  (`absentArms` in `src/toPrisma/field.ts`; `test/toPrisma.absentRelation.test.ts`). The
  clause-level `NOT` of `notWithin` / `notBetween` already included the null relation.

## 2.19.7 — the range complements negate the clause, not the column filter

- `notBetween` and `notWithin` compiled to `{ col: { NOT: { gte, lte } } }`, which Prisma
  rejects outright (`Unknown argument \`NOT\``) — a rule that validated and compiled cleanly
  500'd the moment it ran. Prisma has no field-level negation of a two-sided range at all:
  it distributes `not` over the nested filter's keys, so the lowercase spelling is worse
  than the error — `NOT(col >= a) AND NOT(col <= b)` is unsatisfiable for any window, and
  it fails SILENTLY, reporting an empty audience while check() answers correctly on the
  same rule. Both now emit `{ NOT: { col: { gte, lte } } }`, the negation of the whole
  clause, which is what a complement means and what `toSql` has always emitted
  (`NOT BETWEEN`). The `equals: null` arm stays outside the `NOT`, as before.
- The single-boundary complements (`notBefore` / `notAfter`, 2.19.6) were never affected:
  they compile to a plain `gte` / `lte` and carry no negation.
- Pinned as a family invariant, not three literals: no column filter any negated operator
  emits may carry a clause-level `NOT` at any depth (`test/toPrisma.rangeComplement.test.ts`).


## 2.19.6 — `notBefore` / `notAfter`, the null-carrying boundary complements

- `onOrAfter X` is not the complement of `before X`: it is positive, so a null column
  never satisfies it. `notBefore X` (on/after X, or never) and `notAfter X` (on/before
  X, or never) are — negative-flavored under the negation ruling on every rail.
  `lastLoginAt notAfter '2026-01-01'` is "hasn't logged in since Jan 1, including never";
  `completedAt notBefore <deadline>` is "hadn't completed by the deadline, including never".
- Point operators: literal date, rolling point, or a period edge, exactly like
  `before`/`after`; a period anchors to the same edge as the positive form
  (`notBefore { this: 'month' }` is the month's start).
- Catalog: `dateValue` shape, `acceptsExpr`, all targets.

## 2.19.5 — `notWithin`, the complement of `within`

- New date operator `notWithin`: takes the same range expression as `within` (a
  period or rolling window) and matches outside it. Negative-flavored, so under the
  2.19.0 negation ruling a never-set date matches on every rail — check() returns
  true for null, toSql ORs `IS NULL`, toPrisma adds the `equals: null` arm on a
  nullable column. "Hasn't been seen in the last 30 days" is one leaf:
  `{ field: 'lastLoginAt', dateOperator: 'notWithin', value: { ago: { days: 30 } } }`,
  instead of the `any: [notExists, before]` pair the README had prescribed.
- Catalog: `dateWindow` shape, `acceptsExpr`, all targets — a builder that renders
  `within` renders this unchanged.

## 2.19.4 — five rail-parity fixes from the whole-project adversarial sweep

- `toSql` isEmpty/notEmpty: the ''-branch is String/Json-only (toPrisma's 2.18.3
  `acceptsEmptyString`, ported). A typed non-String column compiles to a pure null
  check — the documented `deletedAt isEmpty` soft-delete lens grant was
  guaranteed-unrunnable SQL (`timestamp = ''`).
- `toPrisma` count-step: `atMost N` compiles to NOT(atLeast N+1), `exactly 0` to
  NOT(atLeast 1) — a groupBy cannot emit zero-count groups, so roots with zero
  matching children were silently dropped and `exactly: 0` matched nothing.
  `atLeast 0` is everyone. Missing condition/count throw, as check() does.
- Date `path` values: toSql anchors context-path scalars through the same
  parse-and-anchor seam as literals; checkDate resolves `path` for
  between/notBetween instead of throwing on a rule validateRule accepts.
- `toSql` dayIn/dayNotIn: the weekday is computed in the resolved timezone — the
  column anchors as a UTC instant (Prisma convention) and converts to the zone,
  ending naive, so EXTRACT never consults the DB session's TimeZone GUC.
- Lens field-map lookups are own-property checks: a prototype member name
  ('constructor', '__proto__', 'toString') no longer resolves as a declared field
  that the policy gate approves and check() evaluates as unconditionally true.

## 2.19.3 — binds inside windowing filters are required and resolvable

- `requiredBindings` / `resolveBindings` never descended into a windowing `filter`,
  so a `{ bind }` inside one was reported as not required and survived resolution as
  an unresolved token. Both now walk it.
- `resolveBindings` looks up binds as own properties — a bind named `toString` no
  longer "resolves" from `Object.prototype` when the bindings map doesn't cover it.
- Internal: the condition grammar's child slots (`all` / `any`, `if` / `then` /
  `else`, `condition` + `filter`) are listed once, in `src/traverse.ts`, and both
  binding functions consume that walk — the slot lists were previously duplicated
  per function, which is how the `filter` blindness happened.
- The engine remains an evaluator: no rule-introspection API. A rule is blind to
  other rules; cross-rule concerns (reference graphs, ordering, remapping) belong
  to the caller that authors the rules.

## 2.19.2 — negated date operators keep NULL rows

- 2.19.1 made a null date column a non-match for every date operator. Right for the
  positive ones; wrong for the negative-flavored ones. Per the 2.19.0 negation ruling
  — not(X) is the complement of X, and no value does not satisfy X — a never-set
  date IS "not between January and June", and its day IS "not monday".
- `check()` now answers `true` for `notBetween` / `dayNotIn` over a null or absent
  field. `toSql` ORs an `IS NULL` arm onto both. `toPrisma` adds the `equals: null`
  arm on `notBetween` under the same field-map licensing as the plain negated
  operators (`isRequired: false`); `dayNotIn` still has no Prisma output.
- The positive date operators are unchanged: null is a non-match, the compilers stay
  bare, and the `notExists`-arm composition remains the way to claim never-seen rows.

## 2.19.1 — a null date column is a non-match, not a throw

- 2.19.0 aligned the engines on NEGATION over a NULL column; the date rail kept the
  last divergence. `checkDate` threw `"<field> is null or undefined"` for a missing
  value, while `toSql` / `toPrisma` emit a bare boundary (`<` / `BETWEEN`, `lt` /
  `gte`+`lte`) that a NULL column simply does not satisfy. The same stored rule
  crashed a per-row pass and classified the row cleanly in the batch pass — a
  segment "last login before 30 days ago" reported every never-seen member as
  unevaluable per row and as a non-match in bulk.
- `checkDate` now returns the rule's ordinary non-match (honoring `error`) when the
  field is null or absent, for every date operator. Symmetric with `exists`, which
  2.19.0 defined as "has a value".
- The guard is `== null`, not falsy: epoch `0` is a real instant (1970-01-01) and now
  compares instead of throwing, and `''` reaches the existing
  `"is not a valid date"` error instead of being misreported as absent.

## 2.19.0 — negation keeps NULL rows in both compilers

- `check()` already treated a negated operator as the complement of its
  positive form (`null !== 'x'` is true), while `toSql` / `toPrisma` emitted bare
  `<>` / `NOT IN` / `NOT LIKE` / `!~` / `NOT BETWEEN`, which SQL three-valued
  logic drops for a NULL column. The same stored rule gave opposite answers per
  engine on any nullable field — a segment "job title is not X" enrolled a user
  with no job title in the per-user pass and evicted them in the batch pass.
- `toSql`: `notEquals` / `notIn` / `notContains` / `notMatches` / `notBetween`
  become `(… OR col IS NULL)`; `in` with a null member becomes
  `(col = ANY($1) OR col IS NULL)` and `notIn` with one becomes
  `(col <> ALL($1) AND col IS NOT NULL)`; column-to-column `equals` / `notEquals`
  (`path: '$.x'`) use `IS [NOT] DISTINCT FROM`.
- `toPrisma`: the same arms as `{ OR: [filter, { col: { equals: null } }] }`,
  gated on the field map's **new `FieldMapEntry.isRequired?: boolean`**
  (prisma-map already emits it). Nullability unknown → bare filter, as before,
  because `equals: null` on a NOT NULL column is a Prisma validation error.
- `check()`: `exists` / `notExists` are now `!= null` / `== null` — "has a
  value", matching `IS NOT NULL`, instead of key presence.
- Added `test/nullSemantics.test.ts`: a `check()` ↔ `toSql()` parity matrix over
  every field operator on a NULL row (PGlite), plus the `toPrisma` shapes.

## 2.18.4 — the Json boundary is open-ended all the way down

- 2.10.1 stopped `walkLensPath` at a Json column so `metadata.theme` would
  validate, but callers could not tell "the path ended ON the column" from "the
  path ended BELOW it". Two consequences, both fixed: the column's own allowed
  value set (`values`/`options`/`enumPicks`) gated its sub-paths — `metadata.theme
  equals 'dark'` was rejected as not in `metadata`'s allowed set — and a nested
  scope below the boundary was resolved against the *current model*, so
  `{ field: 'metadata.items', arrayOperator: 'any', condition: { field: 'color', … } }`
  reported `color` as an unknown field while a sibling name like `firstName`
  silently "resolved".
- `walkLensPath` now returns **`jsonSubPath`** — the segments consumed below the
  boundary, empty when the path ends on the declared entry. `checkRuleAgainstLens`
  and `describeRule` use it to open the nested scope: `condition`, `filter`,
  `orderBy`, `aggregate.field` and `$.` comparison refs below a Json column are
  accepted without resolution. A root-anchored `path` ref is still gated.
- Below the boundary the value kind is unknown, so no kind-specific narrowing
  applies — the generic operator set stands and `stampCoercions` leaves the rule
  unstamped, mirroring `check`'s untyped comparison of the traversed JSON value.
  Open-endedness remains exclusively a Json property: `firstName.foo` is still a
  violation, and no relation traversal resumes below a Json column.
- `describeRule` now visits a rule's `filter` against the descended target rather
  than the outer model, matching `checkRuleAgainstLens`.

## 2.18.3 — toPrisma: isEmpty/notEmpty stop comparing non-String columns to `''`

- The emptiness operators unconditionally emitted the `equals: ''` branch;
  Prisma rejects `''` on DateTime/Int/enum columns outright ("Expected ISO-8601
  DateTime"), so an authored `isEmpty` on any typed non-String column was a
  guaranteed runtime 500. The `''`-branch is now String/Json-only:
  the field map is the authority (`walkFieldPath`'s `direct` result now carries
  the leaf column's map entry, resolved through to-one relation paths), a
  stamped `coerceType` is the fallback, and with no type information the legacy
  two-branch shape survives.

## 2.18.1 — executePrismaQueryPlan preserves compiled Date leaves

- `resolveStepRefs` walked every object while replacing `__step` sentinels,
  entry-copying compiled `Date` values into empty plain objects — Prisma then
  rejected the where with "Argument `_ref` is missing". Non-plain objects
  (Date/Decimal/Buffer) now pass through untouched. Latent since 2.17's date
  coercion started emitting real Dates into compiled wheres.

## 2.18.0 — composite `groupBy` + partition axes on the surface

- **`SourceSpec.groupBy: string | string[]`** — a source may partition by several
  axes at once (the (source, field, value) triple behind a 3-level cascade).
  Options now carry **`groups?: string[]`**, index-aligned with the axes —
  REPLACING 2.17's `group?: string` (one representation; 2.17's field shipped days
  ago with only @inixiative/rules-builder 0.19 consuming it). SQL aliases are
  indexed (`__group_0`, `__group_1`, …) and `__group*` names are reserved on
  grouped sources. Dedup/union/sort key on the full axes vector; an option is
  grouped all-or-nothing — any unreachable axis leaves it ungrouped, never partial.
- **The surface carries the partition axes**: `exposedSurface` stamps
  `FieldMapEntry.groupBy` (the normalized axes) on grouped fields, so a builder
  can pin a field's options from a sibling clause on its axis. Two paths declaring
  DIFFERENT axes for one (model, field) throw — a flattened surface field cannot
  carry two partition namespaces.
- **Source-`where` hop guards**: `traversalGuards` folds every traversed model's
  narrowing wheres for groupBy axes (strict, fail-closed) AND for every relation
  path a source `where` references (previously only groupBy hops were guarded —
  safe by coincidence). Hops shared across paths fold once. Replaces the exported
  `groupGuardClauses`.

## 2.17.1 — ancestor removals bind groupBy/label targets

- A parent layer's picks/omits bind a child source's `groupBy` hops and `label`
  columns (option data is client-visible); ancestor-identical specs stay allowed.

## 2.17.0 — grouped sources

- `SourceSpec.groupBy` (single dotted to-one path), `SourceOption.group`,
  `sourceValuesFromQueryRows`, tenancy guard fold on grouped traversals,
  `(group, value)` option identity through union/dedup/sort.

## 2.16.0 — `fuzzy` matching + scoped `engineGlobals.with()`

- **`fuzzy?: boolean | FuzzyConfig`** on field rules — typo-tolerant matching for `contains`/`notContains`, backed by `fastest-levenshtein` with the length-scaled token policy (short tokens exact, longer tolerate more; numbers are identity). `FuzzyConfig` is JSON-serializable — `{ maxDistance?: number; maxRatio?: number }` — where the two are **both caps** and the tighter wins (`{ maxRatio: 0.2, maxDistance: 2 }` = "≤20% of chars, but never more than 2"); with neither set, the default `0/1/2`-by-length curve applies. `check()`-only: `toPrisma`/`toSql` throw for a fuzzy rule (no server-side equivalent — evaluate in memory). Resolves `rule.fuzzy ?? engineGlobals string.fuzzy ?? false`.
- **`engineGlobals.with(partial, fn)`** — a scoped override: deep-merges `partial`, runs the synchronous `fn`, restores in `finally` (even on throw). JS run-to-completion makes a sync `fn` atomic, so overlapping evaluations never observe the override; an async `fn` would leak the scope, so it throws. Lets a FE bundle wrap one filter pass (`with({ string: { fuzzy: true, caseInsensitive: true } }, () => rows.filter(check(...)))`) without permanently mutating globals.

## 2.15.1 — `string.caseInsensitive` engine-global default

- Case-insensitivity is now settable once as an engine global instead of per rule: `engineGlobals.set('string.caseInsensitive', true)` makes every string operator (`equals`/`notEquals`/`contains`/`notContains`/`startsWith`/`endsWith`) match case-insensitively across `check`/`toSql`/`toPrisma`, with no per-rule flag. Resolution is `rule.caseInsensitive ?? engineGlobals string.caseInsensitive ?? false`, so a rule's explicit flag (either direction) still wins. Default stays `false` (unchanged behavior). Intended use: a FE bundle sets it once so its in-memory filter matches the backend's collation-insensitive matching, without stamping every rule.

## 2.15.0 — `caseInsensitive` flag + dialect-aware `toPrisma`

- Field rules take an optional **`caseInsensitive?: boolean`** (default falsey — existing rules unchanged, case-sensitive). When set, `equals`/`notEquals`/`contains`/`notContains`/`startsWith`/`endsWith` match string operands case-insensitively across all three evaluators: `check()` compares lowercased operands, `toSql` wraps both sides in `LOWER(...)`, and `toPrisma` emits Prisma's `mode: 'insensitive'`. No-op on non-string operands and other operators. First consumer is the FE in-memory filter (`useFilteredCollection`) — a member search for `globex` now matches `Globex Systems`, the in-memory dual of the backend's collation-driven `contains`.
- **`toPrisma` is now dialect-aware.** `mode: 'insensitive'` (Prisma `QueryMode`) is only accepted by the PostgreSQL/CockroachDB/MongoDB connectors; MySQL/SQLite are case-insensitive by collation and *reject* the argument. So `toPrisma` emits `mode` only when the resolved provider supports it — otherwise the plain filter is the correct output. Provider resolution: per-call `options.datasource.provider` → `engineGlobals` → default `postgresql`.
- **`engineGlobals`** — a small path-addressed store for engine-level compile settings (`engineGlobals.set('prismaOptions.datasource.provider', 'mysql')` / `.get(path)` / `.reset()`). Set once at the db-client boundary (fed by `prisma-map`'s parsed `datasource`) so no call site threads a provider; per-call `options.datasource` still overrides. Seeded from a deep-cloned default (`postgresql`), so `reset()` fully restores and writes never alias the default.

## 2.14.1 — `{}` is not a Condition: `SourceSpec` requires a key

- `SourceSpec` is now `{ where: Condition; label?: string } | { where?: Condition; label: string }` — at least one key required. The old all-optional shape let `{}` typecheck as a `sources` entry, fall past the `isSourceSpec` discriminant ('where'/'label' presence), and normalize to `{ where: {} }` — a non-Condition that `check()` fails for every row, so the field's option picker came back silently empty. Now `{}` is a type error, and `normalizeSource` throws at runtime for untyped callers (`sources: {} is not a Condition — use \`true\` for an unconstrained source`). The unconstrained spellings are `true` (bare) or a label-only `{ label }`; a `Condition` is a boolean, `all`/`any`/`if`, or a field predicate — never an empty object.

## 2.14.0 — `sourceValuesFromRows`: the in-memory sources executor

- **`sourceValuesFromRows(lensOrNarrowing, rows, options?)`** materializes each sourced field's option set from an already-fetched collection — the in-memory executor of `sources` declarations, alongside `sourceQueries` (which compiles the same declarations to DISTINCT queries for a DB). Rows are the collection fetched *under* the lens (relations inline, traversed per projection path, to-many arrays flattened), so they are already lens-scoped: eligibility is the field's source `where` only, evaluated via `check()` with `CheckOptions` passthrough for `{bind}` clauses. Scalar-list fields contribute one option per element, labels take the first non-null sibling, sorting is numeric-aware in a fixed locale (host-independent). Hoisted from `@template/ui`'s `sourceValuesFromRows`; `@inixiative/rules-builder`'s `runSources` remains the table-shaped variant (per-model row tables through compiled `sourceQueries`).
- Aliased relations are covered by test: two relation fields targeting the same model (`parents`/`children` → `User`) materialize independently per projection path — resolution goes through the entry's `type`, never the field name.

## 2.13.1 — deterministic DateTime coercion for naive strings

- `coerceType: 'DateTime'` now anchors a naive (zoneless) datetime string in UTC instead of the host's local zone via bare `Date.parse` — same rule + same rows give the same answer on every machine, matching the date rail's `parseDateValue` policy. (The fix missed the 2.13.0 tarball by one commit.)

## 2.13.0 — explicit value coercion: `Rule.coerceType` + `stampCoercions`

**`Rule.coerceType?: FieldKind`.** A field rule can declare the kind both sides coerce to before comparing — never inferred from the values (a date-looking string stays a string unless the rule says `DateTime`). `check()` applies it to the field value and the rule value (arrays element-wise): `DateTime` lands everything on epoch ms (Date instances, ISO strings in any zone/format, ms-timestamp strings), numeric kinds parse numeric strings, `Boolean` maps `'true'`/`'false'`, `String` stringifies primitives. `null`/`undefined` pass through untouched (the is-null sentinel is valid on every field) and an uncoercible value returns unchanged so the comparison fails with the rule's normal error instead of throwing on one dirty row. This closes the widget-authoring gap: a rule built from a date picker (`Date` object) or a stringified `SourceOption.value` (`'1'`) now matches wire-format rows. Plain operators without `coerceType` are unchanged; the `dateOperator` family still owns rich date semantics (zones, expressions, day-of-week).

**`stampCoercions(condition, lensOrNarrowing)`.** Walks a condition tree and stamps `coerceType` onto every field rule from the lens's field map — through `all`/`any`/`if`, dotted relation paths, and array/aggregate item conditions (stamped against the item's model). Existing `coerceType` values are preserved; enum/Json/unresolvable fields are left unstamped. This is the auto-inject seam for builders: the rule carries its coercion explicitly (serialization-safe), and producers stamp it mechanically from the lens instead of hand-picking kinds. `validateRule` rejects unknown `coerceType` values (`invalid_coerce_type`).

## 2.12.1 — lens-boundary fixes: hydrated-source option gating + `all`-grant filter-first

**Restore hydrated-source option gating.** `checkRuleAgainstLens` again gates a rule's value against a hydrated source's fetched **`options`** set, not only against an input `values` set. When a consumer folds `sourceValues` onto `field.options` (via `exposedSurface`/`projectByPath`) and re-feeds the exposed surface back into `checkRuleAgainstLens`, a value outside the fetched set is rejected. This was a regression in 2.12.0 (the `options` branch of the value gate was dropped as unreachable — but it's reached by the fold-then-gate consumer flow). Covered by `test/lens.sourceOptionsGating.test.ts`.

**`applyLens` `all`-grant is now filter-first.** A `where` grant under an `arrayOperator: 'all'` is injected into the array rule's window `filter` (dropped before order/take/skip and before the all-check), not realized as a per-row `¬scope ∨ condition` implication. The old implication was unsound two ways: (1) **security** — under a window (`orderBy`/`take`), `check` applied the window to the raw array first, so an out-of-scope row could take the slot and be exempted, bypassing the lens narrowing; (2) it rejected valid data when `negate` of an ordered comparator wasn't a true complement over a missing field. Filter-first fixes both, needs no operator inverse (so a `startsWith` grant no longer throws), and makes such rules `check()`-evaluated (the prefilter overmatches, `check()` narrows — the normal prefilter+check contract). Covered by `test/lens.applyLens.allFilterFirst.test.ts`. See `docs/LENS.md`.

## 2.12.0 — labeled source options, deterministic dates, lens-gate hardening

### Sources: labeled option sets (`options`)

- A `sources` entry now accepts a `SourceSpec` (`{ where?, label? }`) alongside the bare `Condition`; `label` co-selects a sibling column so each option carries a display label. Referenced-model option sets need no special form — declare the source at a relation-traversed narrowing node and it compiles over whatever model that path resolves to.
- The projected/exposed surface exposes a field's selectable set uniformly as `options: { value, label? }[]` (the `<select>` shape), enum fields included (label defaults to the value). The existing `values: string[]` stays as the validation/codegen input; `options` is **additive**.
- `SourceValues.options` (was `values: string[]`) and `SourceQuery.label` carry the label through `sourceQueries` → `exposedSurface`/`projectByPath`.

### Dates: deterministic, timezone-explicit evaluation

- `check()` date comparisons no longer depend on the host machine's timezone. Absolute instants (`Date` objects, epoch numbers, zone-stamped ISO strings) are used as-is; naive values (date-only, zoneless datetimes) are anchored in the evaluation's timezone; `dayIn`/`dayNotIn` compute the weekday in that timezone. **Behavior change / bug fix**: results are now stable across hosts (previously a host with a non-UTC offset could return a different answer for the same rule).
- The anchoring timezone resolves through one seam and is now **bindable**: `DateConfig.timeZone` accepts `string | { bind }` (`TimeZoneConfig`), resolved from `bindings` — precedence bound → literal → `'UTC'`. Per-record (companion-column) zones are documented as a future extension in `docs/TIMEZONE.md`.

### `isEmpty` / `notEmpty`: aligned with the compilers

- `check()` now treats a value as empty iff it is `null`, `undefined`, or `''` — matching `toSql` (`IS NULL OR = ''`) and `toPrisma` (`null | ''`). **Behavior change / bug fix**: a `Date` or a number is no longer "empty" (lodash `isEmpty` reported both as empty, so a soft-delete grant like `deletedAt isEmpty` wrongly passed deleted rows in the in-memory backend).
- `isEmpty`/`notEmpty` are now valid on any nullable field kind (not only `String`), so the documented soft-delete grant validates.

### Lens gate: closes three reference-escape holes

`checkRuleAgainstLens` now enforces what the docs claim ("a rule can't reference outside its lens"):

- Right-side `path:` references are gated the same way the left-side `field` is (a comparison ref must resolve through the narrowed lens) — previously an author could probe a hidden field through an equality/ordering oracle.
- Window `filter` (a full condition) and `orderBy` field refs are validated at the descended relation target.
- `applyLens` injects a related model's `where` grant on **to-one / mid-path** relation hops (e.g. `author.email`), re-rooted under the relation path — previously the grant was silently dropped for the most common relation shape. Where a grant can't be re-rooted unambiguously (a `path` ref, or a to-many hop with no array-operator anchor), `applyLens` **fails closed** (throws) rather than emitting an unenforced grant.

## 2.11.1 — bind resolution: key-presence contract

Resolving a `{ bind }` now distinguishes an **unsupplied** binding from one supplied as nothing — key presence is the contract:

- **Name absent from the `bindings` map → throw** (`check`, and the compilers). A forgotten scope must never silently run; the throw is now precise (key presence, not `value !== undefined`, so a present-but-`undefined` value no longer trips it).
- **Name present (even `null`/`undefined`) → use the value, normalizing `undefined → null`.** An explicitly-supplied nothing is a value (`where x = null` — a fail-closed filter), and `null` keeps the resolved condition clean serializable JSON. `resolveBindings`/`resolveLensBindings` still leave **absent** keys as tokens (partial resolution unchanged).
- **`toPrisma` / `toSql` reject a surviving `{ bind }` token** with an explicit "resolve bindings before compiling" error, instead of silently emitting `value: undefined`.

## 2.11.0 — context bindings

Context bindings: runtime-bound values in rules and narrowings (`{ bind }`), so a `where`/value can reference tenant context (e.g. the current tenant) instead of a baked literal or a non-serializable closure. A bind **preprocesses into the lens** — resolve into the chain's `where`/`sources` first, then `applyLens`/`toPrisma`/`toSql`/`sourceQueries`/`projectByPath` consume a concrete lens **unchanged**, so the whole feature is additive. Full scope + design: `tickets/FEAT-004`.

**Condition-level:**

- **`{ bind }` value source** — a third arm of `ValueSource` (`{ value } | { path } | { bind }`), valid in any value position. Resolved from a `bindings` map at execution; a referenced-but-missing bind throws.
- **`check(rule, data, { bindings })`** resolves binds during evaluation.
- **`requiredBindings(condition)`** → the `Set<string>` of bind names a condition needs.
- **`resolveBindings(condition, bindings)`** → partial / progressive: substitutes covered binds, leaves uncovered ones as tokens.

**Lens-level (preprocess into the lens):**

- **`resolveLensBindings(lensOrNarrowing, bindings)`** — resolve binds across the chain's `where`/`sources` (relations + mapDefaults), returning a new concrete lens. Partial-safe, non-mutating.
- **`lensRequiredBindings(lensOrNarrowing)`** → `Set<string>` of names the lens needs; `parent:` refs collapse to base names. Pass `narrowing.parent` to see the names a child must not collide with.
- **`validateBindNames(narrowing)`** (run by `validateNarrowing`) — bind names are unique across a chain; a re-declared name **errors**. Reference an inherited binding read-only as **`parent:name`**.

**Out of scope:** `seal` dropped (the server is the sole executor — no off-server handoff to seal); serialization-by-ref is its own follow-up (INFRA-016) and the binding path doesn't need it.

## 2.8.0

Builder-surface primitives on the lens: a leak-safe exposed surface and a rule
source/target classifier.

### `exposedSurface(lensOrNarrowing) → Lens`

The total exposed surface of a (possibly narrowed) lens, **as a Lens** (maps
intact — the navigable graph), not a projection. Every model reachable from the
anchor through visible relation/bridge edges, with the full narrowing applied —
root at the anchor, path-specific along declared relation paths, `mapDefaults`
everywhere else — unioned per model. A field appears iff it is visible on at
least one reachable, narrowed path; fields hidden on every path (including those
hidden only by `root`) are absent, so it never exposes the raw, un-narrowed lens.
`where` is dropped, the enum registry carries only exposed values, and bridges
that touch an unexposed surface (no surviving bridge-field) are eliminated.
Cycle-safe, so recursive schemas (`User → Org → members(User) → …`) terminate.

This is the **server→client** builder surface. (A `where`-preserving collapse for
a server→subtenant handoff — `seal` — is planned separately.) Contrast with
`projectByPath`, which returns a path-keyed *view* (graph flattened).

### `describeRule(rule, lensOrNarrowing) → RuleDescription`

Static classification of a rule against a lens:

```ts
{
  sources: string[],          // map (source) names the rule's fields touch
  bridgesCrossed: boolean,    // any path crosses a bridge into another source
  supportedTargets: RuleTarget[], // check / toPrisma / toSql that can run it
  violations: string[],       // field paths that don't resolve through the lens
}
```

A bridge-crossing rule is `check()`-only (`toPrisma`/`toSql` can't join across
sources — hydrate foreign rows with `buildBridgeDictionary` and evaluate in
memory). `supportedTargets` intersects per-operator catalog support with bridge
and windowing restrictions (`toSql` never compiles a window; `toPrisma` only the
extremal array rewrite). For the full security gate use `checkRuleAgainstLens`.

## 2.7.0

Two additions: a **pre-window filter** stage on windowed rules, and **catalog
reflection** coverage for the 2.6 date/window primitives.

### Pre-window `filter`

Windowing now runs **filter → order → skip → take** before the predicate, so a
rule can scope *which rows enter the window* independently of the predicate it
tests. `filter` is a `Condition` on `WindowFields` (array and aggregate rules).

```ts
// "Of the user's COMPLETED bookings, the most recent one was > 30 days ago."
{
  field: 'bookings',
  filter: { field: 'status', operator: 'equals', value: 'completed' },
  orderBy: [{ field: 'completedAt', dir: 'desc' }],
  take: 1,
  arrayOperator: 'all',
  condition: { field: 'completedAt', dateOperator: 'before', value: { ago: { days: 30 } } },
}
```

Without the filter, `take: 1` would select the latest booking of *any* status.
The filter is evaluated by `check` per element (full support). Compilation is
**check-only for now**: `extremalRewrite` bails when a `filter` is present, so
`toPrisma`/`toSql` throw the "evaluate with check()" error rather than miscompile
a filtered window. Compiling a filtered window to a filtered `every`/`some` is a
candidate for a later release.

### Catalog reflection for 2.6 operators

The builder-facing operator catalog now reflects the 2.6 date/window features it
was missing:

- New `ValueShape` **`dateWindow`** for `within` — distinct from `dateRange`.
  Previously `within` reported `dateRange` (a two-endpoint literal pair), which
  contradicted the validator (it requires a single period/rolling expression).
- **`acceptsExpr`** flag on date catalog entries — marks operators that accept
  structured date expressions (`{ ago: { days: 30 } }`, `{ this: 'month' }`, …)
  in addition to / instead of literal dates. True for all date operators except
  `dayIn`/`dayNotIn`.
- **`WINDOW_SELECTOR`** + `getWindowSupport(ruleType, target)` + `WindowSupport`
  — reflect the windowing fields and per-(ruleType × target) support: `check`
  full; `toPrisma` extremal for array, none for aggregate; `toSql` none.

A new `test/operatorCatalog.integrity.test.ts` enforces that every operator in
the `Operator`/`DateOperator`/`ArrayOperator` enums has a catalog entry (and no
extras), every date operator declares an explicit `acceptsExpr`, and the window
support matrix covers every rule-type × target — so future operator additions
can't silently skip the reflection.

## 2.6.0

Two additive primitives: relative/calendar **date expressions** and an ordered
**windowing** selector.

### Date expressions + `within` operator

`DateRule.value` now accepts structured, serializable date expressions. Positive
magnitudes only — direction lives in the keyword. Units are dayjs words
(`day`/`week`/`isoWeek`/`month`/`quarter`/`year`/`hour`/`minute`/`second`).

- **Point** (with `before`/`after`/`onOrBefore`/`onOrAfter`, or `between` endpoints):
  `{ ago: { days: 30 } }`, `{ ahead: { months: 2 } }`, `{ start: <period> }`, `{ end: <period> }`
- **Range** (with the new **`within`** operator): `{ this: 'month' }`, `{ last: 'week' }`,
  `{ next: 'quarter' }`, and rolling windows `{ ago: {…} }` / `{ ahead: {…} }`
- Bare period + `before`/`after` ⇒ implied edge (`before`→start, `after`→end).

```ts
// "more than 30 days ago"
{ field: 'completedAt', dateOperator: 'before', value: { ago: { days: 30 } } }
// "this month"
{ field: 'completedAt', dateOperator: 'within', value: { this: 'month' } }
```

`now` is an explicit evaluator input (no implicit `Date.now()`); `check`/`toPrisma`/`toSql`
throw when a relative/period expression is used without it. `timeZone` (default
`'UTC'`) and `weekStart` (default `'monday'` → isoWeek) are per-call options on the
existing options bags. Compilers resolve expressions to concrete `Date` bounds at
compile time, so all three targets compare the same instant.

### Windowing selector (`orderBy` / `take` / `skip`)

Array and aggregate rules accept an ordered-window selector that runs before the
predicate (pipeline: order → skip → take):

```ts
// "user whose last booking was more than 30 days ago"
{
  field: 'bookings',
  orderBy: [{ field: 'completedAt', dir: 'desc' }],
  take: 1,
  arrayOperator: 'all',
  condition: { field: 'completedAt', dateOperator: 'before', value: { ago: { days: 30 } } },
}
```

Empty-window semantics are author-driven (`all` is vacuously true; `atLeast: 1`
requires existence). `toPrisma` compiles the **extremal** case (`take: 1`, single
`orderBy`, monotonic condition on that field, aligned direction) by rewriting to
`every`/`some` — e.g. the rule above → `{ bookings: { every: { completedAt: { lt:
<now-30d> } } } }`. Other windowed rules (`take > 1`, `skip`, multi-key order,
non-monotonic/misaligned conditions) and all `toSql` windowing throw a clear
"unsupported; evaluate with check()" error rather than miscompile.

## 2.5.0

**Breaking:** `projectNarrowing` removed. `projectByPath` is the projection primitive.

The flat `FieldMapSet` shape `projectNarrowing` returned was structurally lossy — it couldn't represent "User looks different at `Post.author` vs `Post.editor`" when two sibling relation paths targeted the same model. Every attempt to pick a sibling-collapse semantic was wrong-by-shape: 2.2 chose intersection (silent ∅), 2.3 chose union (silently leaked sibling-only fields — a security regression for consumers using projection as an access whitelist), 2.4 reverted to intersection and added `projectByPath` alongside. 2.5 commits to path-keyed as the only projection primitive.

### Migration

```ts
// Before (≤ 2.4)
import { projectNarrowing } from '@inixiative/json-rules';
const projected = projectNarrowing(narrowing);
projected.maps.prisma.models.User.fields.email;        // model-keyed
projected.maps.prisma.enums?.UserRole;                  // separate registry
projected.bridges;                                      // pruned bridges array

// After (3.0)
import { projectByPath } from '@inixiative/json-rules';
const projection = projectByPath(narrowing);
projection.get('User')?.fields.email;                   // path-keyed (lens anchor here)
projection.get('User')?.fields.role?.values;            // enum values inlined per field per visit
// no separate `bridges` field — the bridge-key field's presence at each visit is the truth
```

Each key in `PathProjection` is the dotted path from the lens anchor (e.g. `"User"`, `"User.posts"`, `"User.posts.author"`). Composition at each visit: path-specific picks/omits/enumPicks/enumOmits (chain-intersected) ∩ `mapDefaults[X].models[Y]` for the target model (chain-intersected) ∩ `mapDefaults[X].enums` registry narrowing. Sibling paths to the same model stay independent — no leakage.

### What this fixes

- Sibling collapse on shared targets — `Post.author: { picks: ['name'] }` and `Post.editor: { picks: ['id'] }` now correctly project two independent visits, not a collapsed single User entry.
- Per-path enum divergence — `User.role` picks `['admin']` at root and `['member']` via `posts.author` projects two visits with distinct allowed values.
- Per-path `where` clauses — each visit carries the `where` clauses anchored at that path.

### Notes

- `resolveVisit`, `checkRuleAgainstLens`, `applyLens` were already path-correct via `relPath` descent. Unchanged.
- `validateNarrowing` unchanged.
- The pre-2.5 bridge-pruning logic (drop the `bridges[]` array entry when its key field was narrowed away) doesn't have a direct equivalent — `projectByPath` doesn't return a bridges array. The bridge-key field's presence at each visit is the truth; consumers walking the projection see what's reachable.
- See [docs/LENS.md §10](./docs/LENS.md) for the full API.

## 2.4.0

`projectByPath` — path-keyed lens projection. Also reverts 2.3.0's `projectNarrowing` sibling semantics back to 2.2's intersection.

### Why

`projectNarrowing` returns a flat `FieldMapSet` keyed by `(map, model)`. That shape cannot represent "User looks different at `sourceUser` vs `targetUser`" — when two sibling relation paths target the same model, the model-keyed output forces a single answer. 2.2 made that answer intersection (silently empty); 2.3 made it union (silently leaks sibling-only fields across paths). Both are wrong-shape for per-path consumers (validation whitelists, SDK schema generation, search-field enumeration). Neither was a real fix.

### `projectByPath(lensOrNarrowing) → Map<dottedPath, ProjectedVisit>`

Path-keyed and lossless. Each `dottedPath` (e.g. `"Inquiry"`, `"Inquiry.sourceUser"`, `"Inquiry.targetUser"`) gets its own `ProjectedVisit`:

```ts
type ProjectedVisit = {
  mapName: string;
  modelName: string;
  fields: Record<string, FieldMapEntry>;  // narrowed at THIS visit (enum values inlined)
  whereClauses: Condition[];              // collected at THIS visit
};
```

Composition at each visit: path-specific picks/omits/enumPicks/enumOmits (chain-intersected) ∩ `mapDefaults[X].models[Y]` for the target model (chain-intersected) ∩ `mapDefaults[X].enums` registry narrowing. Implemented on top of `resolveVisit` (which has been path-correct since 2.1).

```ts
import { projectByPath } from '@inixiative/json-rules';

const projection = projectByPath({
  parent: postLens,
  root: {
    relations: {
      author: { picks: ['name'] },
      editor: { picks: ['id'] },
    },
  },
});

projection.get('Post.author')!.fields;   // { name: ... }              — no editor.id leak
projection.get('Post.editor')!.fields;   // { id: ... }                — no author.name leak
```

For consumers needing to enumerate searchable / validatable paths through a lens, walk the projection:

```ts
const paths: string[] = [];
for (const [dottedPath, visit] of projection) {
  for (const [field, entry] of Object.entries(visit.fields)) {
    if (entry.kind === 'scalar' || entry.kind === 'enum') {
      paths.push(`${dottedPath}.${field}`);
    }
  }
}
```

### `projectNarrowing` reverted to 2.2 intersection

2.3's sibling-union behavior is removed. When two sibling paths target the same model, the model-keyed projection again intersects their picks (conservative — fails closed, never surfaces a path that wasn't declared at every reaching path). This is still lossy for per-path questions; consumers wanting per-path accuracy should use `projectByPath`. `projectNarrowing` remains useful as a "type surface (lowest common denominator)" view.

### Migration

- If you used `projectNarrowing` and depended on 2.3's union of sibling paths (rare — the union behavior was permissive in a way that would surprise most callers), switch to `projectByPath` and walk per-path.
- If you used `projectNarrowing` in 2.2 style (single-relation lenses, mapDefaults), no change needed — same behavior restored.
- New code that enumerates paths through a lens (validation, SDK schema, search): use `projectByPath`.

## 2.3.0

Bug fix in `projectNarrowing`: sibling relation paths pointing at the same model no longer collapse via intersection.

### What was wrong

`projectNarrowing` keyed its per-model accumulator by `${mapName}::${modelName}`. Two sibling relations to the same target (e.g. `Post.author` and `Post.editor`, both `→ User`) wrote to the same `prisma::User` accumulator, intersecting their `picks` and often producing an empty field set.

Per-visit resolution (`resolveVisit`, used by `checkRuleAgainstLens` and `applyLens`) was already path-correct — it descends `narrowing.root` via the visit's `relPath`, so per-visit semantics weren't affected. The bug was contained to the flat-projection output.

### What changed

- Path-specific narrowings now accumulate per `${mapName}::${dottedPath}` (each sibling path gets its own key). Chain composition WITHIN a path still intersects (monotonic restriction is unchanged).
- The projected `FieldMapSet` is still flat (model-keyed). To collapse sibling paths down to one model entry, the projection takes the **union** across sibling paths: a field is visible in the projection iff it's visible at *some* path that reaches the model.
- `mapDefaults[X].models[Y]` still applies everywhere `Y` is reached in map `X` and intersects with the path union — applies-everywhere narrowing still bites in the projection.

### Example

```ts
// Post.author -> User, Post.editor -> User (multiRelMap)
const n: LensNarrowing = {
  parent: postLens,
  root: {
    relations: {
      author: { picks: ['name'] },
      editor: { picks: ['id'] },
    },
  },
};
const out = projectNarrowing(n);
// 2.3: out.maps.prisma.models.User has BOTH name AND id (union across sibling paths)
// pre-2.3 bug:  prisma::User acc intersected ['name'] ∩ ['id'] = {} — User vanished
```

For path-specific views into a descended model (where the AI/builder needs to know "at *this* path, only X is visible"), use `resolveVisit(policy, mapName, modelName, relPath)` directly — that's been path-correct since 2.1.

## 2.2.0

Structural cleanup of `LensNarrowing`. The path-specific anchor and per-map applies-everywhere defaults now live as separate top-level fields — `root` and `mapDefaults` — replacing the dual-purpose `maps` dictionary and the root-level `where` outlier. Composition semantics are unchanged.

### The shape

```ts
type LensNarrowing = {
  parent: Lens | LensNarrowing;
  root?: ModelNarrowing;                         // path-specific, anchored at (lens.mapName, lens.model)
  mapDefaults?: Record<string, NarrowingDefaults>; // per-map applies-everywhere
};
```

`root` descends via `.relations` (across maps via bridges). `mapDefaults[X].models[Y]` and `mapDefaults[X].enums[E]` apply wherever Y / E is reached in map X.

### Example

```ts
// Path-specific scope at the lens anchor + everywhere-soft-delete on Comment
const narrowing: LensNarrowing = {
  parent: lens,
  root: {
    where: { field: 'tenantId', operator: Operator.equals, path: 'tenantId' },
    relations: {
      posts: { picks: ['id', 'title', 'comments'] },
    },
  },
  mapDefaults: {
    prisma: {
      models: {
        Comment: { where: { field: 'deletedAt', operator: Operator.isEmpty } },
      },
      enums: {
        UserRole: { omits: ['guest'] },
      },
    },
  },
};
```

The three `where` anchor layers now read as:

- `root.where` — root visit of the lens anchor
- `mapDefaults[X].models[Y].where` — wherever Y appears in map X
- `root.relations[R]...where` — only when the rule descends through R

### Strictness expansion: enum validation

`validateNarrowing` now applies the same monotonic-restriction check to enum narrowing that 2.1 already applied to picks/omits. Per-field `enumPicks/enumOmits` are checked against same-layer + ancestor `mapDefaults[X].enums[type]`, same-layer + ancestor `mapDefaults[X].models[Y].enumPicks/enumOmits[field]`, and ancestor's same-position narrowings. Narrowings that previously silently composed to a tighter set than declared now throw at construction.

### Internal cleanup that came with it

`validatePathNarrowing` now derives per-visit defaults from the chain on each hop — cross-map / cross-model descent picks up the right `mapDefaults[targetMap].models[targetModel]` per visit, fixing a pre-existing bug where the lens anchor's defaults were applied at every descended model. The "lens-level where: anchored to root" special case in `policy.ts` is gone; root wheres now flow through the same per-visit accumulator as everything else.

## 2.1.0

Major lens v2.1: schema-narrowing + data-narrowing as first-class primitives, with composition that respects anchoring instead of blindly AND-ing at root.

**Why this matters:** v2.1 turns the lens into a real containment layer for less-trusted callers — LLM agents, customer-facing UIs, third-party integrations. Schema narrowing (`picks` / `omits` / `enumPicks` / `enumOmits`) makes restricted fields *invisible*; the rule author literally can't reference them. Data narrowing (`where`) anchors row-scope constraints to the model they describe, so a `Comment.deletedAt IS NULL` scope travels into the comment subtree of a user's rule instead of being blindly AND'd at the root. Composition across the chain is pure intersection — no narrowing can re-add what a parent removed. Hand a caller a narrowed lens, let them author whatever rule they like, and the lens enforces the boundary at compile time.

### Breaking (type-level)

- **`FieldMap` shape changed** from `Record<string, ModelEntry>` to `{ models: Record<string, ModelEntry>; enums?: Record<string, readonly string[]> }`. Every consumer of `FieldMap` needs to access models via `map.models[X]` instead of `map[X]`. Required to give each FieldMap its own enum registry (avoids cross-source enum namespace collision) and to keep room for future schema-level additions.
- **`LensNarrowing.constrains` renamed to `LensNarrowing.where`.** Same shape, name change. The renaming reflects the filter-first semantic explicitly — the field is a SQL-like `where` clause that scopes which rows are in scope, not a generic constraint. Migration: `find/replace constrains → where` in narrowing declarations.

### Lens narrowing v2.1

Two distinct kinds of narrowing now live in `MapNarrowing`:

- **Schema narrowing** (controls what's visible in the type surface): `picks`, `omits`, `enumPicks`, `enumOmits`. SDK/AI cannot reference narrowed-away fields or enum values.
- **Data narrowing** (controls which rows are in scope): `where`. Filter-first semantic — anchored to the model it describes, NOT blindly AND'd at root.

New shape:

```ts
type FieldMap = {
  models: Record<string, ModelEntry>;
  enums?: Record<string, readonly string[]>;
};

type ModelDefaultNarrowing = {
  picks?, omits?, enumPicks?, enumOmits?,
  where?: Condition;   // no `relations` — relations are path-specific
};

type ModelNarrowing = ModelDefaultNarrowing & {
  relations?: Record<string, ModelNarrowing>;
};

type EnumNarrowing = { picks?, omits? };

type MapNarrowing = {
  models: Record<string, ModelNarrowing>;     // path-specific
  defaults?: {                                 // applies-everywhere
    models?: Record<string, ModelDefaultNarrowing>;
    enums?: Record<string, EnumNarrowing>;
  };
};
```

Composition: pure intersection across all layers. Each chained narrowing further restricts the surface.

### Center-of-gravity: `src/lens/policy.ts`

New internal `resolvePolicy(lensOrNarrowing)` + `resolveVisit(policy, mapName, modelName, relPath)` resolver. Single source of truth for "what's visible / what's allowed / what wheres apply" at any model visit. `checkRuleAgainstLens`, `applyLens`, and `validateNarrowing` all use it instead of reimplementing composition.

### Anchored `where` composition (`applyLens` rewrite)

`applyLens` is now AST-aware. Walks the user rule and injects `where` clauses at the correct anchor point in the rule tree:

- Root-level wheres (`LensNarrowing.where`, `models[rootModel].where`, `defaults.models[rootModel].where`) — AND at root.
- `defaults.models[M].where` — injected wherever the rule visits model M.
- `relations[R].where` — injected when the rule descends into relation R.

Operator-specific injection inside an `arrayRule.condition`:

- `any` / `none` / `atLeast` / `atMost` / `exactly` / `aggregate.condition`: AND injection (`{ all: [where, original] }`).
- **`all`**: filter-first via implication (`{ any: [negate(where), original] }`) so the user's "every row matches" semantic operates on the filtered set rather than rejecting out-of-scope rows. New internal `negate()` helper handles inversion using existing negative operators (`notEquals`, `notIn`, `none`, etc. + De Morgan for compound conditions). Throws clearly on `startsWith` / `endsWith` / `exactly` (no inverse in DSL).

### Path-aware `checkRuleAgainstLens`

Walks the narrowing tree per-path alongside the user rule, instead of validating against a flat projected set. Same model reached via different paths (e.g. `User.manager` vs `User.posts.author`) honors per-path narrowings independently.

### Enum value validation

`checkRuleAgainstLens` rejects rule values not in the resolved enum set, considering `FieldMap.enums` (registry) ∩ `FieldMapEntry.values` ∩ `defaults.enums[T]` ∩ `enumPicks/enumOmits[field]`. Covers leaf rules and nested rules inside `all`/`any`/`if`/`arrayRule.condition`.

### Strict `validateNarrowing`

Each narrowing layer can only mention fields/enum values still visible from layers above and the same layer's defaults. Picks/omits/enumPicks/enumOmits referencing already-excluded items throw clearly at construction. `relations` declared on a `ModelDefaultNarrowing` throws (runtime safety net for type-bypass). `where` clauses validate against the model they anchor to.

### `projectNarrowing` composition fix

The pre-2.1 last-write-wins bug (multiple narrowings of the same model with overlapping picks would erase prior fields) is fixed. Composition is intersection across all layers — each layer further restricts.

### Source hygiene test

New `test/sourceHygiene.test.ts` rejects invisible control characters (NUL, etc.) in source files — caught one such byte that was hiding in the v2.1 work before commit.

### Tests added (130+)

- `v2_1.composition.test.ts`, `v2_1.defaults.test.ts`, `v2_1.enumNarrowing.test.ts` — schema narrowing + defaults composition
- `v2_1.validateNarrowing.test.ts` — strict inheritance rules
- `v2_1.pathAware.test.ts` — same-model-different-path narrowing
- `v2_1.anchoredConstrains.test.ts` — per-operator anchored where injection
- `v2_1.enumValueValidation.test.ts` — rule value enum membership
- `v2_1.deepPathLockdown.test.ts` — narrowed-away paths rejected
- `v2_1.arrayOpNarrowingSemantics.test.ts` — end-to-end array operator semantics with real data

667 total tests pass, typecheck + lint clean.

## 2.0.3

Hardening note from external review: the `conditionTouchesBridge` guard added in 2.0.1/2.0.2 stopped at outer field paths and did not recurse into `arrayRule.condition` or `aggregate.condition`. A bridge field hidden inside `some`/`every`/`none`/`aggregate` sub-conditions, under an `if`/`then`/`else`, still corrupted the implication semantics — silently dropping branches.

### Fixes

- **`toPrisma` and `toSql` `conditionTouchesBridge` walkers** now recurse into the nested `condition` of `arrayRule` and `aggregate` rules, flipping the model context to the relation target (via a new `resolveRelationTargetModel` helper). A bridge anywhere in the if-clause subtree — at any depth — now triggers the over-fetch (`{}` / `'TRUE'`).

### Tests added (5)

- `test/bridgeIfThen.nestedSubCondition.test.ts` — bridge inside `if`/`then` `arrayRule.condition`, bridge buried two levels deep inside an `all` inside `arrayRule.condition`, toSql guard-catches-before-throw case.

## 2.0.2

Second hardening pass — fixes the round-3 review findings: ESM consumers were broken in 2.0.0/2.0.1, plus three more silent miscompiles symmetric to (or missed by) the 2.0.1 fixes.

### Fixes

- **ESM build broken for Node consumers** — `dist/index.js` emitted `import { get, ... } from 'lodash'`, which fails at runtime because lodash is CJS-only and provides no named ESM exports. Switched all source imports from `lodash` to `lodash-es` and bundled it (dropped from tsup `external`) so both ESM and CJS artifacts are self-contained. CJS consumers no longer get an `ExperimentalWarning` from require()-ing an ES Module.
- **`toSql` bridge if/then under-fetch** — mirror of the 2.0.1 toPrisma fix; bridge predicates compile to `'TRUE'`, then `NOT(TRUE) OR then` collapses to `then`, silently dropping branches in the `else` variant. `toSql/logical.ts` now applies the same `conditionTouchesBridge` guard across `if` / `then` / `else` and emits `'TRUE'` (over-fetch) when any sub-clause hits a bridge.
- **`else: false` was silently skipped** — `condition.else` truthiness checks in `check.ts`, `toPrisma/logical.ts`, and `toSql/logical.ts` meant `else: false` (a legal deny-branch condition) was treated as no-else. Now use `!== undefined`. `toPrisma` also handles `then: false` / `else: false` by emitting the same match-nothing pattern that `buildAny` uses for empty arrays (instead of letting `buildCondition(false)` throw).
- **`toPrisma` `some`/`every`/`none` used parent model for inner conditions** — `buildArrayLeafFilter` passed `options` unchanged into the inner `buildCondition`, so JSON-path and bridge detection misfired against the parent model rather than the relation target. Now resolves the relation target via `resolveRelationTarget` and threads `{ ...options, model: targetModel }` into inner calls.

### Dependency changes

- `lodash` removed from runtime dependencies.
- `lodash-es` added as a devDependency (bundled, not a runtime dep).
- `@types/lodash` → `@types/lodash-es`.

### Tests added (12)

- `test/toSql.bridgeIfThen.test.ts` (5)
- `test/elseFalse.test.ts` (4)
- `test/toPrisma.relationModelContext.test.ts` (3)

ESM/CJS smoke tests via `node` verify both artifacts import cleanly.

## 2.0.1

Hardening release surfaced by two adversarial review rounds. No API changes; all fixes are bug fixes or new loud-failure paths replacing prior silent miscompiles.

### Fixes

- **`toPrisma` if/then/else with bridge sub-clauses** — when any of `if`/`then`/`else` referenced a bridge field, the implication encoding `NOT(if) OR then` collapsed in Prisma (because `NOT: {}` is match-nothing), silently dropping the `then` or `else` branch and producing wrong query plans. `buildIfThenElse` now detects bridge-tainted sub-clauses via `conditionTouchesBridge` and short-circuits to `{}` (over-fetch), letting the caller's `check()` filter precisely.
- **`toPrisma` `FieldMapSet` without `mapName`** — `normalizeOptions` silently passed a `FieldMapSet` through as if it were a `FieldMap`, producing queries lacking JSON-path detection and bridge handling. Now throws `toPrisma: 'map' is a FieldMapSet — 'mapName' is required`.
- **`buildBridgeDictionary` reversed-endpoint silent dedup** — the convention is endpoint[0] = "one" side, endpoint[1] = "many" side; reversed bridges produced wrong `isList` flags in stitching AND silently deduped rows via `keyBy`. Added `keyByUnique` helper that throws on duplicate `on` values with a fix hint; documented the convention on `Bridge` via JSDoc.
- **`buildBridgeDictionary` null FK values** — many-side rows with `null`/`undefined` `on` values were grouped under string keys `'null'`/`'undefined'` by lodash `groupBy`, creating spurious joins. Now filtered before grouping.
- **`check()` `arrayOperator` over primitive arrays** — `all`/`any`/`none`/`atLeast`/`atMost`/`exactly` over a primitive-only array threw, breaking the `boolean | string` contract and allowing a rule-driven crash of the caller process. Now returns a descriptive error string (respects `condition.error` override).

### Tests added (19)

- `test/toPrisma.bridgeIfThen.test.ts` (5)
- `test/toPrisma.fieldMapSet.test.ts` (4)
- `test/buildBridgeDictionary.reversed.test.ts` (2)
- `test/buildBridgeDictionary.nullKey.test.ts` (2)
- `test/check.primitiveArray.test.ts` (6)

## 2.0.0

First version of the **Lens** primitive — schema-aware view layer with cross-source bridges and recursive narrowings. New compile-time boundary semantics in `toPrisma` and `toSql`. Operator catalog as canonical source of operator/target/kind/value-shape facts. `pg` removed from runtime dependencies.

### Breaking (type-level)

- `FieldMapEntry.kind` widened from `'scalar' | 'object' | 'enum'` to include `'bridge'`. Exhaustive `switch (kind)` consumers without a `default` will fail TS narrowing — handle the new kind or default to ignore.
- `BuildOptions.map` widened from `FieldMap` to `FieldMap | FieldMapSet`. Code that passed `options.map` straight to functions typed as `FieldMap` will need a cast or normalization (or use the new `mapName` field, which triggers automatic resolution at the toPrisma entry).
- `FieldMapSet` restructured from `Record<string, FieldMap>` to `{ maps: Record<string, FieldMap>; bridges?: Bridge[] }`. Bridges live declaratively on the set instead of being a separate argument.
- `stitchFieldMaps` signature changed from `(set, bridges)` to `(set)` — bridges are read from `set.bridges`.
- `BridgeEndpoint` now requires `on: string` — the field on this endpoint that participates in the join.
- `RuleValidationTarget` removed; `RuleTarget` (from `operatorCatalog`) takes its place. Same string union.
- `check(rule, data)` third arg is now an options bag `{ context? }` instead of a raw context value.

No runtime behavior changes for callers not using the new primitives.

### Lens primitive

- **`Lens`** — `FieldMapSet & { mapName: string; model: string }`. Pure schema; no runtime data. Single sanctioned construction path is `createLens({ maps, bridges?, mapName, model })` which stitches bridges internally.
- **`FieldMapSet`** — `{ maps, bridges? }` declarative shape; multi-source schemas express cross-source edges inline.
- **`Bridge`** — bi-directional edge between two `(fieldMap, model, on)` endpoints with `cardinality: 'oneToOne' | 'oneToMany'`. Stitched as `kind: 'bridge'` pseudo-fields on each endpoint model.
- **`LensNarrowing`** — recursive tree: `parent` → `maps[name].models[name]` with `picks`/`omits`/`relations`. Children narrow further only. Lens-level `constrains?: Condition` ANDs into any rule evaluated against the lens.
- **`applyLens(rule, narrowing)`** — composes chain constraints with the user rule: `{ all: [...chainConstraints, rule] }`. The rule-side composer.
- **`projectNarrowing(lens)`** — produces the effective `FieldMapSet` after applying the narrowing chain. The schema-side composer.
- **`checkRuleAgainstLens(rule, lens)`** — walks rule AST, returns `{ ok, violations }` against the projected surface; context-aware (inner conditions resolve against relation target, not lens root).
- **`validateNarrowing(narrowing)`** — structural + parent-chain cascade rules; validates `constrains` paths.
- **`stitchFieldMaps(set)`** — injects bridges into a FieldMapSet's maps. Validates `on` references a real field per endpoint; rejects self-bridges.
- **`buildBridgeDictionary(set, rawData)`** — utility for callers: takes raw foreign arrays, returns dicts keyed by each endpoint's `on` field, nested map → model → on → identifier. 1-1 via `keyBy`, 1-many via `groupBy`. Supports the same model on multiple bridges with different `on` fields.

### Operator catalog (new)

- **`OPERATOR_CATALOG`** — canonical `Record<Operator | DateOperator | ArrayOperator, { kinds, targets, valueShape }>` across `FIELD_OPERATOR_CATALOG`, `DATE_OPERATOR_CATALOG`, `ARRAY_OPERATOR_CATALOG`. `validate.ts` reads exclusively from the catalog; per-operator switches in validate replaced with `getValueShape` + `isOperatorSupportedForTarget` lookups.
- **`FieldKind`** — `String | Boolean | Int | BigInt | Float | Decimal | DateTime | Json | Bytes | Enum`.
- **Kind groups** — `NUMERIC_KINDS`, `ORDERABLE_KINDS`, `STRINGY_KINDS`, `EQUATABLE_KINDS`, `ALL_KINDS`. `Json`/`Bytes` excluded from `EQUATABLE_KINDS`.
- **`ValueShape`** — `'none' | 'scalar' | 'ordered' | 'array' | 'string' | 'pattern' | 'range' | 'dateValue' | 'dateRange' | 'dayList' | 'count' | 'predicate'`. The picker-layout contract for FE consumers.
- **Helpers** — `getOperatorsForKind(kind, target?)`, `getArrayOperators(target?)`, `getValueShape(op)`, `isOperatorSupportedForTarget(op, target)`, `isAggregateSingleOperator(op)`, `isAggregateRangeOperator(op)`. All exported.

### Engine

- **`check(rule, data, options?)`** — options bag `{ context? }`. Propagates through recursive helpers (`all`/`any`/`checkArray`/`checkAggregate`/`checkIfThenElse`).
- **Root-array `check()`** — when `data` is an array, the rule must be a tree of `all`/`any` whose leaves are fieldless `ArrayRule`s. Validated upfront via `validateRootArrayShape`; `ArrayRule.field` is optional. `toPrisma`/`toSql` compilation of fieldless `ArrayRule`s is not yet implemented.
- **Bridge keys at eval time** — engine walks paths via plain `lodash.get`; foreign rows attached under `<fieldMap>:<Model>` keys on data work without any lens-aware resolution. 1-many bridges produce arrays; intermediate-index path resolution works (`'crm:Event.0.x'`), no-index intermediate returns undefined (documented).

### Compile-target changes

- `toPrisma`: emits `{}` (Prisma "match anything") for any predicate whose field path hits a bridge. No-op in AND, over-fetches in OR. Caller follows up with in-memory `check()` against hydrated cross-source data.
- `toPrisma`: normalizes `BuildOptions.map` at entry — if `mapName` is set, resolves `(map as set)[mapName]` to a single FieldMap.
- `toSql`: emits `'TRUE'` for any rule whose field path hits a bridge.

### Dependencies

- **`pg` removed entirely.** Was an optional peerDependency in 1.3.4 but the bundled artifact still imported `escapeIdentifier from 'pg'`, breaking consumers. The one-line identifier escape is now inlined in `src/toSql/escape.ts`. `@types/pg` also dropped.
- Runtime deps: `dayjs`, `lodash`. Nothing else.

### Hardening (adversarial review fixes)

- `stitchFieldMaps` validates `BridgeEndpoint.on` references a real field on the endpoint model; rejects self-bridges.
- `projectNarrowing` clones `bridges` (was aliased by reference).
- `checkRuleAgainstLens` is context-aware — paths in `arrayRule`/`aggregate` conditions resolve against the relation target.
- `validateFieldMapSet` skips bridge entries (stitched outputs no longer fail validation for containing `:`).
- `getRoot` / `collectChain` / `applyLens` detect cycles in narrowing parent chains via a visited set; throw clearly instead of looping.
- `StrictArrayRule.field` optional (matches relaxed `ArrayRule`).
- `applyLens` uses `!== undefined` check on `constrains`, so `constrains: false` (deny-all) is preserved.

## 1.3.4

- Move `pg` to optional peerDependency, fix dayjs ESM imports. **Broken**: bundle still imported `pg` at runtime. Fixed in 2.0.0.

## 1.3.3 and earlier

See git history.
