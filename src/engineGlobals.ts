import { engineGlobals, registerEngineGlobals } from '@inixiative/globals';
import { isPlainObject } from 'es-toolkit';
import type { FuzzyConfig } from './fuzzy';
import {
  CLOCK_UNITS,
  type ClockUnit,
  isRelativeUnit,
  RELATIVE_UNITS,
  type RelativeUnit,
} from './operatorCatalog';

const PRISMA_PROVIDERS = [
  'postgresql',
  'mysql',
  'sqlite',
  'sqlserver',
  'cockroachdb',
  'mongodb',
] as const;

export type PrismaProvider = (typeof PRISMA_PROVIDERS)[number];

/** The SQL dialects the engine writes. `toSql` writes PostgreSQL; `toWhereSql` writes the
 *  engine's `jsonRules.sql.dialect`. */
export const SqlDialect = {
  postgres: 'postgres',
  mysql: 'mysql',
} as const;

export type SqlDialect = (typeof SqlDialect)[keyof typeof SqlDialect];

export type RawWhereFragment = {
  readonly strings: readonly string[];
  readonly values: readonly unknown[];
};

export type RawWhereRuntime = {
  readonly rawWhere: (
    fragment: RawWhereFragment,
    options?: { anchorField?: string; anchorColumn?: string; name?: string },
  ) => Record<string, unknown>;
  readonly self: symbol;
  /** Per-client capability check verifying the executing Prisma client splices rawWhere leaves for the target provider. */
  readonly isRawWhereClient: (
    client: unknown,
    provider?: 'postgres' | 'mysql' | 'sqlite',
  ) => boolean;
};

export type PrismaRawWhereSetting = boolean | RawWhereRuntime;

declare module '@inixiative/globals' {
  interface EngineGlobalValues {
    /** Default for string operators; a rule's own `caseInsensitive` overrides it. */
    'jsonRules.string.caseInsensitive': boolean;
    /** Default for string operators; a rule's own `fuzzy` overrides it. */
    'jsonRules.string.fuzzy': boolean | FuzzyConfig;
    'jsonRules.prismaOptions.datasource.provider': PrismaProvider;
    /** Prisma's `AnyNull`, which matches a DB NULL, a JSON null and an absent Json path. Defaults to
     *  your installed @prisma/client's; set it only to use another. */
    'jsonRules.prismaOptions.anyNull': unknown;
    /** Opt-in PostgreSQL raw SQL escape hatch for `toPrisma`. `true` enables compilation and
     *  validation (browser & unit tests); pass a `RawWhereRuntime` (`{ rawWhere, self, isRawWhereClient }`)
     *  on the server to materialize plans. */
    'jsonRules.prismaOptions.rawWhere': PrismaRawWhereSetting;
    /** The dialect SQL-writing functions that take one emit (`toWhereSql`, `toLensWhereSql`). */
    'jsonRules.sql.dialect': SqlDialect;
    /** The finest clock unit a rule may read, singular or plural: a rule naming a finer one
     *  fails to evaluate. */
    'jsonRules.clock.finestUnit': ClockUnit | RelativeUnit;
    /** Whether `validateRuleInLens` (and the `{ lens }` compilers) refuse rules that compare a
     *  source's label column. Defaults to `true`; relax inside `engineGlobals.with` only for
     *  ephemeral filters that are never saved. */
    'jsonRules.lens.strictSources': boolean;
  }
}

const assertCaseInsensitiveSetting = (value: unknown): void => {
  if (typeof value === 'boolean') return;
  throw new Error(`jsonRules.string.caseInsensitive is true or false (got ${String(value)}).`);
};

const isFuzzyLimit = (limit: unknown): boolean => limit === undefined || Number.isFinite(limit);

const assertFuzzySetting = (value: unknown): void => {
  if (typeof value === 'boolean') return;
  const config = value as FuzzyConfig | null;
  if (isPlainObject(config) && isFuzzyLimit(config?.maxDistance) && isFuzzyLimit(config?.maxRatio))
    return;
  throw new Error(
    `jsonRules.string.fuzzy is true, false or { maxDistance?, maxRatio? } (got ${String(value)}).`,
  );
};

const assertRawWhereSetting = (value: unknown): void => {
  if (typeof value === 'boolean') return;
  const runtime = value as RawWhereRuntime | null;
  if (
    typeof runtime?.rawWhere === 'function' &&
    typeof runtime.self === 'symbol' &&
    typeof runtime.isRawWhereClient === 'function'
  )
    return;
  throw new Error(
    'jsonRules.prismaOptions.rawWhere must be a boolean or a RawWhereRuntime ({ rawWhere, self, isRawWhereClient }).',
  );
};

const assertPrismaProvider = (value: unknown): void => {
  if ((PRISMA_PROVIDERS as readonly unknown[]).includes(value)) return;
  throw new Error(
    `datasource provider '${String(value)}' is not a Prisma provider: ${PRISMA_PROVIDERS.join(', ')} are.`,
  );
};

