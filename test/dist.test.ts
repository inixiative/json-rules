import { afterEach, beforeAll, describe, expect, test } from 'bun:test';
import { existsSync, readFileSync, rmSync } from 'node:fs';
import { createRequire } from 'node:module';
import { join } from 'node:path';
import type { FieldMap } from '@inixiative/field-map';
import { engineGlobals } from '@inixiative/globals';
import type * as JsonRules from '../index';
import { Operator } from '../index';
import type { LensFieldMap } from '../src/fieldMap/types';
import { getWhere } from './fixtures/helpers';

// Browser bundles (rules-builder, an app's storybook) reach the whole package: a top-level
// 'node:module' import breaks them. Prisma's AnyNull is still resolved on the server.

const root = join(import.meta.dir, '..');
// Under the repo so the built files resolve the installed @prisma/client.
const out = join(root, 'node_modules', '.cache', 'json-rules-dist-test');
const requireHere = createRequire(import.meta.url);

const map: LensFieldMap = {
  models: { Row: { fields: { metadata: { kind: 'scalar', type: 'Json' } } } },
};
const jsonNullCheck = { field: 'metadata', operator: 'isEmpty' } as const;
const prismaAnyNull = (requireHere('@prisma/client/runtime/client') as { AnyNull: unknown })
  .AnyNull;

// Prisma knows AnyNull by identity.
const nullBranch = (where: Record<string, unknown>): unknown =>
  (where.OR as { metadata: { equals: unknown } }[])[0].metadata.equals;

let esm: typeof JsonRules;
let cjs: typeof JsonRules;

beforeAll(async () => {
  rmSync(out, { recursive: true, force: true });
  const build = Bun.spawnSync(['bunx', 'tsup', '--out-dir', out], { cwd: root });
  if (build.exitCode !== 0) throw new Error(build.stderr.toString());
  esm = await import(join(out, 'index.js'));
  cjs = requireHere(join(out, 'index.cjs'));
}, 120_000);

afterEach(() => engineGlobals.reset());

describe('the built dist', () => {
  test('imports no node:module at the top level', () => {
    const esmCode = readFileSync(join(out, 'index.js'), 'utf8');
    const cjsCode = readFileSync(join(out, 'index.cjs'), 'utf8');
    // Matched as booleans: a failure would otherwise print the whole bundle.
    expect(/from\s*["'](node:)?module["']/.test(esmCode)).toBe(false);
    expect(/import\s*\(?\s*["'](node:)?module["']/.test(esmCode)).toBe(false);
    expect(/require\(\s*["'](node:)?module["']\s*\)/.test(cjsCode)).toBe(false);
  });

  test("ESM compiles a Json null check with the installed Prisma's AnyNull", () => {
    const where = getWhere(esm.toPrisma(jsonNullCheck, { map, model: 'Row' }));
    expect(nullBranch(where)).toBe(prismaAnyNull);
  });

  test("CJS compiles a Json null check with the installed Prisma's AnyNull", () => {
    const where = getWhere(cjs.toPrisma(jsonNullCheck, { map, model: 'Row' }));
    expect(nullBranch(where)).toBe(prismaAnyNull);
  });

  test("emits every file package.json's exports name, CJS types included", () => {
    const pkg = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8')) as {
      exports: Record<string, Record<string, Record<string, string>>>;
    };
    const { import: esmEntry, require: cjsEntry } = pkg.exports['.'];
    expect(cjsEntry.types).toBe('./dist/index.d.cts');
    for (const file of [esmEntry.types, esmEntry.default, cjsEntry.types, cjsEntry.default])
      expect(existsSync(join(out, file.replace('./dist/', '')))).toBe(true);
  });
});

describe('the built ESM and CJS copies in one realm', () => {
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
    const dts = readFileSync(join(out, file), 'utf8');
    expect(dts).toContain("declare module '@inixiative/globals'");
    expect(dts).toContain("'jsonRules.clock.finestUnit'");
    expect(dts).toContain("'jsonRules.lens.strictSources'");
  }
});
