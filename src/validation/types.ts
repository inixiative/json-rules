import type { PrismaProvider } from '../engineGlobals';
import type { FieldMapEntry, FieldMapSet, LensFieldMap } from '../fieldMap/types';
import type { RuleTarget } from '../operatorCatalog';
import type { Positive } from '../types';

export type ValidationIssue = {
  path: string;
  message: string;
  code: string;
};

export type ValidationResult = {
  ok: boolean;
  errors: ValidationIssue[];
};

/** Which engine a rule must compile for; `check` (the default) accepts every rule. The schema
 *  (`map` — a LensFieldMap, or a FieldMapSet with `mapName` — and `model`) lets the Prisma target
 *  accept a column compared with a column it can compile. */
export type ValidateRuleOptions = {
  target?: RuleTarget;
  map?: LensFieldMap | FieldMapSet;
  mapName?: string;
  model?: string;
  /** Override `engineGlobals` `'jsonRules.prismaOptions.rawWhere'` for `target: 'toPrisma'`. */
  rawWhere?: boolean;
  /** Override `engineGlobals` `'jsonRules.prismaOptions.datasource.provider'` for `target: 'toPrisma'`. */
  datasource?: { provider?: PrismaProvider };
  /** Refuse every shape that can hold on a value the row doesn't carry: `if`/`then`/`else`,
   *  array and aggregate rules, and the operators that hold on a missing value, less the
   *  exclusions `'guardedExclusions'` accepts. */
  positive?: Positive;
  /** Under `positive`, the column every row carries (`id`): a null check is accepted with an
   *  `exists` on its own row's key beside it in an `all`. Without it every null check is refused. */
  rowKey?: string;
};

export type ValidationContext = {
  target: RuleTarget;
  errors: ValidationIssue[];
  map?: LensFieldMap;
  /** The model each scope reads, outermost first (index = depth - 1), where the map knows it. */
  scopeModels: (string | undefined)[];
  /** Whether each scope sits inside a counting step (a count or relation aggregate condition). */
  stepScopes: boolean[];
  /** The item each scope is, where it is one of a list SQL unnests. */
  itemScopes: (FieldMapEntry | undefined)[];
  rowKey?: string;
  /** A lens has checked each value against the field it reaches, which a rule alone can't say. */
  valuesChecked?: boolean;
  /** Whether PostgreSQL `rawWhere` mode is enabled for `target === 'toPrisma'`. */
  rawWhere: boolean;
};
