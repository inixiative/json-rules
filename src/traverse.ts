import { isPlainObject } from 'es-toolkit';
import { normalizeBooleanArms } from './algebra';
import { isDateExpr, rollingExpr, rollingShift } from './dateExpr';
import { UsageError } from './errors';
import { isCalendarUnit } from './operatorCatalog';
import { fieldScopeRef, ITEM } from './scope';
import type {
  AggregateRule,
  All,
  Any,
  ArrayRule,
  CoercedLiteral,
  Condition,
  DateRule,
  IfThenElse,
  RelativeUnits,
  Rule,
  ValueSourceOf,
} from './types';
import { hasPath, isValueSource } from './valueSource';

export type ConditionNode = Record<string, unknown>;

const isObjCondition = (c: Condition): c is Exclude<Condition, boolean> =>
  typeof c === 'object' && c !== null;

// An implication is any of its three keys, as conditionShape reads it.
const isIfNode = (node: ConditionNode): boolean => 'if' in node || 'then' in node || 'else' in node;

export const isRelationNode = (node: ConditionNode): boolean =>
  'arrayOperator' in node || 'aggregate' in node;

// The one structural walk over a condition tree — the grammar's child slots are listed
// here and nowhere else. A node's logical children (`all` / `any` / `if`…) sit in its scope;
// its `condition` / `filter` sit in the scope `below` returns for it (the same by default),
// and `false` stops the walk there. A scope is whatever the walk tracks: a relation target,
// a stack of them, a model.
type Below<S> = (node: ConditionNode, scope: S) => S | false;

type Slot = { key: string; index?: number; child: Condition; nested: boolean };

const childSlots = (node: ConditionNode): Slot[] => [
  ...(['all', 'any'] as const).flatMap((key) =>
    Array.isArray(node[key])
      ? (node[key] as Condition[]).map((child, index) => ({ key, index, child, nested: false }))
      : [],
  ),
  ...(isIfNode(node)
    ? (['if', 'then', 'else'] as const).flatMap((key) =>
        node[key] !== undefined ? [{ key, child: node[key] as Condition, nested: false }] : [],
      )
    : []),
  ...(['condition', 'filter'] as const).flatMap((key) =>
    node[key] !== undefined ? [{ key, child: node[key] as Condition, nested: true }] : [],
  ),
];

export const isLogicalNode = (node: ConditionNode): boolean =>
  'all' in node || 'any' in node || isIfNode(node);

/** Visits every node with the scope it sits in. `enter` returns the scope for the node's
 *  `condition` / `filter` (nothing for the same, `false` to stop there). */
export const visitCondition = <S = undefined>(
  condition: Condition,
  enter: (node: ConditionNode, scope: S) => S | false | undefined,
  scope?: S,
): void => {
  if (!isObjCondition(condition)) return;
  const node = condition as ConditionNode;
  const below = enter(node, scope as S);
  const inner = below === undefined ? scope : below;
  for (const { child, nested } of childSlots(node)) {
    if (!nested) visitCondition(child, enter, scope);
    else if (inner !== false) visitCondition(child, enter, inner);
  }
};

/** True when `test` holds for any node; `below` scopes nested conditions as in visitCondition. */
export const someCondition = <S = undefined>(
  condition: Condition,
  test: (node: ConditionNode, scope: S) => boolean,
  below?: Below<S>,
  scope?: S,
): boolean => {
  let found = false;
  visitCondition<S>(
    condition,
    (node, at) => {
      if (!found && test(node, at)) found = true;
      return found ? false : below?.(node, at);
    },
    scope,
  );
  return found;
};

/** Whether a condition reads inside the item it is checked on, which a plain value has nothing for;
 *  `$` reads the item itself. */
export const readsInsideItem = (condition: Condition): boolean =>
  someCondition(
    condition,
    (node) =>
      !isLogicalNode(node) &&
      (typeof node.field !== 'string' ||
        (node.field !== ITEM && fieldScopeRef(node.field).depth === 1)),
    () => false,
  );

