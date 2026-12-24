import {
  formatJsonType,
  type JsonTag,
  type JsonType,
  own,
  parseJsonType,
} from '@inixiative/field-map';
import { resolveCaseInsensitive } from '../engineGlobals';
import { listCoerceTypeMisplaced } from '../errors';
import { jsonTagOfEntry } from '../fieldMap/entry.ts';
import type { FieldMapEntry, FieldMapSet } from '../fieldMap/types';
import { type MapStep, type MapVisit, visitBelow, walkMaps } from '../fieldMap/walk.ts';
import { Operator } from '../operator';
import { isJsonListKind, NO_VALUE_OPERATORS } from '../operatorCatalog';
import { canonicalPath, fieldScopeRef, formatPathSegments, pathSegments } from '../scope';
import {
  type ConditionNode,
  conditionShape,
  conjuncts,
  isRelationNode,
  mapCondition,
} from '../traverse';
import type { Condition, DateRule, Rule } from '../types.ts';
import type { ValidationIssue } from '../validation';
import { jsonFitViolations } from './fieldFit.ts';

type Maps = FieldMapSet['maps'];

/** The value each path of one scope is held to, by an `equals` every row there meets. */
type HeldValues = ReadonlyMap<string, string>;

type TypedScope = { visit: MapVisit; held: HeldValues };

type Stamped = {
  stamped: Condition;
  issues: ValidationIssue[];
  /** Fields whose rule compares dates, which JSON keeps as text: check() alone reads them. */
  dateFields: string[];
};

/**
 * Check each field and date rule on a tagged Json column against the type its rows hold, and stamp
 * that type on a field rule whose column has a `typeBy: key`: the one the map's `jsonTypes` gives the
 * value `key` is held to, by an `equals` in the same `all` or one around it, or in the `filter` of the
 * array rule it sits in. A rule whose key isn't held, or is held to a value with no type listed, is
 * left as it is.
 *
 * check() reads the rule unstamped, so a value is never coerced to make it fit: a rule whose value
 * or operator doesn't fit is one of the `issues`. So is one whose own `coerceType` names a type the
 * tag or key doesn't: its rows may hold others, which the rails read apart.
 */
export const stampJsonTypes = (condition: Condition, maps: Maps, from: MapVisit): Stamped => {
  const found: Found = { issues: [], dateFields: [] };
  const stamped = mapCondition<TypedScope>(
    condition,
    {
      rewrite: (node, scope) => stampLeaf(node, scope, maps, found),
      arms: (node, { visit, held }) => ({ visit, held: heldValuesOf(node as Condition, held) }),
      below: (node, { visit }) => {
        const step = isRelationNode(node) ? lastStep(node.field, visit, maps) : null;
        const next = step && !step.isInside && visitBelow(step.at, step.field, step.entry);
        return next ? { visit: next, held: heldValuesOf(node.filter as Condition) } : false;
      },
    },
    { visit: from, held: new Map() },
  );
  return { stamped, ...found };
};

type Found = Omit<Stamped, 'stamped'>;

const stampLeaf = (
  node: ConditionNode,
  { visit, held }: TypedScope,
  maps: Maps,
  { issues, dateFields }: Found,
): ConditionNode => {
  if (!['field', 'date'].includes(conditionShape(node) as string)) return node;
  const step = lastStep(node.field, visit, maps);
  const tag = jsonTagOfEntry(step?.entry);
  if (!step || !tag) return node;
  const rule = node as unknown as Rule | DateRule;
  const coerceType = 'coerceType' in rule ? rule.coerceType : undefined;
  const key = 'typeBy' in tag ? formatPathSegments([...step.prefix, tag.typeBy]) : null;
  const type = 'typeBy' in tag ? typeHeld(tag, step, held.get(key as string), maps) : tag;
  const refuse = (code: ValidationIssue['code'], message: string): ConditionNode => {
    issues.push({ path: rule.field, code, message });
    return node;
  };
  if (step.isInside) {
    if (isJsonListKind(coerceType))
      return refuse('invalid_coerce_type', listCoerceTypeMisplaced(coerceType).message);
    if (type)
      return refuse('not_in_lens', `'${rule.field}' is a path into ${formatJsonType(type)}`);
    return node;
  }
  if (coerceType !== undefined && coerceType !== (type && formatJsonType(type)))
    return refuse(
      'invalid_coerce_type',
      key === null
        ? `'${rule.field}' holds ${formatJsonType(type as JsonType)}, not ${coerceType}`
        : `'${rule.field}' holds what '${key}' decides: hold '${key}' with equals in the same all, to a value whose type is ${coerceType}`,
    );
  if (!type && !tag.isList) return node;
  const misfits = jsonFitViolations(rule, type ?? { isList: true });
  issues.push(...misfits);
  if (!type || misfits.length) return node;
  if (type.type === 'DateTime' && comparesValue(rule)) dateFields.push(rule.field);
  return key === null || 'dateOperator' in rule
    ? node
    : { ...node, coerceType: formatJsonType(type) };
};

/** The type the map gives a key's held value. */
const typeHeld = (
  tag: JsonTag,
  { at, field }: LastStep,
  value: string | undefined,
  maps: Maps,
): JsonType | undefined => {
  if (value === undefined) return undefined;
  const types = own(own(own(maps, at.mapName)?.jsonTypes, at.modelName), field);
  const name = own(types, value);
  return name === undefined ? undefined : parseJsonType(name, tag.isList);
};

// A null is looked for, or asked after, without reading a value.
const comparesValue = (rule: Rule | DateRule): boolean =>
  'dateOperator' in rule || !(NO_VALUE_OPERATORS.includes(rule.operator) || rule.value === null);

type LastStep = MapStep & { entry: FieldMapEntry; prefix: string[]; isInside: boolean };

// The last column or relation a field read at `visit` names, the segments before it, and whether the
// field goes on inside it; null when the field reads another scope or isn't declared.
const lastStep = (field: unknown, visit: MapVisit, maps: Maps): LastStep | null => {
  if (typeof field !== 'string' || field === '') return null;
  const { depth, path } = fieldScopeRef(field);
  if (depth !== 1) return null;
  const segments = pathSegments(path);
  const step = [...walkMaps(maps, visit, segments)].at(-1);
  if (!step?.entry) return null;
  return {
    ...step,
    entry: step.entry,
    prefix: segments.slice(0, step.index),
    isInside: step.index !== segments.length - 1,
  };
};

// `outer`, and what the condition's own conjuncts hold: an `any` or an `if` holds nothing.
const heldValuesOf = (condition: Condition | undefined, outer: HeldValues = new Map()) => {
  const held = new Map(outer);
  for (const child of condition === undefined ? [] : conjuncts(condition)) {
    if (typeof child !== 'object' || conditionShape(child) !== 'field') continue;
    const { field, operator, value, caseInsensitive } = child as Rule;
    if (operator !== Operator.equals || typeof field !== 'string') continue;
    if (typeof value !== 'string' || resolveCaseInsensitive(caseInsensitive)) continue;
    const { depth, path } = fieldScopeRef(field);
    if (depth === 1) held.set(canonicalPath(path), value);
  }
  return held;
};
