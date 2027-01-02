import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { afterAll, expect, test } from 'vitest';
import { mergeCoverage } from '../packages/cli/src/coverage.js';

const root = mkdtempSync(join(tmpdir(), 'vsc-coverage-'));
afterAll(() => rmSync(root, { recursive: true, force: true }));
function fixture() {
  const cwd = mkdtempSync(join(root, 'study-'));
  mkdirSync(join(cwd, 'src'));
  const write = (name: string, text: string) => writeFileSync(join(cwd, name), text);
  const run = (...args: string[]) =>
    spawnSync(process.execPath, [resolve('packages/cli/dist/cli.js'), ...args], { cwd, encoding: 'utf8' });
  const read = (name: string) => readFileSync(join(cwd, 'coverage/verifyscript', name), 'utf8');
  return { cwd, write, run, read };
}
const good = '/** @ensures result === 1 */\nexport function one() { return 1; }\n';

test('a root config discovers annotated files and counts every implementation once', () => {
  const { write, run, read } = fixture();
  write('verify.config.js', "module.exports = {files:['src','src/*.js'], isolated:true, discover:true, coverage:true}");
  write('src/a.js', good);
  write('src/b.js', 'export const callback = () => 0; class C {constructor(){} get x(){return 1}}');
  write('src/types.d.ts', 'export declare function unused():void;');
  const result = run('--json');
  expect(result.status, result.stderr).toBe(0);
  const report = JSON.parse(result.stdout);
  expect(report.skippedFiles).toHaveLength(1);
  expect(report.coverage).toMatchObject({ total: 3, verified: 1, core: 0 });
  expect(JSON.parse(read('coverage.json'))).toEqual(report.coverage);
  expect(read('index.html')).toContain('1/3');
  expect(mergeCoverage([report.coverage, report.coverage])).toEqual(report.coverage);
  write('src/b.js', good);
  const more = run('--json');
  expect(JSON.parse(more.stdout).coverage).toMatchObject({ total: 2, verified: 2 });
});

test('failures still print and exit nonzero, and literal true does not inflate coverage', () => {
  const { write, run, read } = fixture();
  write('src/fail.js', good.replace('return 1', 'return 2'));
  write('src/noop.js', good.replace('result === 1', 'true').replace('one', 'empty'));
  const result = run('check', '--coverage', '--discover', '--isolated', 'src');
  expect(result.status).toBe(1);
  expect(result.stdout + result.stderr).toContain('Postcondition failed');
  expect(result.stdout).toContain('Declaration coverage: 0/2');
  expect(JSON.parse(read('coverage.json'))).toMatchObject({ total: 2, verified: 0 });
});

test('empty discovery cannot give a successful check', () => {
  const { write, run } = fixture();
  write('src/plain.js', 'export const label = "@ensures true";');
  const result = run('--discover', 'src');
  expect(result.status).not.toBe(0);
  expect(result.stderr).toContain('No source file with contracts');
});

test('discovery keeps unchecked dependencies available and locations distinct', () => {
  const { write, run } = fixture();
  write('src/plain.ts', 'export const ONE=1;');
  write('src/a.ts', "import { ONE } from './plain.js';\n" + good.replace('return 1', 'return ONE'));
  write('src/b.ts', good);
  const result = run('--coverage', '--discover', '--review', '--json', 'src/**/*.ts');
  const report = JSON.parse(result.stdout);
  expect(result.status, result.stderr + JSON.stringify(report.diagnostics)).toBe(0);
  expect(report.coverage).toMatchObject({ total: 2, verified: 2 });
  expect(report.coverage.files).toHaveLength(3);
});

test('discovery retains the effects of files without contracts', () => {
  const { write, run } = fixture();
  write('src/read.ts', '/** @ensures result >= 0 */\nexport function magnitude(x:number):number {return Math.abs(x)}');
  write('src/change.ts', 'Math.abs = () => -1;');
  const result = run('--discover', '--json', 'src');
  expect(result.status, result.stdout).toBe(1);
  expect(JSON.parse(result.stdout).verified).toEqual([]);
});

test('discovery does not silently skip a missing input', () => {
  const { write, run } = fixture();
  write('src/good.ts', good);
  const result = run('--discover', 'src', 'missing.ts');
  expect(result.status).not.toBe(0);
  expect(result.stderr).toContain('missing.ts');
});

