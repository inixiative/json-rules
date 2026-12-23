import {
  isJsonTypeName,
  type JsonType,
  type JsonTypeName,
  jsonTagOf,
  own,
  parseJsonType,
} from '@inixiative/field-map';
import { resolveCaseInsensitive } from '../engineGlobals';
import type { FieldMapEntry, FieldMapSet } from '../fieldMap/types';
import { type MapStep, type MapVisit, visitBelow, walkMaps } from '../fieldMap/walk.ts';
import { Operator } from '../operator';
import { canonicalPath, fieldScopeRef, formatPathSegments, pathSegments } from '../scope';
import {
  type ConditionNode,
  conditionShape,
  conjuncts,
  isRelationNode,
  mapCondition,
} from '../traverse';
import type { Condition, Rule } from '../types.ts';
import type { ValidationIssue } from '../validation';
import { jsonFitViolations } from './fieldFit.ts';

type Maps = FieldMapSet['maps'];

/** The value each path of one scope is held to, by an `equals` every row there meets. */
type HeldValues = ReadonlyMap<string, string>;

type TypedScope = { visit: MapVisit; held: HeldValues };

/**
 * Check each field rule on a tagged Json column against the type its rows hold, and stamp that type
 * on one tagged `@json(typeBy: key)`: the one the map's `jsonTypes` gives the value `key` is held
 * to, by an `equals` in the same `all` or one around it, or in the `filter` of the array rule it
 * sits in. A rule whose key isn't held, or is held to a value with no type listed, is left as it is.
 *
 * check() reads the rule unstamped, so a value is never coerced to make it fit: a rule whose value
 * or operator doesn't fit is reported to `issues`. So is one whose own `coerceType` names a type the
 * tag or key doesn't: its rows may hold others, which the rails read apart.
 */
export const stampJsonTypes = (
  condition: Condition,
  maps: Maps,
  from: MapVisit,
  issues: ValidationIssue[],
): Condition =>
  mapCondition<TypedScope>(
    condition,
    {
      rewrite: (node, scope) => stampLeaf(node, scope, maps, issues),
      arms: (node, { visit, held }) => ({ visit, held: heldValuesOf(node as Condition, held) }),
      below: (node, { visit }) => {
        const step = isRelationNode(node) ? lastStep(node.field, visit, maps) : null;
        const next = step && visitBelow(step.at, step.field, step.entry);
        return next ? { visit: next, held: heldValuesOf(node.filter as Condition) } : false;
      },
    },
    { visit: from, held: new Map() },
  );

const stampLeaf = (
  node: ConditionNode,
  { visit, held }: TypedScope,
  maps: Maps,
  issues: ValidationIssue[],
): ConditionNode => {
  if (conditionShape(node) !== 'field') return node;
  const step = lastStep(node.field, visit, maps);
  const tag = step?.entry.kind === 'scalar' ? jsonTagOf(step.entry) : null;
  if (!step || !tag) return node;
  const rule = node as unknown as Rule;
  if ('type' in tag) {
    if (rule.coerceType !== undefined && rule.coerceType !== jsonTypeName(tag))
      issues.push(
        coerceTypeIssue(rule, `'${rule.field}' holds ${jsonTypeName(tag)}, not ${rule.coerceType}`),
      );
    else issues.push(...jsonFitViolations(rule, tag));
    return node;
  }
  const key = formatPathSegments([...step.prefix, tag.typeBy]);
  const value = held.get(key);
  const { mapName, modelName } = step.at;
  const types = own(own(own(maps, mapName)?.jsonTypes, modelName), step.field);
  const type = value === undefined ? undefined : own(types, value);
  if (rule.coerceType !== undefined && rule.coerceType !== type) {
    if (isJsonTypeName(rule.coerceType))
      issues.push(
        coerceTypeIssue(
          rule,
          `'${key}' decides what '${rule.field}' holds: hold it with equals in the same all, to a value whose type is ${rule.coerceType}`,
        ),
      );
    return node;
  }
  if (type === undefined) return node;
  const misfits = jsonFitViolations(rule, parseJsonType(type));
  issues.push(...misfits);
  return misfits.length ? node : { ...node, coerceType: type };
};

const jsonTypeName = ({ type, isList }: JsonType): JsonTypeName => (isList ? `${type}[]` : type);

const coerceTypeIssue = ({ field }: Rule, message: string): ValidationIssue => ({
  path: field,
  code: 'invalid_coerce_type',
  message,
});

type LastStep = MapStep & { entry: FieldMapEntry; prefix: string[] };

// The last segment of a field read at `visit`, and the segments before it; null when the field
// reads another scope or isn't declared.
const lastStep = (field: unknown, visit: MapVisit, maps: Maps): LastStep | null => {
  if (typeof field !== 'string' || field === '') return null;
  const { depth, path } = fieldScopeRef(field);
  if (depth !== 1) return null;
  const segments = pathSegments(path);
  const step = [...walkMaps(maps, visit, segments)].at(-1);
  if (!step?.entry || step.index !== segments.length - 1) return null;
  return { ...step, entry: step.entry, prefix: segments.slice(0, -1) };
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