// Rewrite twin. `rewrite` sees a shallow clone before its children rebuild (pre-order, so a
// substitution's own children are still walked); `after` sees it once they have (to wrap it
// without walking the wrapper); `arms` gives a logical node's children their scope. Never mutates
// the input, and returns it when nothing changed.
export const mapCondition = <S = undefined>(
  condition: Condition,
  opts: {
    rewrite?: (node: ConditionNode, scope: S, original: ConditionNode) => ConditionNode;
    after?: (node: ConditionNode, scope: S) => Condition;
    below?: Below<S>;
    arms?: (node: ConditionNode, scope: S) => S;
  },
  scope?: S,
): Condition => {
  if (!isObjCondition(condition)) return condition;
  const at = scope as S;
  const original = condition as ConditionNode;
  const clone = { ...original };
  const node = opts.rewrite ? opts.rewrite(clone, at, original) : clone;
  const slots = childSlots(node);
  const inner = slots.some((slot) => slot.nested) && opts.below ? opts.below(node, at) : at;
  for (const key of ['all', 'any'])
    if (Array.isArray(node[key])) node[key] = [...(node[key] as [])];
  const arms = opts.arms && isLogicalNode(node) ? opts.arms(node, at) : at;
  for (const { key, index, child, nested } of slots) {
    if (nested && inner === false) continue;
    const mapped = mapCondition(child, opts, nested ? (inner as S) : arms);
    if (index === undefined) node[key] = mapped;
    else (node[key] as Condition[])[index] = mapped;
  }
  const result = opts.after ? opts.after(node, at) : (node as Condition);
  return result === node && sameNode(node, original) ? condition : result;
};

// Whether a rebuilt node holds the same own keys and values as the original, so an untouched tree
// comes back as the same object.
const sameNode = (node: ConditionNode, original: ConditionNode): boolean => {
  const keys = Reflect.ownKeys(node) as string[];
  if (Reflect.ownKeys(original).length !== keys.length) return false;
  return keys.every((key) => {
    const [a, b] = [node[key], original[key]];
    if (a === b) return true;
    return (
      Array.isArray(a) &&
      Array.isArray(b) &&
      a.length === b.length &&
      a.every((item, index) => item === b[index])
    );
  });
};

/** How a slot's value is used: the comparison value, a number, a whole number, a date shift. */
type SourceRole = 'value' | 'number' | 'whole' | 'shift';

type MapSource = (source: ValueSourceOf<unknown>, role: SourceRole) => ValueSourceOf<unknown>;

const mapUnits = (units: unknown, fn: MapSource): unknown =>
  isPlainObject(units)
    ? Object.fromEntries(
        Object.entries(units as Record<string, unknown>).map(([unit, amount]) => [
          unit,
          isValueSource(amount) ? fn(amount, isCalendarUnit(unit) ? 'whole' : 'number') : amount,
        ]),
      )
    : units;

const mapExpr = (expr: unknown, fn: MapSource): unknown => {
  const rolling = isDateExpr(expr) ? rollingShift(expr) : null;
  return rolling ? rollingExpr(mapUnits(rolling[0], fn) as RelativeUnits, rolling[1]) : expr;
};

/**
 * A leaf's value-source slots, listed once: the leaf itself, its offset, and — on a date rule —
 * each unit amount in its value and its offset's value. `fn` rewrites each slot (identity to
 * list them). Non-mutating; a node with no slots comes back as is.
 */
