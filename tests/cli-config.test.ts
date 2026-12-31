import { spawnSync } from 'node:child_process';
import { copyFileSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { afterAll, expect, test } from 'vitest';
import { defineConfig } from '../packages/cli/src/config.js';

const root = mkdtempSync(join(tmpdir(), 'vsc-config-'));
afterAll(() => rmSync(root, { recursive: true, force: true }));
function fixture() {
  const cwd = mkdtempSync(join(root, 'project-'));
  const write = (name: string, source: string) => writeFileSync(join(cwd, name), source);
  copyFileSync('examples/discount.js', join(cwd, 'discount.js'));
  const run = (...args: string[]) =>
    spawnSync(process.execPath, [resolve('packages/cli/dist/cli.js'), ...args], { cwd, encoding: 'utf8' });
  return { cwd, write, run };
}

test('study metrics are opt-in and distinguish call selection from solver work', () => {
  const { run } = fixture();
  const plain = JSON.parse(run('check', '--json', 'discount.js').stdout);
  expect(plain).not.toHaveProperty('metrics');
  const result = JSON.parse(run('check', '--json', '--study-metrics', 'discount.js').stdout);
  expect(result.verified).toEqual(plain.verified);
  expect(result.metrics.sites).toEqual([]);
  expect(result.metrics.attempts).toBeGreaterThan(0);
  expect(result.metrics.peakRSSKiB).toBeGreaterThan(0);
}, 60000);

test('bare vsc uses computed TS defaults, CLI flags and explicit inputs win', () => {
  const { write, run } = fixture();
  write('verify.config.js', 'throw Error("wrong priority")');
  write('files.ts', "export const files: string[] = ['dis*.js', 'discount.js'];");
  write('verify.config.ts', "import {files} from './files.ts'; export default {files, json: true, safeInteger: true};");
  expect(JSON.parse(run().stdout).verified).toEqual(['discount']);
  expect(run('check', '--no-json', '--mixed').stdout).toContain('1 verified');
  expect(run('check', '--format', 'github').status).toBe(0);
  write('verify.config.ts', "export default {project: 'missing', json: true}");
  expect(JSON.parse(run('discount.js').stdout).verified).toEqual(['discount']);
}, 60000);

test('config paths are relative to their file and CLI project replaces the configured globs', () => {
  const { cwd, write, run } = fixture();
  mkdirSync(join(cwd, 'config'));
  write('config/custom.js', "module.exports = { project: '../tsconfig.json', json: true }");
  write(
    'tsconfig.json',
    '{"compilerOptions":{"allowJs":true,"target":"es2022","strict":true},"files":["discount.js"]}',
  );
  write('verify.config.js', "export default { files: ['missing/*.ts'], json:true }");
  expect(JSON.parse(run('--config', 'config/custom.js').stdout).verified).toEqual(['discount']);
  expect(JSON.parse(run('check', '-p', '.').stdout).verified).toEqual(['discount']);
  expect(run('check').stderr).toContain('No source file matches');
}, 60000);

test('configured exports use the existing handlers and respect explicit commands and flags', () => {
  const { write, run } = fixture();
  const config = defineConfig({ files: ['dis*.js'], export: { type: 'lean', package: 'store@1.0.0' } });
  write('verify.config.js', 'export default ' + JSON.stringify(config));
  expect(run('--package', 'demo@2.0.0').stdout).toContain('-- demo@2.0.0 / discount.js / export discount');
  expect(JSON.parse(run('check', '--json').stdout).verified).toEqual(['discount']);
  write(
    'verify.config.js',
    `export default {export:{type:'tla-ts', file:'discount.js', module:'store',
    function:'discount', domain:{price:['3n'],coupon:['1n']}}}`,
  );
  expect(run().stdout).toContain('import { discount as subject } from "store"');
  expect(run('export-tla', '--module', 'shop').stdout).toContain('from "shop"');
  expect(run('export-lean').stderr).toContain('exactly one source');
}, 60000);

test('skip executable config for metadata and opt-out, diagnose broken or missing files', () => {
  const { write, run } = fixture();
  write('verify.config.js', "throw new Error('config executed')");
  for (const flag of ['--help', '--version', '__opencli']) expect(run(flag).status).toBe(0);
  expect(run('--no-config', 'discount.js').status).toBe(0);
  expect(run()).toMatchObject({ status: 2, stderr: expect.stringContaining('config executed') });
  expect(run('--config=absent.ts').stderr).toContain('absent.ts');
  for (const invalid of ['{files:[]}', "{project:'.',files:['discount.js']}", '{jsno:true}', "{json:'false'}"]) {
    write('verify.config.js', 'export default ' + invalid);
    expect(run()).toMatchObject({ status: 2, stderr: expect.stringContaining('verify.config.js') });
  }
}, 60000);

test('strict store checking is opt-in through check and its config', () => {
  const { write, run } = fixture();
  write(
    'counter.ts',
    `
    export class Counter {
      n: number = 0;
      set(x: number): void { this.n = x; }
      /** @ensures result === true */
      isNumber(): boolean { return typeof this.n === 'number'; }
    }
    export function change(c: Counter): void { (c as any).set('x'); }
  `,
  );
  const check = (...args: string[]) => JSON.parse(run('check', 'counter.ts', '--json', ...args).stdout);
  const strict = check('--strict-stores');
  expect(strict.diagnostics).toEqual(
    expect.arrayContaining([expect.objectContaining({ message: expect.stringContaining('Strict stores:') })]),
  );
  write('verify.config.js', 'export default { strictStores: true }');
  expect(check()).toEqual(strict);
  expect(check('--no-strict-stores')).toEqual(check('--no-config'));
}, 60000);

test('checked frames accept a proved call through both the config and the CLI', () => {
  const { write, run } = fixture();
  write(
    'point.js',
    `export class Point {
      x = 1;
      /** @reads none
       * @writes this.x
       * @ensures Object.is(this.x, 0) */
      clear() { this.x = 0; }
      /** @ensures this.x === 0 */
      run() { this.clear(); }
    }`,
  );
  const config = defineConfig({ isolated: true, files: ['point.js'], json: true });
  write('verify.config.js', 'export default ' + JSON.stringify(config));
  const sites = (...flags: string[]) => JSON.parse(run('check', '--study-metrics', ...flags).stdout).metrics.sites;
  expect(sites()).toMatchObject([{ callee: 'Point.clear' }]);
  expect(sites('--no-checked-frames')).toEqual([]);
  write('verify.config.js', 'export default ' + JSON.stringify({ ...config, checkedFrames: false }));
  expect(sites()).toEqual([]);
  expect(sites('--checked-frames')).toHaveLength(1);
  const checked = JSON.parse(run('check').stdout);
  expect(checked).toMatchObject({ verified: ['Point.clear', 'Point.run'], diagnostics: [] });
  expect(
    JSON.parse(run('check', '--no-config', '--isolated', '--checked-frames', '--json', 'point.js').stdout),
  ).toEqual(checked);
}, 60000);

test('store identity refines strict stores through config and CLI', () => {
  const { write, run } = fixture();
  write(
    'local.js',
    `
    export class Counter {
      x = 0;
      /** @ensures result === true */
      ok() { return typeof this.x === 'number'; }
    }
    export function work(value) {
      const tmp = { x: 0 };
      const alias = tmp;
      alias.x = value;
    }
  `,
  );
  const config = defineConfig({
    isolated: true,
    files: ['local.js'],
    json: true,
    strictStores: true,
  });
  write('verify.config.js', 'export default ' + JSON.stringify(config));
  const check = (...args: string[]) => JSON.parse(run('check', ...args).stdout);
  expect(check()).toMatchObject({ verified: ['Counter.ok'], diagnostics: [] });
  expect(check('--no-store-identity').verified).toEqual([]);
  write('verify.config.js', 'export default ' + JSON.stringify({ ...config, storeIdentity: false }));
  expect(check().verified).toEqual([]);
  expect(check('--store-identity').verified).toEqual(['Counter.ok']);
  expect(
    check('--no-config', '--isolated', '--strict-stores', '--store-identity', '--json', 'local.js').verified,
  ).toEqual(['Counter.ok']);
}, 60000);
