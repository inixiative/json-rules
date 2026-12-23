import { isRelationEntry } from '../fieldMap/entry';
import type { Lens, LensNarrowing } from '../lens/types';
import {
  AGGREGATE_MODE_CATALOG,
  FieldKind,
  isFieldKind,
  isValueAggregateMode,
  NUMERIC_KINDS,
} from '../operatorCatalog';
import type { AggregateValue, ValueAggregateMode, ValueType } from '../types';
import type { ValidationIssue } from '../validation';
import { isNullOverNoValues, picksOne } from '../window';
import { columnKind, needLens, resolveValuePath, rowPath } from './resolveValuePath';
import { refuse } from './valueTypeIssue';

// What a coerceType can read: a string as anything it parses to, a number or date as another
// number, date or string, a boolean or enum as a string (or itself). Json and Bytes coerce to
// nothing, and nothing coerces to an enum, Json or Bytes.
const COERCES_FROM: Partial<Record<FieldKind, readonly FieldKind[]>> = {
  String: ['String', 'Boolean', 'DateTime', ...NUMERIC_KINDS],
  DateTime: ['DateTime', 'String', ...NUMERIC_KINDS],
  Boolean: ['Boolean', 'String'],
  Enum: ['String'],
  ...Object.fromEntries(
    NUMERIC_KINDS.map((kind) => [kind, ['String', 'DateTime', ...NUMERIC_KINDS]]),
  ),
};

/** Whether a coerceType can read values stored as `storedKind` (an unknown kind, or the same, can). */
export const coerces = (storedKind: FieldKind | null, target: FieldKind): boolean =>
  storedKind === null ||
  storedKind === target ||
  COERCES_FROM[storedKind]?.includes(target) === true;

/** The issue for a coerceType that can't read what is stored. */
export const coerceMismatch = (storedKind: FieldKind | null, target: FieldKind): string =>
  `${storedKind} values can't be read as ${target}`;

const refuseCoercion = (storedKind: FieldKind | null, target: FieldKind, at: string): void => {
  if (!coerces(storedKind, target))
    refuse(at, 'coerce_kind_mismatch', coerceMismatch(storedKind, target));
};

// sum / avg parse Json items as an aggregate rule over a Json array does: their stored kind is
// untyped for coercion.
const declaredKindForMode = (
  mode: ValueAggregateMode,
  storedKind: FieldKind | null,
): FieldKind | null =>
  AGGREGATE_MODE_CATALOG[mode].result === 'number' && storedKind === FieldKind.Json
    ? null
    : storedKind;

const modeReadsStoredKind = (mode: ValueAggregateMode, storedKind: FieldKind): boolean => {
  const entry = AGGREGATE_MODE_CATALOG[mode];
  return entry.kinds.includes(storedKind) || entry.nonPrismaKinds?.includes(storedKind) === true;
};

/**
 * The one kind / coercion check for numeric aggregate rules (`sum` / `avg`), shared by
 * `validateRule` and `validateRuleInLens`. Returns null when valid (or when no stored kind is known
 * and no `coerceType` is given).
 */
export const numericAggregateKindIssue = (
  mode: 'sum' | 'avg',
  storedKind: FieldKind | null,
  coerceType: unknown,
  atField: string,
  atCoerce: string,
): ValidationIssue | null => {
  if (coerceType !== undefined) {
    if (!isFieldKind(coerceType))
      return {
        path: atCoerce,
        code: 'invalid_coerce_type',
        message: `coerceType must be one of: ${Object.keys(FieldKind).join(', ')}`,
      };
    if (!NUMERIC_KINDS.includes(coerceType))
      return {
        path: atCoerce,
        code: 'aggregate_kind_mismatch',
        message: `sum and avg add numbers, not ${coerceType}`,
      };
    const declaredKind = declaredKindForMode(mode, storedKind);
    if (!coerces(declaredKind, coerceType))
      return {
        path: atCoerce,
        code: 'coerce_kind_mismatch',
        message: coerceMismatch(declaredKind, coerceType),
      };
    return null;
  }

  if (storedKind === null || modeReadsStoredKind(mode, storedKind)) return null;
  return {
    path: atField,
    code: 'aggregate_kind_mismatch',
    message: `${mode} adds numbers, not ${storedKind} values`,
  };
};

// The list an aggregate reads: a to-many relation or a scalar list column.
const aggregateList = (lens: Lens | LensNarrowing, node: AggregateValue, path: string) => {
  const field = rowPath(node.field, `${path}.field`);
  const list = resolveValuePath(lens, field, `${path}.field`);
  if (list.viaList || list.entry.isList !== true)
    refuse(
      `${path}.field`,
      'aggregate_needs_list',
      `'${node.field}' is not a list; an aggregate reads a list`,
    );
  return { field, list };
};

// The kind of the items an aggregate reads: `aggregate.field` on each related row, or each
// value of a scalar list.
const itemKindOfAggregate = (
  lens: Lens | LensNarrowing,
  node: AggregateValue,
  path: string,
): FieldKind | null => {
  const { field, list } = aggregateList(lens, node, path);
  const itemField = node.aggregate.field;
  if (!isRelationEntry(list.entry)) {
    if (itemField !== undefined)
      refuse(
        `${path}.aggregate.field`,
        'invalid_aggregate_field',
        `'${node.field}' holds values, not rows`,
      );
    return columnKind(list);
  }
  if (itemField === undefined)
    return refuse(
      `${path}.aggregate.field`,
      'aggregate_field_required',
      `${node.aggregate.mode} over rows names the field it reads`,
    );
  const item = resolveValuePath(lens, `${field}.${itemField}`, `${path}.aggregate.field`);
  if (isRelationEntry(item.entry) || item.entry.isList)
    refuse(
      `${path}.aggregate.field`,
      'invalid_aggregate_field',
      `'${itemField}' is not one value per row`,
    );
  return columnKind(item);
};

