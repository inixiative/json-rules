import { jsonTagOf, own } from '@inixiative/field-map';
import { resolveCaseInsensitive } from '../engineGlobals';
import type { FieldMapEntry } from '../fieldMap/types';
import { type MapStep, type MapVisit, visitBelow, walkMaps } from '../fieldMap/walk.ts';
import { Operator } from '../operator';
import { isJsonTypeName } from '../operatorCatalog';
import { canonicalPath, fieldScopeRef, formatPathSegments, pathSegments } from '../scope';
import { type ConditionNode, conditionShape, isRelationNode, mapCondition } from '../traverse';
import type { Condition, Rule } from '../types.ts';
import type { ValidationIssue } from '../validation';
import { jsonFitViolations } from './fieldFit.ts';
import { anchorVisit } from './policy';
import type { Lens } from './types.ts';

/** The value each path of one scope is held to by an `equals` beside it. */
type Pins = ReadonlyMap<string, string>;

type TypedScope = { visit: MapVisit; pins: Pins };

/**
 * Stamp each field rule on a Json column tagged `@json(typeBy: key)` with the type its rows hold:
 * the one the map's `jsonTypes` gives the value `key` is held to, by an `equals` in the same `all`
 * or one around it. A rule beside no such `equals`, or whose value has no type listed, is left as
 * it is.
 *
 * check() reads the rule unstamped, so a value is never coerced to make it fit: a rule whose value
 * or operator doesn't fit is left unstamped and reported to `issues`. So is one whose own
 * `coerceType` names a type the key doesn't: its rows may hold others, which the rails read apart.
 */
export const stampJsonTypes = (
  condition: Condition,
  lens: Lens,
  issues: ValidationIssue[] = [],
): Condition =>
  mapCondition<TypedScope>(
    condition,
    {
      rewrite: (node, scope) => stampLeaf(node, scope, lens, issues),
      beside: (node, { visit, pins }) => ({ visit, pins: new Map([...pins, ...pinsOf(node.all)]) }),
      below: (node, { visit }) => {
        const step = isRelationNode(node) ? lastStep(node.field, visit, lens) : null;
        const next = step && visitBelow(step.at, step.field, step.entry);
        return next ? { visit: next, pins: new Map() } : false;
      },
    },
    { visit: anchorVisit(lens), pins: new Map() },
  );

const stampLeaf = (
  node: ConditionNode,
  { visit, pins }: TypedScope,
  lens: Lens,
  issues: ValidationIssue[],
): ConditionNode => {
  if (conditionShape(node) !== 'field') return node;
  const step = lastStep(node.field, visit, lens);
  const tag = step?.entry.kind === 'scalar' ? jsonTagOf(step.entry) : null;
  if (!step || !tag || !('typeBy' in tag)) return node;
  const key = formatPathSegments([...step.beside, tag.typeBy]);
  const { mapName, modelName } = step.at;
  const types = own(own(own(lens.maps, mapName)?.jsonTypes, modelName), step.field);
  const pinned = pins.get(key);
  const type = pinned === undefined ? undefined : own(types, pinned);
  if (node.coerceType !== undefined) {
    if (isJsonTypeName(node.coerceType) && node.coerceType !== type)
      issues.push({
        path: node.field as string,
        code: 'invalid_coerce_type',
        message: `'${key}' decides what '${node.field}' holds: hold it with equals in the same all, to a value whose type is ${node.coerceType}`,
      });
    return node;
  }
  if (type === undefined) return node;
  const misfits = jsonFitViolations(node as unknown as Rule, type);
  issues.push(...misfits);
  return misfits.length ? node : { ...node, coerceType: type };
};

type LastStep = MapStep & { entry: FieldMapEntry; beside: string[] };

// The last segment of a field read at `visit`, and the segments before it; null when the field
// reads another scope or isn't declared.
const lastStep = (field: unknown, visit: MapVisit, lens: Lens): LastStep | null => {
  if (typeof field !== 'string' || field === '') return null;
  const { depth, path } = fieldScopeRef(field);
  if (depth !== 1) return null;
  const segments = pathSegments(path);
  const step = [...walkMaps(lens.maps, visit, segments)].at(-1);
  if (!step?.entry || step.index !== segments.length - 1) return null;
  return { ...step, entry: step.entry, beside: segments.slice(0, -1) };
};

const pinsOf = (children: unknown): Pins => {
  const pins = new Map<string, string>();
  if (!Array.isArray(children)) return pins;
  for (const child of children) {
    const rule = child as Partial<Rule>;
    if (rule.operator !== Operator.equals || conditionShape(rule) !== 'field') continue;
    if (typeof rule.value !== 'string' || resolveCaseInsensitive(rule.caseInsensitive)) continue;
    const { depth, path } = fieldScopeRef(rule.field as string);
    if (depth === 1) pins.set(canonicalPath(path), rule.value);
  }
  return pins;
};
