import type { LensFieldMap } from '../fieldMap/types';
import type { DeclaredWalk, MapWalkResult } from '../fieldMap/walk';
import type { CompileOptions, DateConfig } from '../types';

export type ToSqlResult = {
  sql: string;
  params: unknown[];
  joins: string[];
};

export type BuilderState = {
  params: unknown[];
  paramIndex: number;
  dateConfig?: DateConfig;
  // Map-aware state (only populated when map+model are provided)
  map?: LensFieldMap;
  currentModel?: string;
  currentAlias?: string;
  joinCounter?: { n: number };
  joins?: string[];
  // Registry: "parentAlias.fieldName" → assigned alias (prevents duplicate JOINs)
  joinRegistry?: Map<string, string>;
  // Call-scoped memo for canonicalKey during sibling arm deduplication
  keyCache?: WeakMap<object, string | null>;
  // Call-scoped memo for walkFieldPath per (model, field)
  walkCache?: Map<string, MapWalkResult | undefined>;
  // The list item a condition is being compiled for: `$`.
  item?: { sql: string; depth: number; walk: DeclaredWalk };
  // Optional placeholder hook for rendering `{ strings, params }` fragments (toPrisma rawWhere).
  rawWhereParam?: (index: number) => string;
};

export type ToSqlOptions = CompileOptions & {
  /** The root table alias; `t0` when a map is given. */
  alias?: string;
};
