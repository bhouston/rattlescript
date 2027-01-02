import { heapMiB, milliseconds } from '../packages/cli/src/quantities.js';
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
    export function change(value: any) {
      const tmp = { n: value };
      const alias = tmp;
      alias.n = value;
      return tmp;
    }
  `,
  );
  const check = (...args: string[]) => JSON.parse(run('check', 'counter.ts', '--json', ...args).stdout);
  const strict = check('--strict-stores');
  expect(strict.diagnostics).toEqual(
    expect.arrayContaining([expect.objectContaining({ message: expect.stringContaining('Strict stores:') })]),
  );
  write('verify.config.js', 'export default { strictStores: true }');
  expect(check()).toEqual(strict);
  const ordinary = check('--no-config');
  expect(ordinary.verified).toContain('Counter.isNumber');
  expect(check('--no-strict-stores')).toEqual(ordinary);
}, 60000);

test('checked frames accept a proved call by default', () => {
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
  expect(run('check', '--no-checked-frames').status).toBe(2);
  const checked = JSON.parse(run('check').stdout);
  expect(checked).toMatchObject({ verified: ['Point.clear', 'Point.run'], diagnostics: [] });
  expect(JSON.parse(run('check', '--no-config', '--isolated', '--json', 'point.js').stdout)).toEqual(checked);
}, 60000);

test('strict stores tracks confined objects through config and CLI', () => {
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
  expect(run('check', '--no-store-identity').status).toBe(2);
  expect(check('--no-config', '--isolated', '--strict-stores', '--json', 'local.js').verified).toEqual(['Counter.ok']);
}, 60000);

test('bare vsc and JSON checks contain a worker crash after a completed proof', () => {
  const { run, write } = fixture();
  write(
    'verify.config.js',
    `
    const send = process.send.bind(process);
    process.send = (event) => {
      if (event.status === 'verified') {
        send(event);
        process.kill(process.pid, 'SIGKILL');
      } else send(event);
    };
    export default { files: ['discount.js'] };
  `,
  );
  const plain = run();
  expect(plain.status).toBe(2);
  expect(plain.stderr).toContain('Partial results');
  expect(plain.stderr).toContain('verified discount');
  const json = run('check', '--json', '--review');
  expect(json.status).toBe(2);
  expect(JSON.parse(json.stdout)).toMatchObject({
    complete: false,
    outcomes: [{ name: 'discount', status: 'verified', summary: { name: 'discount' } }],
  });
}, 60000);

test('near the heap limit, stop before checking stores and report only completed proofs', () => {
  const { run, write } = fixture();
  write(
    'verify.config.js',
    `
    const v8 = process.getBuiltinModule('node:v8');
    v8.getHeapStatistics = () => ({ heap_size_limit: 100, used_heap_size: 99 });
    export default { files: ['discount.js', 'lamp.js'], json: true };
  `,
  );
  write(
    'lamp.js',
    `export class Lamp {
    constructor() {
      /** @type {boolean} */
      this.f = false;
    }
    /** @ensures result === true || result === false */
    read() { return this.f; }
  }`,
  );
  const result = run();
  expect(result.status).toBe(2);
  expect(JSON.parse(result.stdout)).toMatchObject({
    complete: false,
    error: expect.stringContaining('heap'),
    outcomes: [{ name: 'discount', status: 'verified' }],
  });
}, 60000);

test('reserve 1 GiB above the 2 GiB worker budget and respect explicit Node limits', () => {
  const { cwd, write } = fixture();
  write(
    'verify.config.js',
    `
    console.log(process.getBuiltinModule('node:v8').getHeapStatistics().heap_size_limit / 2 ** 20);
    export default {files: ['discount.js']};
  `,
  );
  function heap(nodeArgs: string[], options = '') {
    const result = spawnSync(process.execPath, [...nodeArgs, resolve('packages/cli/dist/cli.js')], {
      cwd,
      encoding: 'utf8',
      env: { ...process.env, NODE_OPTIONS: options },
    });
    expect(result.status, result.stderr).toBe(0);
    return Number(result.stdout.split('\n')[0]);
  }
  expect(heap([])).toBe(3072);
  expect(heap(['--max-heap-size=768'])).toBe(768);
  expect(heap(['--max-old-space-size=8192'])).toBeGreaterThanOrEqual(8192);
  expect(heap([], '--max-old-space-size=2048')).toBeGreaterThanOrEqual(2048);
}, 60000);

test('solver attempts default to ten seconds and CLI timeouts override the project setting', () => {
  const { run, write } = fixture();
  function timeout(...args: string[]) {
    const result = run('check', '--trace-solver', ...args, 'discount.js');
    expect(result.status, result.stderr).toBe(0);
    return JSON.parse(result.stderr.split('\n')[0]).timeoutMs;
  }
  expect(timeout()).toBe(10_000);
  write('verify.config.js', 'export default { queryTimeout: 30 }');
  expect(timeout()).toBe(30_000);
  expect(timeout('--query-timeout', '1.5')).toBe(1500);
  write('verify.config.js', "export default { queryTimeout: '2500MS' }");
  expect(timeout()).toBe(2500);
  expect(timeout('--query-timeout', '15S')).toBe(15_000);
  expect(run('check', '--query-timeout-ms', '1000', 'discount.js').status).toBe(2);
  expect(run('check', '--query-timeout', '0', 'discount.js').status).toBe(2);
}, 60000);

test('resolve the worker heap before checking and evaluate config only once', () => {
  const { write, run } = fixture();
  write('verify.config.js', "console.error('read once');export default {heapSize: '1.5GB', files:['discount.js']};");
  for (const [args, mb] of [
    [[], 1536],
    [['--heap-size', '2048m'], 2048],
  ] as const) {
    const result = run('--json', '--study-metrics', ...args);
    expect(result.status, result.stderr).toBe(0);
    expect(result.stderr.match(/read once/g)).toHaveLength(1);
    expect(JSON.parse(result.stdout).metrics).toMatchObject({
      heapBudgetBytes: mb * 2 ** 20,
      heapLimitBytes: (mb + 1024) * 2 ** 20,
    });
  }
  for (const n of ['0', '-1', '1.3tb', 'abc']) expect(run('--heap-size', n).status).toBe(2);
}, 60000);

test('heap units are case insensitive and unsuffixed amounts are bytes', () => {
  for (const input of [
    1610612736,
    '1610612736',
    '1610612736B',
    '1572864k',
    '1572864Kb',
    '1536M',
    '1536mb',
    '1.5g',
    '1.5GB',
  ])
    expect(heapMiB(input)).toBe(1536);
  expect(heapMiB('0.5G')).toBe(512);
  expect(heapMiB('1.01m')).toBe(2);
  for (const invalid of ['1gbb', '-1', 'NaN', '0', '1e2', '2 tb']) expect(() => heapMiB(invalid)).toThrow();
});

test('durations use seconds by default and round up to whole milliseconds', () => {
  for (const input of [1.25, '1.25s', '1.25S', '1250mS', '1250'])
    expect(milliseconds(input)).toBe(input === '1250' ? 1250000 : 1250);
  expect(milliseconds('2.007')).toBe(2007);
  expect(milliseconds('.1ms')).toBe(1);
  for (const value of ['0', 'nan', '-1', '2h', '123456789s']) expect(() => milliseconds(value)).toThrow();
});

test('stop a check cleanly when the budget is already exhausted at startup', () => {
  const result = fixture().run('check', '--heap-size', '1m', '--json', 'discount.js');
  expect(result.status).toBe(2);
  expect(result.stderr).toContain('heap budget of 1 MiB');
  expect(JSON.parse(result.stdout)).toMatchObject({
    complete: false,
    error: expect.stringContaining('heap budget of 1 MiB'),
    outcomes: [],
  });
}, 30000);

test('the heap watcher can interrupt synchronous work on the verifier thread', () => {
  const result = spawnSync(
    process.execPath,
    [
      '--input-type=module',
      '--eval',
      `
    import { watchHeap } from './packages/cli/dist/heap.js';
    using heap = watchHeap(32);
    globalThis.keep = new Array(6_000_000).fill(1);
    const end = Date.now() + 5_000;
    while (Date.now() < end) {}
  `,
    ],
    { encoding: 'utf8', timeout: 10000 },
  );
  expect(result.stderr).toContain('heap budget of 32 MiB');
  expect(result.status).not.toBe(0);
}, 15000);

test.skipIf(process.platform === 'win32')(
  'diagnose a fatal V8 heap error without guessing from SIGABRT',
  () => {
    const { run, write } = fixture();
    const fatal = 'FATAL ERROR: Reached heap limit Allocation failed - JavaScript heap out of memory';
    for (const message of [fatal, 'unrelated abort']) {
      write(
        'verify.config.js',
        `
      import { writeSync } from 'node:fs';
      const send = process.send.bind(process);
      process.send = event => {
        send(event);
        if (event.status === 'verified') {
          writeSync(2, '${message}\\n');
          process.kill(process.pid, 'SIGABRT');
        }
      };
      export default {files: ['discount.js']};
    `,
      );
      const result = run('--json');
      expect(result.status).toBe(2);
      expect(result.stderr).toContain(message);
      const report = JSON.parse(result.stdout);
      expect(report).toMatchObject({
        complete: false,
        signal: 'SIGABRT',
        outcomes: [{ name: 'discount', status: 'verified' }],
      });
      if (message === fatal) {
        expect(report.error).toContain('JavaScript heap out of memory (V8 limit 3072 MiB)');
        expect(result.stderr).toContain(report.error);
      } else expect(report).not.toHaveProperty('error');
    }
  },
  60000,
);

test('keep the completed proof when a progress checkpoint detects the heap budget', () => {
  const { run, write } = fixture();
  write(
    'verify.config.js',
    `
    const send = process.send.bind(process);
    const v8 = process.getBuiltinModule('node:v8');
    process.send = event => {
      send(event);
      if (event.status === 'verified') {
        v8.getHeapStatistics = () => ({ heap_size_limit: 3 * 2 ** 30, used_heap_size: 2 * 2 ** 30 + 1 });
      }
    };
    export default {files: ['discount.js']};
  `,
  );
  const result = run('--json');
  expect(result.status).toBe(2);
  expect(JSON.parse(result.stdout)).toMatchObject({
    complete: false,
    error: expect.stringContaining('heap budget of 2048 MiB'),
    outcomes: [{ name: 'discount', status: 'verified' }],
  });
}, 30000);
