import type { PrismaProvider } from '../engineGlobals';
import type { CompileOptions } from '../types';
import type { SentinelRef } from './sentinels';

export type PrismaWhere = Record<string, unknown>;

export type StepRef = { __step: number };

export type RawWhereParam =
  | { readonly kind: 'self' }
  | { readonly kind: 'value'; readonly value: unknown };

export type RawWherePayload = {
  readonly v: 1;
  readonly strings: readonly string[];
  readonly params: readonly RawWhereParam[];
  readonly anchorField: string;
};

export type RawWhereRef = { readonly __rawWhere: RawWherePayload };

export type GroupByStep = {
  operation: 'groupBy';
  /** Where `args` holds this plan's own references; only those are resolved. */
  refs?: SentinelRef[];
  model: string;
  args: {
    by: string[];
    where: Record<string, unknown>;
    having?: Record<string, unknown>;
  };
  extract: string;
};

export type WhereStep = {
  operation: 'where';
  where: Record<string, unknown>;
  /** Where `where` holds this plan's own references; only those are resolved. */
  refs?: SentinelRef[];
};

export type PrismaStep = GroupByStep | WhereStep;

// steps is always present; the last entry is always a WhereStep.
// GroupBySteps precede it when count-based relation filtering is needed.
export type ToPrismaResult = {
  steps: PrismaStep[];
};

export type ToPrismaOptions = CompileOptions & {
  datasource?: { provider?: PrismaProvider };
  /** Override `engineGlobals` `'jsonRules.prismaOptions.rawWhere'` for this compile call. */
  rawWhere?: boolean;
};

// Mutable state threaded through build calls to accumulate intermediate groupBy steps
export type PrismaBuildState = {
  steps: GroupByStep[];
  /** Canonical key → step index for deduplicating identical groupBy steps within one compile. */
  stepIndexByKey?: Map<string, number>;
};