export const mapLeafSources = <T extends Record<string, unknown>>(node: T, fn: MapSource): T => {
  const isDate = 'dateOperator' in node;
  if (!isDate && !('operator' in node)) return node;
  let out: Record<string, unknown> = node;
  if (isDate && node.value !== undefined) {
    const value = Array.isArray(node.value)
      ? node.value.map((v) => mapExpr(v, fn))
      : mapExpr(node.value, fn);
    out = { ...out, value };
  }
  if (isValueSource(node.offset)) {
    const offset = isDate
      ? {
          ...node.offset,
          ...(node.offset.value !== undefined && { value: mapExpr(node.offset.value, fn) }),
        }
      : node.offset;
    out = { ...out, offset: fn(offset as ValueSourceOf<unknown>, isDate ? 'shift' : 'number') };
  }
  if (isValueSource(out)) out = fn(out, 'value');
  return out as T;
};

type LeafSource = { source: ValueSourceOf<unknown>; role: SourceRole };

/** Every value source on a leaf, with how its value is used. */
export const leafSources = (node: Record<string, unknown>): LeafSource[] => {
  const found: LeafSource[] = [];
  mapLeafSources(node, (source, role) => {
    found.push({ source, role });
    return source;
  });
  return found;
};

type ValueRef = { ref: string; role: SourceRole };

/** Every path a leaf reads on its value side, with how it is read. */
export const valueRefRoles = (node: Record<string, unknown>): ValueRef[] =>
  leafSources(node).flatMap(({ source, role }) =>
    hasPath(source) ? [{ ref: source.path, role }] : [],
  );

/** Every path a leaf reads on its value side. */
export const valueRefs = (node: Record<string, unknown>): string[] =>
  valueRefRoles(node).map((r) => r.ref);

// The element fields a relation node orders or aggregates by — read per element, under the
// element's clamps.
export const elementRefs = (node: Record<string, unknown>): string[] => [
  ...(Array.isArray(node.orderBy)
    ? (node.orderBy as { field?: unknown }[]).flatMap((o) =>
        typeof o?.field === 'string' ? [o.field] : [],
      )
    : []),
  ...(typeof (node.aggregate as { field?: unknown })?.field === 'string'
    ? [(node.aggregate as { field: string }).field]
    : []),
];

export const ConditionShape = {
  all: 'all',
  any: 'any',
  if: 'if',
  field: 'field',
  aggregate: 'aggregate',
  array: 'array',
  date: 'date',
} as const;

export type ConditionShape = (typeof ConditionShape)[keyof typeof ConditionShape];

type RequiredKey<T> = { [K in keyof T]-?: object extends Pick<T, K> ? never : K }[keyof T];
type OptionalKey<T> = Exclude<keyof T, RequiredKey<T>>;
type Exhaustive<Listed extends readonly unknown[], Key> = [Exclude<Key, Listed[number]>] extends [
  never,
]
  ? unknown
  : { missing: Exclude<Key, Listed[number]> };

export type ConditionShapeKeys = { required: string[]; optional: string[] };

const shapeKeys =
  <T>() =>
  <const R extends readonly RequiredKey<T>[], const O extends readonly OptionalKey<T>[]>(
    required: R & Exhaustive<R, RequiredKey<T>>,
    optional: O & Exhaustive<O, OptionalKey<T>>,
  ): ConditionShapeKeys => ({
    required: [...required] as string[],
    optional: [...optional] as string[],
  });

// Each list must name exactly its shape type's keys, so a key added to a type fails the build here.
const CONDITION_SHAPE_KEYS: Record<ConditionShape, ConditionShapeKeys> = {
  all: shapeKeys<All>()(['all'], ['error']),
  any: shapeKeys<Any>()(['any'], ['error']),
  if: shapeKeys<IfThenElse>()(['if', 'then'], ['else', 'error']),
  field: shapeKeys<Rule>()(
    ['field', 'operator'],
    [
      'value',
      'path',
      'bind',
      'bindOptional',
      'offset',
      'caseInsensitive',
      'fuzzy',
      'coerceType',
      'error',
    ],
  ),
  aggregate: shapeKeys<AggregateRule>()(
    ['field', 'aggregate', 'operator'],
    [
      'value',
      'path',
      'bind',
      'bindOptional',
      'condition',
      'filter',
      'orderBy',
      'take',
      'skip',
      'coerceType',
      'caseInsensitive',
      'fuzzy',
      'error',
    ],
  ),
  array: shapeKeys<ArrayRule>()(
    ['arrayOperator'],
    ['field', 'condition', 'count', 'filter', 'orderBy', 'take', 'skip', 'error'],
  ),
  date: shapeKeys<DateRule>()(
    ['field', 'dateOperator'],
    ['value', 'path', 'bind', 'bindOptional', 'offset', 'error'],
  ),
};

