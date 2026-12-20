import { afterAll, afterEach, beforeAll, describe, expect, test } from 'bun:test';
import { mkdirSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { createRequire } from 'node:module';
import { join } from 'node:path';
import type { FieldMap } from '@inixiative/field-map';
import { engineGlobals } from '@inixiative/globals';
import type * as JsonRules from '../index';
import { Operator } from '../index';

const root = join(import.meta.dir, '..');
// Inside the repository, so the built files resolve their dependencies.
const scratch = join(root, 'tmp');

let outDir: string;
let esm: typeof JsonRules;
let cjs: typeof JsonRules;

beforeAll(async () => {
  mkdirSync(scratch, { recursive: true });
  outDir = mkdtempSync(join(scratch, 'bundle-'));
  const build = Bun.spawnSync(['bunx', 'tsup', '--out-dir', outDir], { cwd: root });
  if (build.exitCode !== 0) throw new Error(build.stderr.toString());
  esm = await import(join(outDir, 'index.js'));
  cjs = createRequire(import.meta.url)(join(outDir, 'index.cjs'));
}, 120_000);

afterEach(() => engineGlobals.reset());
afterAll(() => rmSync(outDir, { recursive: true, force: true }));

describe('the built ESM and CJS copies in one process', () => {
  test('are two copies that read the same settings', () => {
    expect(esm.check).not.toBe(cjs.check);
    const rule = { field: 'name', operator: Operator.equals, value: 'ACME' };
    for (const copy of [esm, cjs]) expect(copy.check(rule, { name: 'acme' })).not.toBe(true);
    engineGlobals.with({ 'jsonRules.string.caseInsensitive': true }, () => {
      for (const copy of [esm, cjs]) expect(copy.check(rule, { name: 'acme' })).toBe(true);
    });
  });

  test('run a raw-where plan the other one compiled, and still refuse a cloned one', async () => {
    const self = Symbol('self');
    engineGlobals.set('jsonRules.prismaOptions.rawWhere', {
      self,
      rawWhere: ({ strings, values }) => ({ strings, values }),
      isRawWhereClient: () => true,
    });
    const map: FieldMap = {
      models: { User: { fields: { name: { kind: 'scalar', type: 'String' } } } },
    };
    for (const [compiler, executor] of [
      [esm, cjs],
      [cjs, esm],
    ]) {
      const plan = compiler.toPrisma({ field: 'name', operator: Operator.matches, value: '^A' }, {
        map,
        model: 'User',
      } as never);
      const where = await executor.executePrismaPlan(plan, {});
      expect(where.values).toEqual([self, '^A']);
      await expect(executor.executePrismaPlan(structuredClone(plan), {})).rejects.toThrow(
        /not emitted/,
      );
    }
  });
});

test('the published types declare the settings on @inixiative/globals', () => {
  for (const file of ['index.d.ts', 'index.d.cts']) {
    const dts = readFileSync(join(outDir, file), 'utf8');
    expect(dts).toContain("declare module '@inixiative/globals'");
    expect(dts).toContain("'jsonRules.clock.finestUnit'");
  }
});