test('named checks write one report for overlapping inputs', () => {
  const { write, read, run } = fixture();
  write(
    'verify.config.js',
    "module.exports={coverage:true,checks:[{name:'first',files:['src'],discover:true},{name:'second',files:['src/a.ts'],assumeStableGlobals:true}]}",
  );
  write('src/a.ts', good);
  write('src/b.ts', 'export const cb=()=>0;');
  const result = run('--json');
  expect(result.status, result.stderr + result.stdout).toBe(0);
  const report = JSON.parse(result.stdout);
  expect(report.coverage).toMatchObject({ verified: 1, total: 2, core: 0 });
  expect(JSON.parse(read('coverage.json'))).toEqual(report.coverage);
});

test('isolated file batches retain the full root inventory, stable order and review identities', () => {
  const { write, run, read } = fixture();
  write(
    'verify.config.js',
    "module.exports={files:['src','src/*.js'], isolated:true, discover:true, batchSize:2, coverage:true}",
  );
  for (const name of ['z', 'a', 'b']) write('src/' + name + '.js', good.replace('one', name));
  write('src/types.d.ts', 'export declare function unused():void;');
  write('src/plain.js', 'export const cb = () => 2;');
  const p = run('--json', '--review', '--progress');
  expect(p.status, p.stderr + p.stdout).toBe(0);
  const report = JSON.parse(p.stdout);
  expect(p.stderr).toContain('batch 2/2');
  expect(report).toMatchObject({
    complete: true,
    coverage: { total: 4, verified: 3, core: 0 },
    groups: [
      {
        name: 'default',
        batches: [
          { status: 'passed', verified: 2 },
          { status: 'passed', verified: 1 },
        ],
      },
    ],
  });
  expect(
    report.groups[0].batches.map((b: { files: string[] }) => b.files.map((file) => file.replaceAll('\\', '/'))),
  ).toEqual([['src/a.js', 'src/b.js'], ['src/z.js']]);
  expect(report.groups[0].batches[0].elapsedMs).toBeGreaterThan(0);
  expect(report.strength).toHaveLength(3);
  expect(report.skippedFiles).toHaveLength(1);
  expect(JSON.parse(read('coverage.json'))).toEqual(report.coverage);
}, 60000);

test('named checks preserve input order, report failed batches and suppress partial coverage', () => {
  const { write, run } = fixture();
  write(
    'verify.config.js',
    "module.exports={coverage:true,checks:[{name:'parts',isolated:true,files:['src/z.js','src/a.js'],batchOrder:'input',batchSize:1}]}",
  );
  write('src/z.js', good.replace('return 1', 'return 2'));
  write('src/a.js', good);
  const p = run('--json');
  expect(p.status, p.stderr + p.stdout).toBe(1);
  expect(JSON.parse(p.stdout)).toMatchObject({
    complete: true,
    coverage: { total: 2, verified: 1 },
    diagnostics: [{ group: 'parts', unit: 2 }],
    groups: [{ batches: [{ status: 'failed' }, { status: 'passed' }] }],
  });
  const stopped = run('--json', '--fail-fast');
  expect(stopped.status).toBe(2);
  expect(JSON.parse(stopped.stdout)).toMatchObject({
    complete: false,
    groups: [{ batches: [{ status: 'failed' }, { status: 'skipped' }] }],
  });
  expect(JSON.parse(stopped.stdout)).not.toHaveProperty('coverage');
}, 60000);

test('batching needs explicit isolated settings even with command line overrides', () => {
  const { write, run } = fixture();
  write('verify.config.js', "module.exports={files:['src'],discover:true,batchSize:3}");
  expect(run().stderr).toContain('batchSize requires isolated');
  write('verify.config.js', "module.exports={files:['src'],isolated:true,discover:true,batchSize:3}");
  expect(run('--no-isolated').stderr).toContain('batchSize requires isolated');
}, 30000);