/** The keys a node of one shape takes: those it must have and those it may. */
export const getConditionShapeKeys = (shape: ConditionShape): ConditionShapeKeys => ({
  required: [...CONDITION_SHAPE_KEYS[shape].required],
  optional: [...CONDITION_SHAPE_KEYS[shape].optional],
});

/** What a condition node is — exactly one of the grammar's node kinds — or null when it is not
 *  an object or its keys name more than one (a node every rail would read differently). */
export const conditionShape = (value: unknown): ConditionShape | null => {
  if (!isPlainObject(value)) return null;
  const node = value as Record<string, unknown>;
  let shape: ConditionShape | null = null;
  if ('all' in node) shape = 'all';
  if ('any' in node) {
    if (shape !== null) return null;
    shape = 'any';
  }
  if (isIfNode(node)) {
    if (shape !== null) return null;
    shape = 'if';
  }
  if ('arrayOperator' in node) {
    if (shape !== null) return null;
    shape = 'array';
  }
  if ('dateOperator' in node) {
    if (shape !== null) return null;
    shape = 'date';
  }
  if ('aggregate' in node) {
    if (shape !== null) return null;
    shape = 'aggregate';
  } else if ('operator' in node) {
    if (shape !== null) return null;
    shape = 'field';
  }
  return shape;
};

/** Internal raw builders (non-folding, non-deduplicating): callers like `valueReads` and
 *  `describeCategorization` depend on `false` not dropping sibling read paths.
 *  Public callers use `andCondition` / `orCondition`. */
export const allOf = (conditions: readonly Condition[]): Condition => {
  if (conditions.length === 0) return true;
  if (conditions.length === 1) return conditions[0];
  return { all: [...conditions] };
};

/** allOf's inverse: a condition's top-level conjuncts, nested `all` nodes flattened. */
export const conjuncts = (condition: Condition): Condition[] =>
  conditionShape(condition) === 'all' && Array.isArray((condition as { all?: unknown }).all)
    ? (condition as { all: Condition[] }).all.flatMap(conjuncts)
    : [condition];

/** Internal raw OR builder (non-folding, non-deduplicating); public callers use `orCondition`. */
export const anyOf = (conditions: readonly Condition[]): Condition => {
  if (conditions.length === 0) return false;
  if (conditions.length === 1) return conditions[0];
  return { any: [...conditions] };
};

/** Deterministic structural key for deduplicating condition arms, or null for values that cannot
 *  be keyed without loss (symbols, custom objects other than Date/RegExp, hidden properties).
 *  An optional call-scoped `keyCache` memoizes object keys so nested walks stay O(N). */
