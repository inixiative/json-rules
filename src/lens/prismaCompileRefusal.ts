import { separatedKey } from '@inixiative/field-map';
import { UsageError } from '../errors';
import { countsInAStep } from '../operatorCatalog';
import { visitCondition } from '../traverse';
import type { Condition } from '../types';
import { validateRule } from '../validation';
import { LensRefusal, type Policy } from './policy.ts';

/** Throw a `LensRefusal` when a Prisma compile of a lens's own conditions, AND-ed at a visit,
 *  can't hold, as the rule validator reads it off their shape — no value read (`on` names them) —
 *  and, where no plan executor runs (`executedViaPlan: false`, as in a relation's where inside
 *  `toLensSelect`), a count, aggregate, or `rawWhere` leaf. Each condition is read once per call
 *  and model. */
export const assertPrismaCompilable = (
  policy: Policy,
  conditions: readonly Condition[],
  at: { mapName: string; modelName: string },
  on: string,
  executedViaPlan: boolean,
): void => {
  const key = separatedKey(at.mapName, at.modelName, executedViaPlan ? '1' : '0');
  for (const condition of conditions) {
    if (typeof condition === 'boolean') continue;
    const read = policy.memo?.compiles.get(condition) ?? new Map<string, string | null>();
    policy.memo?.compiles.set(condition, read);
    let problem = read.get(key);
    if (problem === undefined) {
      const [issue] = validateRule(condition, {
        target: 'toPrisma',
        map: policy.lens,
        mapName: at.mapName,
        model: at.modelName,
        rawWhere: executedViaPlan ? undefined : false,
      }).errors;
      problem = issue ? issue.message : null;
      read.set(key, problem);
    }
    if (problem !== null) throw new LensRefusal(`${on}: ${problem}`, 'unsupported_clamp');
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