export type AggregateResultTypeOptions = {
  coerceType?: FieldKind;
  take?: number;
};

/**
 * The type an aggregate produces from items of `itemKind` (as stored, or null / undefined when
 * unknown), given an optional `coerceType` and window `take`. Returns null when `mode` is unknown,
 * `coerceType` is incompatible, or `mode` cannot read those items.
 *
 * - `count`: `Int`, never null (takes no `coerceType`)
 * - `sum`: its numeric kind (`Json` → `Float`), never null
 * - `avg`: `Decimal` for Decimals else `Float`, nullable
 * - `min` / `max`: its ordered kind (`NUMERIC_KINDS` | `DateTime`), nullable
 * - `distinct`: a list of its kind, never null
 * - `pick`: its kind, nullable when `picksOne` (`take: 1`), else a list of it, never null
 */
export const aggregateResultType = (
  mode: ValueAggregateMode,
  itemKind?: FieldKind | null,
  options: AggregateResultTypeOptions = {},
): ValueType | null => {
  if (!isValueAggregateMode(mode)) return null;
  if (itemKind !== undefined && itemKind !== null && !isFieldKind(itemKind)) return null;
  if (options.coerceType !== undefined && !isFieldKind(options.coerceType)) return null;

  const entry = AGGREGATE_MODE_CATALOG[mode];
  if (entry.result === 'count')
    return options.coerceType === undefined
      ? { kind: FieldKind.Int, isList: false, nullable: false }
      : null;

  const storedKind = itemKind ?? null;
  const nullable = isNullOverNoValues({ aggregate: { mode }, take: options.take });
  const declaredKind = declaredKindForMode(mode, storedKind);
  if (options.coerceType !== undefined && !coerces(declaredKind, options.coerceType)) return null;

  const effectiveKind = options.coerceType ?? storedKind;
  if (mode === 'pick') return { kind: effectiveKind, isList: !picksOne(options), nullable };
  if (effectiveKind === null) return null;

  // Coerced values must land in the mode's declared kinds (`nonPrismaKinds` applies to stored
  // uncoerced values like `Json` only).
  const readable =
    options.coerceType !== undefined
      ? entry.kinds.includes(effectiveKind)
      : modeReadsStoredKind(mode, effectiveKind);
  if (!readable) return null;

  if (entry.result === 'number') {
    const resultKind =
      effectiveKind === FieldKind.Json
        ? FieldKind.Float
        : mode === 'sum' || effectiveKind === FieldKind.Decimal
          ? effectiveKind
          : FieldKind.Float;
    return { kind: resultKind, isList: false, nullable };
  }
  return { kind: effectiveKind, isList: mode === 'distinct', nullable };
};

/** An aggregate value's type: `count` an `Int`; `sum` its column's numeric kind (`Json` → `Float`),
 *  never null; `avg` a `Float` (`Decimal` stays `Decimal`), null over no rows; `min` / `max` their
 *  column's kind, nullable; `distinct` a list of its column's kind, never null (`[]` over no rows);
 *  `pick` its column's kind, nullable for `take: 1`, else a list of it, never null (`[]`). For
 *  every mode but `count` a `coerceType` is the kind. */
export const inferAggregateType = (
  lens: Lens | LensNarrowing | undefined,
  node: AggregateValue,
  path: string,
): ValueType => {
  const mode = node.aggregate.mode as ValueAggregateMode;
  if (AGGREGATE_MODE_CATALOG[mode].result === 'count') {
    // A count is a number whatever it counts; the list it counts is checked when there is a lens.
    if (lens) aggregateList(lens, node, path);
    return { kind: FieldKind.Int, isList: false, nullable: false };
  }
  const storedKind = itemKindOfAggregate(
    needLens(lens, `${mode} over '${node.field}'`),
    node,
    path,
  );
  if (node.coerceType !== undefined)
    refuseCoercion(declaredKindForMode(mode, storedKind), node.coerceType, `${path}.coerceType`);
  const result = aggregateResultType(mode, storedKind, {
    coerceType: node.coerceType,
    take: node.take,
  });
  if (result) return result;

  const effectiveKind = node.coerceType ?? storedKind;
  const at = `${path}.aggregate.field`;
  if (AGGREGATE_MODE_CATALOG[mode].result === 'number')
    refuse(
      at,
      'aggregate_kind_mismatch',
      `${mode} adds numbers, not ${effectiveKind ?? 'untyped'} values`,
    );
  if (mode === 'distinct')
    refuse(
      at,
      'aggregate_kind_mismatch',
      `distinct lists strings, enums, dates, booleans and numbers, not ${effectiveKind ?? 'untyped'} values`,
    );
  return refuse(
    at,
    'aggregate_kind_mismatch',
    `${mode} orders numbers and dates, not ${effectiveKind ?? 'untyped'} values; read strings with coerceType`,
  );
};
