import { planModules } from '../packages/core/src/modular.js';
import { checkSettings } from '../packages/core/src/settings.js';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { test, expect, afterAll } from 'vitest';
import { verify, reviewContracts } from '../packages/core/src/verify.js';

const dir = mkdtempSync(join(tmpdir(), 'vsc-modular-'));
afterAll(() => rmSync(dir, { force: true, recursive: true }));
function write(name: string, source: string) {
  const path = join(dir, name);
  writeFileSync(path, source);
  return path;
}
function sources(js: boolean) {
  return Array.from({ length: 17 }, (_, i) =>
    write(
      (js ? 'jspart' : 'part') + i + (js ? '.js' : '.ts'),
      '/** ' +
        (js ? '@param {boolean} x\n * ' : '') +
        '@ensures result === x */\nexport function ' +
        (i % 16 === 0 ? 'same' : 'f' + i) +
        '(x' +
        (js ? '' : ': boolean') +
        '){ return ' +
        (i === 15 ? '!' : '') +
        'x; }',
    ),
  );
}

test.each([true, false])(
  'preserve outcomes and duplicate names across independent batches with isolated=%s',
  async (isolated) => {
    const paths = sources(isolated);
    const sizes: number[] = [];
    const opts = { isolated, proofLevels: true };
    const original = await reviewContracts(paths, opts);
    expect(original.diagnostics).toHaveLength(1);
    expect(original.verified).toHaveLength(16);
    const report = await reviewContracts(paths, {
      ...opts,
      modular: true,
      onModuleBatch: (files) => sizes.push(files.length),
    });
    expect(sizes).toEqual([16, 1]);
    expect(report).toEqual(original);
  },
);

test('an imported failed proof cannot be assumed across the boundary', async () => {
  const paths = sources(false);
  write(
    'part16.ts',
    "import { f15 } from './part15.js';\n/** @ensures result === x */\nexport function call(x:boolean) {return f15(x);}",
  );
  const sizes: number[] = [];
  const report = await verify(paths, { modular: true, onModuleBatch: (f) => sizes.push(f.length) });
  expect(sizes).toEqual([17]);
  expect(report.verified).not.toContain('call');
  expect(report.diagnostics.some((d) => d.message.includes('Unverified callee'))).toBe(true);
});

test('bare CLI can combine opt-ins and disable them individually', () => {
  const files = [...sources(true), write('shared.d.ts', 'declare const shared: number;')];
  write(
    'verify.config.js',
    'export default ' +
      JSON.stringify({
        files,
        isolated: true,
        json: true,
        modular: true,
        assumeStableGlobals: true,
        assumeNoExternalAliasing: true,
      }),
  );
  const run = (...args: string[]) => {
    const r = spawnSync(process.execPath, [resolve('packages/cli/dist/cli.js'), ...args], {
      cwd: dir,
      encoding: 'utf8',
    });
    expect(r.status, r.stderr).toBe(1);
    return JSON.parse(r.stdout);
  };
  const result = run();
  expect(result.moduleBatches).toEqual([16, 1]);
  expect(result.proofLevels[0].reasons.join()).toMatch(/external aliases/);
  expect(result.proofLevels[0].reasons.join()).toMatch(/globals/);
  const strict = run('--no-modular', '--no-assume-stable-globals', '--no-assume-no-external-aliasing');
  expect(strict.moduleBatches).toBeUndefined();
  expect(strict.proofLevels[0].reasons).toEqual(['isolated declarations and field types hold at runtime']);
  expect(strict.verified).toEqual(result.verified);
});

test('give the runtime a turn to release linked programs while planning', async () => {
  let advanced = false;
  const timer = setTimeout(() => {
    advanced = true;
  }, 0);
  try {
    const plan = await planModules(sources(true), checkSettings({ isolated: true }));
    expect(plan?.batches).toHaveLength(2);
    expect(advanced).toBe(true);
  } finally {
    clearTimeout(timer);
  }
});
