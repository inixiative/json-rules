import { type JsonTag, type JsonType, own, parseJsonType } from '@inixiative/field-map';
import { isPlainObject } from 'es-toolkit';
import { resolveCaseInsensitive } from '../engineGlobals';
import { HOLDS_LIST, jsonTagOfEntry } from '../fieldMap/entry';
import type { FieldMapSet } from '../fieldMap/types';
import { type MapStep, type MapVisit, visitBelow, walkMaps } from '../fieldMap/walk';
import { Operator } from '../operator';
import { NO_VALUE_OPERATORS } from '../operatorCatalog';
import { formatPathSegments, pathSegments } from '../scope';
import { conditionShape, conjuncts, mapCondition } from '../traverse';
import type { Condition, DateRule, Rule } from '../types';
import type { ValidationIssue } from '../validation';
import { jsonFitViolations } from './fieldFit';

type Maps = FieldMapSet['maps'];

/** The model a rule reads, and what the `equals` rules beside it, or around it, hold each field to. */
type Scope = { visit: MapVisit; held: ReadonlyMap<string, string> };

/**
 * Reads each rule on a tagged Json column by the type its rows hold: the tag's own, or the one the
 * map's `jsonTypes` gives the key an `equals` in the same `all` names. A rule that doesn't fit the
 * type is an issue. The compilers read the mark left on the others: a list is searched for an item
 * alone. With no key to go by, a `@json` rule is left as it is.
 */
export const typeJsonRules = (
  condition: Condition,
  maps: Maps,
  from: MapVisit,
  { compiles }: { compiles: boolean },
): { typed: Condition; issues: ValidationIssue[] } => {
  const issues: ValidationIssue[] = [];
  if (!isPlainObject(condition)) return { typed: condition, issues };
  const typed = mapCondition<Scope>(
    condition,
    {
      rewrite: (node, scope) => {
        if (!['field', 'date'].includes(conditionShape(node) as string)) return node;
        const rule = node as unknown as Rule | DateRule;
        const step = lastStep(rule.field, scope.visit, maps);
        const tag = jsonTagOfEntry(step?.entry);
        const type = step && tag && typeOfRows(tag, step, rule.field, scope.held, maps);
        if (!type) return node;
        issues.push(...jsonFitViolations(rule, type));
        if (compiles && type.type === 'DateTime' && comparesValue(rule))
          issues.push({
            path: rule.field,
            code: 'unsupported_target',
            message: `'${rule.field}' holds dates in JSON, as text the database can't compare as dates; use check(), or a DateTime column`,
          });
        return { ...node, [HOLDS_LIST]: type.isList };
      },
      arms: (node, { visit, held }) => ({ visit, held: heldBeside(node as Condition, held) }),
      below: (node, { visit }) => {
        const step = lastStep(node.field, visit, maps);
        const next = step?.entry && visitBelow(step.at, step.field, step.entry);
        return next ? { visit: next, held: new Map() } : false;
      },
    },
    { visit: from, held: new Map() },
  );
  return { typed, issues };
};

/** The step a path ends on; null when it stops short of its end (undeclared, or inside Json). */
const lastStep = (field: unknown, visit: MapVisit, maps: Maps): MapStep | null => {
  if (typeof field !== 'string') return null;
  const segments = pathSegments(field);
  const step = [...walkMaps(maps, visit, segments)].at(-1);
  return step?.index === segments.length - 1 ? step : null;
};

const typeOfRows = (
  tag: JsonTag,
  { at, field }: MapStep,
  path: string,
  held: Scope['held'],
  maps: Maps,
): { type?: JsonType['type']; isList: boolean } | null => {
  if ('type' in tag) return tag;
  const key = held.get(formatPathSegments([...pathSegments(path).slice(0, -1), tag.typeBy]));
  const types = own(own(own(maps, at.mapName)?.jsonTypes, at.modelName), field);
  const name = key === undefined ? undefined : own(types, key);
  if (name !== undefined) return parseJsonType(name, tag.isList);
  return tag.isList ? { isList: true } : null;
};

const heldBeside = (group: Condition, outer: Scope['held']): Scope['held'] => {
  const held = new Map(outer);
  for (const child of conjuncts(group)) {
    if (conditionShape(child) !== 'field') continue;
    const { field, operator, value, caseInsensitive } = child as Rule;
    if (operator !== Operator.equals || typeof value !== 'string') continue;
    if (!resolveCaseInsensitive(caseInsensitive))
      held.set(formatPathSegments(pathSegments(field)), value);
  }
  return held;
};

const comparesValue = (rule: Rule | DateRule): boolean =>
  'dateOperator' in rule || !(NO_VALUE_OPERATORS.includes(rule.operator) || rule.value === null);
