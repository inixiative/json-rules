import { isPrismaRawWhereEnabled } from '../engineGlobals';
import { resolveFieldMap } from '../fieldMap/resolveFieldMap';
import { relationTarget } from '../fieldMap/walk';
import type { RuleTarget } from '../operatorCatalog';
import { unknownKeyIssues } from '../unknownKeys';
import { isPlainObject } from './plainObject';
import type { ValidateRuleOptions, ValidationContext } from './types';

export const newContext = (options: ValidateRuleOptions = {}): ValidationContext => ({
  target: options.target ?? 'check',
  errors: [],
  map: resolveFieldMap(options.map, options.mapName, 'toPrisma'),
  scopeModels: [options.model],
  stepScopes: [false],
  rowKey: options.rowKey,
  rawWhere: isPrismaRawWhereEnabled({ rawWhere: options.rawWhere, datasource: options.datasource }),
});

export const pushIssue = (
  context: ValidationContext,
  path: string,
  code: string,
  message: string,
): void => {
  context.errors.push({ path, code, message });
};

export const refuseUnknownKeys = (
  node: unknown,
  allowed: readonly string[],
  label: string,
  path: string,
  context: ValidationContext,
): void => {
  if (isPlainObject(node))
    context.errors.push(...unknownKeyIssues(node as Record<string, unknown>, allowed, label, path));
};

// A relation node's condition / filter reads the relation's model one scope in.
export const enterScope = (
  context: ValidationContext,
  depth: number,
  field: unknown,
  step = false,
): void => {
  context.stepScopes[depth] = step || context.stepScopes[depth - 1] === true;
  const outer = context.scopeModels[depth - 1];
  context.scopeModels[depth] =
    context.map && outer && typeof field === 'string'
      ? (relationTarget(field, context.map, outer) ?? undefined)
      : undefined;
};

export const targetSlug = (target: RuleTarget): string => {
  if (target === 'toPrisma') return 'prisma';
  if (target === 'toSql') return 'sql';
  return 'check';
};
