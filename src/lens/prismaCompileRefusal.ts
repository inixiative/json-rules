import { UsageError } from '../errors';
import { countsInAStep } from '../operatorCatalog';
import { visitCondition } from '../traverse';
import type { Condition } from '../types';
import { validateRule } from '../validation';
import { LensRefusal } from './policy';
import type { Lens } from './types.ts';

/** Throw a `LensRefusal` when a Prisma compile of a lens's own conditions, AND-ed at a visit,
 *  can't hold, as the rule validator reads it off their shape — no value read (`on` names them) —
 *  and, where no plan executor runs (`executedViaPlan: false`, as in a relation's where inside
 *  `toLensSelect`), a count, aggregate, or `rawWhere` leaf. */
export const assertPrismaCompilable = (
  lens: Lens,
  conditions: readonly Condition[],
  at: { mapName: string; modelName: string },
  on: string,
  executedViaPlan: boolean,
): void => {
  for (const condition of conditions) {
    const [issue] = validateRule(condition, {
      target: 'toPrisma',
      map: lens,
      mapName: at.mapName,
      model: at.modelName,
      rawWhere: executedViaPlan ? undefined : false,
    }).errors;
    if (issue) throw new LensRefusal(`${on}: ${issue.message}`, 'unsupported_clamp');
  }
  if (executedViaPlan) return;
  let counted = false;
  for (const condition of conditions)
    visitCondition(condition, (node) => {
      if ('aggregate' in node || countsInAStep(node as never)) counted = true;
    });
  if (counted) {
    throw new LensRefusal(
      `${on} needs a counting step (executePrismaPlan), which a relation's where in a select can't run`,
      'unsupported_clamp',
    );
  }
};

/** A compile of a lens's own condition: what it can't compile — on a literal the validator can't
 *  read — is a refusal from the lens (`on` names it), never a plain Error; a caller's missing
 *  input (the clock, a bind's value) stays the caller's usage error. */
export const compileOrRefuse = <T>(on: string, compile: () => T): T => {
  try {
    return compile();
  } catch (error) {
    if (error instanceof LensRefusal || error instanceof UsageError) throw error;
    throw new LensRefusal(`${on}: ${(error as Error).message}`, 'unsupported_clamp');
  }
};
