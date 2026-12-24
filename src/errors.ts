import { isPlainObject } from 'es-toolkit';
import { resolveFuzzy } from './engineGlobals';
import type { MapHop } from './fieldMap/walk';
import type { FuzzyConfig } from './fuzzy';
import {
  AGGREGATE_MODES,
  CONTAINS_OPERATORS,
  LIST_OPERATORS,
  ORDERED_OPERATORS,
  RANGE_OPERATORS,
  VALUE_AGGREGATE_MODES,
} from './operatorCatalog';
// Error texts every rail raises the same way.

/** A rule kind a compiler compiles only with a field (check() also takes a root array). */
export const fieldlessArrayError = (target: 'toSql' | 'toPrisma'): Error =>
  new Error(`${target}: ArrayRule.field is required (fieldless arrayOps are check-only)`);

/** An operator the catalog doesn't list in its family. */
export const unknownOperator = (operator: unknown, family: string): Error =>
  new Error(`Unknown ${family} operator: ${String(operator)}`);

/** A counting array operator with no count. */
export const countRequired = (operator: string): Error => new Error(`${operator} requires a count`);

/** A window date operator against a single point instead of a range expression. */
export const rangeExprRequired = (operator: string): Error =>
  new Error(
    `${operator} requires a range date expression (a period or rolling window), not a single point`,
  );

/** A period date expression naming no period unit. */
export const unknownPeriodUnit = (unit: unknown): Error =>
  new Error(`Unknown period unit '${String(unit)}'`);

/** A counting or element-wise array operator with no condition. */
export const conditionRequired = (operator: string): Error =>
  new Error(`${operator} requires a condition to check against array elements`);

/** Comparing a to-one relation as a value. */
export const relationNotValue = (field: string): Error =>
  new Error(
    `'${field}' is a relation: it exists or not; compare its fields with '${field}.<field>'.`,
  );

/** A to-many relation compared as a value: it is rows, which an array operator reads. */
export const relationsNotValue = (field: string): Error =>
  new Error(
    `'${field}' is a list of rows: compare it with an arrayOperator (any / all / none / empty / atLeast …).`,
  );

/** An operator that reads one value, on a list of them. */
export const listNotValue = (operator: string, field: string): Error =>
  new Error(
    `'${operator}' does not apply to the list '${field}': it compares whole, or test a member with 'contains'.`,
  );

/** A comparison of dates in a Json column, which keeps them as text. */
export const jsonDateNotCompiled = (target: string, field: string): Error =>
  new Error(
    `${target}: '${field}' holds dates in JSON, as text the database can't compare as dates; use check(), or a DateTime column.`,
  );

/** A list `coerceType` on anything but a Json column whose type it can name. */
export const listCoerceTypeMisplaced = (coerceType: string): Error =>
  new Error(`coerceType '${coerceType}' reads a Json column tagged @json or @jsonArray.`);

/** Refuse an operator a list of plain values has no answer for, on every compiler. */
export const assertListOperator = (operator: string, field: string): void => {
  if (!LIST_OPERATORS.includes(operator)) throw listNotValue(operator, field);
};

/** Fuzzy matching (a rule's `fuzzy`, or the engine-global default) on a compiler: it has no
 *  compiled form, so the compilers refuse what check() would match fuzzily. */
export const assertNotFuzzy = (rule: { fuzzy?: unknown; operator: string }): void => {
  if (
    CONTAINS_OPERATORS.includes(rule.operator) &&
    resolveFuzzy(rule.fuzzy as boolean | FuzzyConfig | undefined)
  ) {
    throw new Error('Fuzzy matching has no compiled form — evaluate it in memory with check().');
  }
};

/** An ordered comparison or a range against a value that doesn't order — a boolean, a list or an
 *  object: check() matches nothing, and the databases order it by type (Prisma panics). */
export const assertOrderableOperand = (operator: string, value: unknown): void => {
  if (!ORDERED_OPERATORS.includes(operator) && !RANGE_OPERATORS.includes(operator)) return;
  const ends = RANGE_OPERATORS.includes(operator) && Array.isArray(value) ? value : [value];
  const invalid = ends.some(
    (end) =>
      typeof end === 'boolean' ||
      (typeof end === 'object' && end !== null && !(end instanceof Date)),
  );
  if (invalid) {
    throw new Error(
      `'${operator}' orders numbers, strings and dates; it can't compare ${JSON.stringify(value)}`,
    );
  }
};