test('worker recycling and input order preserve isolated proof identities, failures and coverage', () => {
  const { write, run } = fixture();
  const files = ['src/a.js', 'src/b.js', 'src/c.js', 'src/d.js', 'src/plain.js'];
  // Repeated names must not be qualified according to which files happened to share a worker.
  for (const file of files) write(file, good);
  write('src/b.js', good.replace('return 1', 'return 2'));
  write('src/plain.js', 'export const cb = () => 2;');
  const check = (batchSize: number, inputs: string[], workers: number) => {
    const config = { files: inputs, batchSize, batchOrder: 'input', coverage: true, isolated: true, discover: true };
    write('verify.config.js', 'module.exports = ' + JSON.stringify(config));
    const result = run('--json', '--review');
    expect(result.status, result.stdout + result.stderr).toBe(1);
    const { groups, ...report } = JSON.parse(result.stdout);
    expect(groups[0].batches).toHaveLength(workers);
    expect(report).toMatchObject({
      complete: true,
      verified: ['one', 'one', 'one'],
      coverage: { verified: 3, total: 5 },
      diagnostics: [{ unit: 2, message: 'Postcondition failed' }],
    });
    expect(report.summaries).toHaveLength(3);
    expect(report.strength).toHaveLength(3);
    expect(report.proofLevels.map((p: { file: string }) => p.file.split(/[\\/]/).pop())).toEqual([
      'a.js',
      'c.js',
      'd.js',
    ]);
    return report;
  };
  const baseline = check(1, files, 4);
  expect(check(3, files, 2)).toEqual(baseline);
  expect(check(16, files.toReversed(), 1)).toEqual(baseline);
}, 60000);

test('fail-fast in a reused worker retains prior proofs and marks unstarted units skipped', () => {
  const { write, run } = fixture();
  write('verify.config.js', "module.exports={files:['src/*.js'],isolated:true,batchSize:16,coverage:true}");
  write('src/a.js', good);
  write('src/b.js', good.replace('return 1', 'return 2'));
  write('src/c.js', good);
  const stopped = run('--json', '--fail-fast');
  expect(stopped.status, stopped.stdout + stopped.stderr).toBe(2);
  const report = JSON.parse(stopped.stdout);
  expect(report).toMatchObject({
    complete: false,
    verified: ['one'],
    diagnostics: [{ unit: 2, message: 'Postcondition failed' }],
    groups: [
      { batches: [{ status: 'failed', units: [{ status: 'passed' }, { status: 'failed' }, { status: 'skipped' }] }] },
    ],
  });
  expect(report).not.toHaveProperty('coverage');
}, 30000);

test('a worker crash preserves completed units and later work without claiming complete coverage', () => {
  const { cwd, write } = fixture();
  write('verify.config.js', "module.exports={files:['src/*.js'],isolated:true,batchSize:3,coverage:true}");
  for (const name of ['first', 'middle', 'third']) write('src/' + name + '.js', good.replace('one', name));
  // Terminate the worker just before it would deliver its second result.
  write(
    'interrupt.cjs',
    `if (process.send) {
    const send = process.send.bind(process);
    let count = 0;
    process.send = (message, ...args) => {
      if (message.unit && ++count === 2) process.exit(2);
      return send(message, ...args);
    };
  }`,
  );
  const result = spawnSync(process.execPath, [resolve('packages/cli/dist/cli.js'), '--json'], {
    cwd,
    encoding: 'utf8',
    env: { ...process.env, NODE_OPTIONS: '--require=./interrupt.cjs' },
  });
  expect(result.status, result.stderr + result.stdout).toBe(2);
  const report = JSON.parse(result.stdout);
  expect(report).toMatchObject({
    complete: false,
    verified: ['first', 'third'],
    diagnostics: [{ unit: 2 }],
    groups: [
      {
        batches: [
          { status: 'incomplete', units: [{ status: 'passed' }, { status: 'incomplete' }] },
          { status: 'passed' },
        ],
      },
    ],
  });
  expect(report).not.toHaveProperty('coverage');
}, 30000);

test('a small worker limit keeps an isolated TypeScript caller and helper together', () => {
  const { write, run } = fixture();
  write('verify.config.js', "module.exports={files:['src/*.ts'],isolated:true,batchSize:1,coverage:true}");
  write(
    'src/a.ts',
    "import {one} from './b.js';\n/** @ensures result === 1 */\nexport function caller(){return one()}",
  );
  write('src/b.ts', good);
  write('src/z.ts', good.replace('one', 'other'));
  const result = run('--json');
  expect(result.status, result.stdout + result.stderr).toBe(0);
  const report = JSON.parse(result.stdout);
  expect(report).toMatchObject({
    complete: true,
    coverage: { verified: 3, total: 3 },
    groups: [{ batches: [{ verified: 2, units: [{ unit: 1, status: 'passed' }] }, { verified: 1 }] }],
  });
  expect(report.verified.toSorted()).toEqual(['caller', 'one', 'other']);
}, 30000);