export const canonicalKey = (
  value: unknown,
  keyCache?: WeakMap<object, string | null>,
): string | null => {
  if (value === null) return 'null';
  if (value === undefined) return 'undefined';
  const kind = typeof value;
  if (kind === 'string') return `string:${JSON.stringify(value)}`;
  if (kind === 'boolean') return value ? 'boolean:true' : 'boolean:false';
  if (kind === 'number') return `number:${Object.is(value, -0) ? '-0' : String(value)}`;
  if (kind === 'bigint') return `bigint:${value.toString()}`;
  if (kind !== 'object') return null;

  const objectValue = value as object;
  if (keyCache) {
    const cached = keyCache.get(objectValue);
    if (cached !== undefined) return cached;
  }

  let result: string | null = null;
  if (value instanceof Date) {
    if (Reflect.ownKeys(value).length === 0) {
      result = Number.isNaN(value.getTime()) ? 'date:NaN' : `date:${value.toISOString()}`;
    }
  } else if (value instanceof RegExp) {
    const keys = Reflect.ownKeys(value);
    if (keys.length === 1 && keys[0] === 'lastIndex') {
      result = `regex:${JSON.stringify(value.source)}:${value.flags}`;
    }
  } else if (Array.isArray(value)) {
    const items: string[] = [];
    let ok = true;
    for (let i = 0; i < value.length; i++) {
      const descriptor = Object.getOwnPropertyDescriptor(value, i);
      if (!descriptor?.enumerable || !('value' in descriptor)) {
        ok = false;
        break;
      }
      const itemKey = canonicalKey(descriptor.value, keyCache);
      if (itemKey === null) {
        ok = false;
        break;
      }
      items.push(itemKey);
    }
    if (ok && Reflect.ownKeys(value).length === value.length + 1) result = `[${items.join(',')}]`;
  } else if (isPlainObject(value)) {
    const record = value as Record<string, unknown>;
    const keys = Object.keys(record);
    if (Reflect.ownKeys(record).length === keys.length) {
      keys.sort();
      const entries: string[] = [];
      let ok = true;
      for (let i = 0; i < keys.length; i++) {
        const key = keys[i];
        const descriptor = Object.getOwnPropertyDescriptor(record, key);
        if (!descriptor?.enumerable || !('value' in descriptor)) {
          ok = false;
          break;
        }
        const entryKey = canonicalKey(descriptor.value, keyCache);
        if (entryKey === null) {
          ok = false;
          break;
        }
        entries.push(`${JSON.stringify(key)}:${entryKey}`);
      }
      if (ok) result = `{${entries.join(',')}}`;
    }
  }
  keyCache?.set(objectValue, result);
  return result;
};

export const isPlainGroup = (
  arm: Condition,
  kind: 'all' | 'any',
): arm is Record<'all' | 'any', Condition[]> =>
  conditionShape(arm) === kind &&
  Reflect.ownKeys(arm as object).length === 1 &&
  Array.isArray((arm as Record<string, unknown>)[kind]);

/** Refuses an arm that isn't there. What it stands for is the caller's to say: dropped from an AND a
 *  missing guard widens access, and in an OR it is as easily "always" as "no grant". */
const presentArms = (kind: 'all' | 'any', arms: readonly Condition[]): readonly Condition[] => {
  const missing = arms.findIndex((arm) => arm === undefined || arm === null);
  if (missing < 0) return arms;
  const name = kind === 'all' ? 'andCondition' : 'orCondition';
  throw new UsageError(
    `${name}: condition ${missing} is ${String(arms[missing])}; pass true or false for an absent condition`,
  );
};

const foldLogical = (kind: 'all' | 'any', arms: readonly Condition[]): Condition => {
  const identity = kind === 'all';
  const absorber = !identity;
  const opposite = identity ? 'any' : 'all';
  const cache = new WeakMap<object, string | null>();
  const normalized = normalizeBooleanArms(presentArms(kind, arms), {
    isAbsorber: (arm) =>
      arm === absorber || (isPlainGroup(arm, opposite) && arm[opposite].length === 0),
    isIdentity: (arm) => arm === identity,
    sameKindChildren: (arm) => (isPlainGroup(arm, kind) ? presentArms(kind, arm[kind]) : null),
    keyOf: (arm) => canonicalKey(arm, cache),
  });
  if (normalized === 'absorbed') return absorber;
  return identity ? allOf(normalized.arms) : anyOf(normalized.arms);
};

/** Conditions AND-ed together, folding true/false (and empty plain groups), flattening plain
 *  nested `all` groups, and dropping structurally duplicate arms in first-seen order. Throws on
 *  null or undefined. */
export const andCondition = (conditions: readonly Condition[]): Condition =>
  foldLogical('all', conditions);