/** An aggregate mode outside AGGREGATE_MODES. */
export const unknownAggregateMode = (mode: unknown): Error =>
  new Error(`aggregate.mode must be one of ${AGGREGATE_MODES.join(' / ')}, not '${String(mode)}'`);

/** An aggregate rule in a mode a compiler has no form for (`pick`): check() evaluates it. */
export const aggregateModeNotCompiled = (mode: unknown, target: 'toSql' | 'toPrisma'): Error =>
  new Error(
    `aggregate.mode '${String(mode)}' has no ${target}() form — evaluate it in memory with check().`,
  );

/** A value expression's aggregate mode outside VALUE_AGGREGATE_MODES. */
export const unknownValueAggregateMode = (mode: unknown): Error =>
  new Error(
    `aggregate.mode must be one of ${VALUE_AGGREGATE_MODES.join(' / ')}, not '${String(mode)}'`,
  );

/** A node that is not exactly one kind of value expression. */
export const invalidValueExpression = (path: string): Error =>
  new Error(
    `${path}: a value expression is exactly one of: { value }, { path }, { bind }, a date expression ({ ago } / { ahead } / { this/last/next } / { start/end }), an aggregate ({ field, aggregate }), if / then [/ else], or a list`,
  );

/** An aggregate value written with a comparison: the aggregate itself is the value. */
export const valueTakesNoComparison = (path: string): Error =>
  new Error(
    `${path}: an aggregate value is the aggregate itself and takes no operator or value; compare it in a rule`,
  );

/** A node that is not exactly one kind of condition. */
export const ambiguousCondition = (): Error =>
  new Error(
    'A condition is exactly one of: a field, date, array or aggregate rule, all, any, or if/then[/else]',
  );

/** A node that is neither a boolean nor an object: `null`, a number, a string, an array. */
export const invalidCondition = (): Error => new Error('Condition must be a boolean or object');

/** The error for a node conditionShape names no kind for: invalid when it is not an object at
 *  all, ambiguous when its keys name more than one kind. */
export const unrecognizedCondition = (node: unknown): Error =>
  isPlainObject(node) ? ambiguousCondition() : invalidCondition();

/** A rule a compiler can't express as check() reads it: refused, never compiled to something
 *  else. `why` says what the target would do instead. */
export const noCompiledForm = (target: 'toSql' | 'toPrisma', what: string, why?: string): Error =>
  new Error(
    `${what} has no ${target === 'toSql' ? 'SQL' : 'Prisma'} form${why ? ` (${why})` : ''}; use ${target === 'toSql' ? 'check()' : 'toSql() or check()'}.`,
  );

/** An aggregate rule compared against a column: Prisma computes the aggregate in a groupBy, whose
 *  `having` can't read a column of the row that owns the relation. */
export const aggregatePathUnsupported = (path: string): Error =>
  noCompiledForm(
    'toPrisma',
    `An aggregate rule compared against the column '${path}'`,
    "a groupBy's having can't read the parent row",
  );

/** A window (filter / orderBy / take / skip) a compiler has no form for. */
export const windowUnsupported = (target: 'toSql' | 'toPrisma'): Error =>
  new Error(
    `Windowing (filter/orderBy/take/skip) is not supported by ${target}() for this rule; evaluate with check()${target === 'toPrisma' ? ' — toPrisma compiles a filter alone and an extremal take: 1' : ''}.`,
  );

/** A to-many relation inside a plain field path: which child it reads is undefined. */
export const toManyHopError = (field: string, hop: Pick<MapHop, 'prefix'>): Error =>
  new Error(
    `'${field}' reads through the to-many relation '${hop.prefix}'; compare its rows with an arrayOperator rule on '${hop.prefix}'.`,
  );

/** The error for a path that continues past a non-Json column. */
export const pastScalarError = (field: string, column: string): Error =>
  new Error(`'${field}' continues past '${column}', which is not a Json column`);

/** A caller's input missing or malformed — the clock, the time zone, a bind's value — not the
 *  rule's or the lens's shape. */
export class UsageError extends Error {
  override name = 'UsageError';
}