const assertSqlDialect = (value: unknown): void => {
  if (Object.values<unknown>(SqlDialect).includes(value)) return;
  throw new Error(
    `jsonRules.sql.dialect '${String(value)}' is not a SQL dialect: ${Object.values(SqlDialect).join(', ')} are.`,
  );
};

const assertFinestUnit = (value: unknown): void => {
  if ((CLOCK_UNITS as readonly unknown[]).includes(value)) return;
  if (typeof value === 'string' && isRelativeUnit(value)) return;
  throw new Error(
    `jsonRules.clock.finestUnit reads a clock unit, singular or plural (got ${String(value)}).`,
  );
};

const assertStrictSourcesSetting = (value: unknown): void => {
  if (typeof value === 'boolean') return;
  throw new Error(`jsonRules.lens.strictSources is true or false (got ${String(value)}).`);
};

registerEngineGlobals(
  'jsonRules',
  {
    'string.caseInsensitive': false,
    'string.fuzzy': false,
    'prismaOptions.datasource.provider': 'postgresql',
    'prismaOptions.anyNull': undefined,
    'prismaOptions.rawWhere': false,
    'sql.dialect': SqlDialect.postgres,
    'clock.finestUnit': 'second',
    'lens.strictSources': true,
  },
  {
    'string.caseInsensitive': assertCaseInsensitiveSetting,
    'string.fuzzy': assertFuzzySetting,
    'prismaOptions.datasource.provider': assertPrismaProvider,
    'prismaOptions.rawWhere': assertRawWhereSetting,
    'sql.dialect': assertSqlDialect,
    'clock.finestUnit': assertFinestUnit,
    'lens.strictSources': assertStrictSourcesSetting,
  },
);

// Providers whose Prisma connector accepts `mode: 'insensitive'` (QueryMode). The
// rest are case-insensitive by collation and reject the argument.
const QUERY_MODE_PROVIDERS: ReadonlySet<PrismaProvider> = new Set([
  'postgresql',
  'cockroachdb',
  'mongodb',
]);

export const supportsQueryMode = (provider: PrismaProvider): boolean =>
  QUERY_MODE_PROVIDERS.has(provider);

/** Whether Prisma takes `gte` / `lte` on a whole Json column. */
export const supportsJsonRange = (provider: PrismaProvider): boolean =>
  provider === 'postgresql' || provider === 'cockroachdb';

// A rule's explicit flag wins; otherwise fall back to the engine-global default.
export const resolveCaseInsensitive = (ruleFlag?: boolean): boolean =>
  ruleFlag ?? engineGlobals.get('jsonRules.string.caseInsensitive');

// Resolve a rule's fuzzy flag against the global default, normalized to a config or false.
export const resolveFuzzy = (ruleFlag?: boolean | FuzzyConfig): FuzzyConfig | false => {
  const resolved = ruleFlag ?? engineGlobals.get('jsonRules.string.fuzzy');
  if (!resolved) return false;
  return resolved === true ? {} : resolved;
};

/** The engine's `jsonRules.prismaOptions.anyNull`, or undefined when the app sets none. */
export const prismaAnyNullSetting = (): unknown =>
  engineGlobals.get('jsonRules.prismaOptions.anyNull');

/** A call's own provider, or the engine's `jsonRules.prismaOptions.datasource.provider`. Throws on
 *  a call's value that is no Prisma provider. */
export const prismaProvider = (callProvider?: PrismaProvider): PrismaProvider => {
  if (callProvider === undefined)
    return engineGlobals.get('jsonRules.prismaOptions.datasource.provider');
  assertPrismaProvider(callProvider);
  return callProvider;
};

/** The engine's `jsonRules.sql.dialect`. */
export const sqlDialect = (): SqlDialect => engineGlobals.get('jsonRules.sql.dialect');

/** The engine's `jsonRules.clock.finestUnit`, set singular or plural, as the one clock unit it names. */
export const clockFloor = (): ClockUnit => {
  const unit = engineGlobals.get('jsonRules.clock.finestUnit');
  return isRelativeUnit(unit) ? RELATIVE_UNITS[unit].clock : unit;
};

/** The `RawWhereRuntime` the app set as `jsonRules.prismaOptions.rawWhere`, or null when the setting is a boolean. */
export const prismaRawWhereRuntime = (): RawWhereRuntime | null => {
  const setting = engineGlobals.get('jsonRules.prismaOptions.rawWhere');
  return typeof setting === 'boolean' ? null : setting;
};

/** Whether PostgreSQL rawWhere mode is active for a `toPrisma` compile or validation call. */
export const isPrismaRawWhereEnabled = (options?: {
  rawWhere?: boolean;
  datasource?: { provider?: PrismaProvider };
}): boolean => {
  if (options?.rawWhere === false) return false;
  const enabled =
    options?.rawWhere === true || Boolean(engineGlobals.get('jsonRules.prismaOptions.rawWhere'));
  if (!enabled) return false;
  return prismaProvider(options?.datasource?.provider) === 'postgresql';
};

/** Whether a lens gate refuses rules that compare a source's label (`jsonRules.lens.strictSources`). */
export const isStrictSourcesEnabled = (): boolean =>
  engineGlobals.get('jsonRules.lens.strictSources');
