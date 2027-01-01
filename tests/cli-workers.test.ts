import { spawnSync } from 'node:child_process';
import { copyFileSync, mkdtempSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { afterAll, expect, test } from 'vitest';

const cwd = mkdtempSync(join(tmpdir(), 'vsc-workers-'));
afterAll(() => rmSync(cwd, { recursive: true, force: true }));
const write = (file: string, text: string) => writeFileSync(join(cwd, file), text);
const cli = resolve('packages/cli/dist/cli.js');
const run = (...args: string[]) =>
  spawnSync(process.execPath, [cli, ...args], { cwd, encoding: 'utf8', timeout: 30000 });
for (const name of ['discount.js', 'refund.js', 'failing/clamp.ts', 'native/samples.vts', 'classes/counter.ts'])
  copyFileSync(join('examples', name), join(cwd, name.split('/').at(-1)!));
const files = ['discount.js', 'refund.js', 'clamp.ts', 'samples.vts', 'counter.ts'];
const observe = `
  const cp = process.getBuiltinModule('node:child_process');
  const fork = cp.fork;
  cp.fork = (...args) => {
    console.error('solver started');
    return fork(...args);
  };`;

const config = (workers?: number) =>
  write('verify.config.js', observe + 'export default ' + JSON.stringify({ files, workers, json: true }));

test('bare checks opt into reusable solver processes and the command line wins', () => {
  config();
  const serial = run();
  expect(serial.status).toBe(1);
  expect(serial.stderr).not.toContain('solver started');
  expect(JSON.parse(serial.stdout).verified).toContain('discount');
  config(2);
  for (const [args, count] of [
    [[], 2],
    [['check', '--workers', '1'], 0],
    [['--workers=3'], 3],
  ] as const) {
    const actual = run(...args);
    expect(actual.status, actual.stderr).toBe(serial.status);
    expect(actual.stderr.match(/solver started/g) ?? []).toHaveLength(count);
    expect(actual.stdout).toBe(serial.stdout);
  }
});

test('keep imported callees and their failures together and preserve review and policy results', () => {
  write(
    'caller.ts',
    "import { bad } from './bad.js';\n/** @ensures result === x */\nexport function caller(x: bigint) { return bad(x); }",
  );
  write('bad.ts', '/** @ensures result === x */\nexport function bad(x: bigint) { return x + 1n; }');
  const args = [
    'check',
    '--no-config',
    '--review',
    '--progress',
    '--require-postconditions',
    '--json',
    'caller.ts',
    'refund.js',
    'samples.vts',
  ];
  const serial = run(...args);
  const parallel = run(...args, '--workers', '2');
  expect(serial.status).toBe(1);
  const report = JSON.parse(serial.stdout);
  expect(report.verified).not.toContain('caller');
  expect(report.diagnostics.some((d: { message: string }) => d.message.includes('Unverified callee'))).toBe(true);
  expect(parallel.status, parallel.stderr).toBe(serial.status);
  expect(parallel.stdout).toBe(serial.stdout);
  expect(serial.stderr).toContain('reviewed');
  expect(parallel.stderr).toBe(serial.stderr);
});

test('reject invalid counts and never return a successful check after losing a solver', () => {
  for (const value of ['0', '-1', '1.5', 'bogus']) {
    const invalid = run('--no-config', '--workers', value, 'discount.js');
    expect(invalid.status).toBe(2);
    expect(invalid.stderr).toContain('workers');
  }
  write(
    'verify.config.js',
    `
    const cp = process.getBuiltinModule('node:child_process');
    const fork = cp.fork;
    let sent = 0;
    cp.fork = (...args) => {
      const child = fork(...args);
      const send = child.send.bind(child);
      child.send = (...args) => ++sent === 3 ? child.kill('SIGKILL') : send(...args);
      return child;
    };
    export default {workers: 2, files: ['discount.js','refund.js','samples.vts'], json: true};
  `,
  );
  const result = run();
  expect(result.status).toBe(2);
  expect(result.stderr).toContain('Proof worker stopped');
  expect(result.stdout).not.toContain('"diagnostics"');
  const report = JSON.parse(result.stdout);
  expect(report.complete).toBe(false);
  expect(report.outcomes).toContainEqual(expect.objectContaining({ status: 'verified' }));
});