/** Conditions OR-ed together, folding true/false (and empty plain groups), flattening plain
 *  nested `any` groups, and dropping structurally duplicate arms in first-seen order. Throws on
 *  null or undefined. */
export const orCondition = (conditions: readonly Condition[]): Condition =>
  foldLogical('any', conditions);

export const ValueExpressionShape = {
  literal: 'literal',
  date: 'date',
  list: 'list',
  if: 'if',
  aggregate: 'aggregate',
  source: 'source',
} as const;

export type ValueExpressionShape = (typeof ValueExpressionShape)[keyof typeof ValueExpressionShape];

/** A scalar written as itself, the shape a stored value already has: `5`, `'gold'`, `true`, `null`,
 *  a Date. An object literal still takes `{ value }`, since a bare object reads as an expression. */
const isBareLiteral = (expr: unknown): boolean =>
  expr === null ||
  expr instanceof Date ||
  ['string', 'number', 'boolean', 'bigint'].includes(typeof expr);

/** A list's items: a bare array, or the `list` of `{ list, distinct }`. */
export const listItems = (expr: unknown): unknown[] => {
  if (Array.isArray(expr)) return expr;
  const items = (expr as { list?: unknown }).list;
  return Array.isArray(items) ? items : [];
};

/** A `{ value, coerceType }` source: a literal read as a kind, as a field rule's value is. */
export const isCoercedLiteral = (expr: unknown): expr is CoercedLiteral =>
  isPlainObject(expr) && 'value' in (expr as object) && 'coerceType' in (expr as object);

/** What a value expression node is — a bare literal, a date expression, a list, if / then / else,
 *  an aggregate, or a value source — or null when it is none of them or names more than one. */
export const valueExpressionShape = (expr: unknown): ValueExpressionShape | null => {
  if (Array.isArray(expr)) return 'list';
  if (isBareLiteral(expr)) return 'literal';
  if (!isPlainObject(expr)) return null;
  const node = expr as ConditionNode;
  const shapes: ValueExpressionShape[] = [];
  if (isDateExpr(node)) shapes.push('date');
  if ('list' in node) shapes.push('list');
  if (isIfNode(node)) shapes.push('if');
  if ('aggregate' in node) shapes.push('aggregate');
  if ('value' in node || 'path' in node || 'bind' in node) shapes.push('source');
  return shapes.length === 1 ? shapes[0] : null;
};

const pathConditions = (paths: string[]): Condition =>
  allOf(paths.map((path) => ({ field: path, operator: 'exists' }) as Condition));

/**
 * Everything a value expression reads, as one condition reading the same things — the one
 * structural walk over a value expression's slots (list items, `if` / `then` / `else`, an
 * aggregate's `filter` / `condition` / `orderBy` / `aggregate.field`, a date expression's
 * unit paths, and a source's path and offset paths). A path read is an `exists`
 * on its field; an aggregate is itself (an aggregate node without a comparison: the walkers read
 * its field, window and `aggregate.field`, never its mode); a literal or a binding reads nothing
 * (`true`). For the walkers that describe what a rule reads — `readPaths`, `collectModelVisits`,
 * `validateRuleInLens` — never to evaluate or validate.
 */
export const valueReads = (expr: unknown): Condition => {
  const node = expr as ConditionNode;
  switch (valueExpressionShape(expr)) {
    case 'date':
      return pathConditions(valueRefs({ dateOperator: '', value: expr }));
    case 'list':
      return allOf(listItems(expr).map(valueReads));
    case 'if':
      return allOf([
        node.if as Condition,
        valueReads(node.then),
        ...(node.else === undefined ? [] : [valueReads(node.else)]),
      ]);
    case 'aggregate':
      return node as Condition;
    case 'source':
      return pathConditions(
        valueRefs(
          node.offset !== undefined ? { dateOperator: '', ...node } : { operator: '', ...node },
        ),
      );
    default:
      return true;
  }
};
