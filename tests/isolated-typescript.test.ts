import { mkdtempSync, mkdirSync, writeFileSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { spawnSync } from 'node:child_process';
import { afterAll, expect, test } from 'vitest';
import { verify } from '../packages/core/src/verify.js';

const root = mkdtempSync(join(tmpdir(), 'vsc-erased-'));
afterAll(() => rmSync(root, { recursive: true, force: true }));

function fixture(files: Record<string, string>) {
  const dir = mkdtempSync(join(root, 'input-'));
  const paths = Object.entries(files).map(([name, contents]) => {
    const path = join(dir, name);
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path, contents);
    return path;
  });
  return { dir, paths, check: () => verify(paths, { isolated: true, proofLevels: true }) };
}

const identity = `/** @param {number} n
 * @returns {number}
 * @ensures Object.is(result, n) */
export function same(n: 1): 1 { return n; }`;

test('isolated TypeScript uses JSDoc and never executes source or relies on a parameter annotation', async () => {
  const { dir, check, paths } = fixture({
    'one.ts': "throw Error('never execute');\n" + identity.replace('Object.is(result, n)', 'result === 1'),
  });
  const result = await check();
  expect(result.verified).toEqual([]);
  expect(result.diagnostics).toMatchObject([{ file: paths[0], line: 4, message: 'Postcondition failed' }]);
  expect(readdirSync(dir)).toEqual(['one.ts']);
});
test('original files, method locations and duplicate basenames survive erasure', async () => {
  const { check, paths } = fixture({
    'left/lib.ts': identity,
    'right/lib.ts': identity,
    'method.mts': `class Box {
 /** @ensures result === 0 */
 zero(): number { return 1; }
 }`,
  });
  const r = await check();
  expect(r.verified).toHaveLength(2);
  expect(r.proofLevels?.map((p) => p.file).toSorted()).toEqual(paths.slice(0, 2).toSorted());
  expect(r.diagnostics).toMatchObject([{ file: paths[2], line: 2, message: 'Postcondition failed' }]);
});
test.each(['./helper.ts', './helper.js', './helper'])(
  'selected relative dependency %s uses its runtime implementation',
  async (spec) => {
    const files = {
      'helper.ts': 'export const value: number = 2;\n' + identity,
      'read.ts': `import {value as x} from '${spec}';
 /** @ensures result === 2 */
 export function read(): number { return x; }`,
    };
    expect(await fixture(files).check()).toMatchObject({ verified: ['same', 'read'], diagnostics: [] });
    expect(
      (await fixture({ ...files, 'helper.ts': files['helper.ts'].replace('= 2', '= 3') }).check()).diagnostics[0]
        ?.message,
    ).toBe('Postcondition failed');
  },
);
test('JavaScript sibling imports are anchored to the containing TypeScript directory', async () => {
  const source = `import {value} from './constant.js';
 /** @ensures result === 42 */
 export function read(): number { return value; }`;
  const { paths } = fixture({
    'app/main.cts': source,
    'app/constant.js': 'export const value=42;',
    'constant.js': 'export const value=4;',
  });
  expect(await verify([paths[0]!], { isolated: true })).toMatchObject({ verified: ['read'], diagnostics: [] });
});
test.each([
  'enum Kind { A, B }',
  'class C { constructor(public x: number){} }',
  '@decorator class C{}',
  '/** @requires false */ declare function absent(): void;',
  'function invalid(:void {}',
])('rejects unsupported or malformed input %s before projection', async (code) => {
  const { paths, check } = fixture({ 'bad.ts': '\n' + code + '\n' + identity });
  const r = await check();
  expect(r.verified).toEqual([]);
  expect(r.diagnostics[0]).toMatchObject({ file: paths[0], message: expect.stringContaining('without --isolated') });
});
test('explicit config can check independent source files from different tsconfigs', () => {
  const { dir } = fixture({
    'a/input.ts': identity,
    'b/input.ts': identity.replace('same', 'second'),
    'a/tsconfig.json': '{}',
    'b/tsconfig.json': '{}',
  });
  const run = (options: object) => {
    writeFileSync(
      join(dir, 'verify.config.js'),
      'module.exports=' + JSON.stringify({ files: ['a/input.ts', 'b/input.ts'], isolated: true, ...options }),
    );
    return spawnSync(process.execPath, [resolve('packages/cli/dist/cli.js'), 'check', '--json'], {
      cwd: dir,
      encoding: 'utf8',
    });
  };
  expect(run({}).stderr).toContain('different projects');
  expect(run({ project: false, isolated: false }).stderr).toContain('requires isolated');
  const r = run({ project: false });
  expect(r.status, r.stderr).toBe(0);
  expect(JSON.parse(r.stdout).verified).toEqual(['same', 'second']);
}, 30000);

test('a selected TypeScript helper must prove its own postcondition', async () => {
  const caller = `import {same} from './helper.ts';
  /** @param {number} value
   * @ensures Object.is(result, value) */
  export function copy(value: number):number { return same(value); }`;
  const check = (helper: string) => fixture({ 'helper.ts': helper, 'caller.ts': caller }).check();
  const result = await check(identity);
  expect(result.diagnostics).toEqual([]);
  expect(result.verified).toEqual(['same', 'copy']);
  expect((await check(identity.replace('return n;', 'return 0;'))).verified).not.toContain('copy');
});

test('an extensionless import cannot prefer one of two implementations', async () => {
  const { check } = fixture({
    'choose.ts': `import { value } from './duplicate';
/** @ensures result === 1 */
export function choose(): number { return value; }`,
    'duplicate.ts': 'export const value: number = 1;\n' + identity,
    'duplicate.js': 'export const value = 2;\n/** @ensures result */\nexport function other(){return true;}',
  });
  const report = await check();
  expect(report.verified).not.toContain('choose');
  expect(report.diagnostics.length).toBeGreaterThan(0);
});

test('type-only imports disappear and UTF-16 source locations survive', async () => {
  const source = `import type { Marker } from './missing';
type Name = Marker | '🎉'; /** @ensures result === 0 */
export function value(): number { return 1; }`;
  const { paths, check } = fixture({ 'source.ts': source });
  const report = await check();
  expect(report.diagnostics).toMatchObject([
    {
      file: paths[0],
      line: 2,
      column: source.split('\n')[1]!.indexOf('result') + 1,
      message: 'Postcondition failed',
    },
  ]);
});

test('unsupported syntax reports the original location and blocks a mixed input check', async () => {
  const { paths, check } = fixture({ 'a.ts': identity, 'b.ts': '\n\nenum E { A, B }' });
  const report = await check();
  expect(report.verified).toEqual([]);
  expect(report.diagnostics).toMatchObject([{ file: paths[1], line: 3, message: expect.stringMatching(/enum/i) }]);
});

test.each(['.js', '.ts'])(
  'an unselected .ts import cannot borrow the proof of a real .ts.js file from %s',
  async (ext) => {
    const { paths } = fixture({
      ['read' + ext]: `import {value} from './other.js';
/** @ensures result === 2 */
export function read() { return value; }`,
      'other.ts': 'export const value: number = 1;',
      'other.ts.js': 'export const value = 2;',
    });
    const report = await verify([paths[0]!], { isolated: true });
    expect(report.verified).toEqual([]);
    expect(report.diagnostics).toHaveLength(1);
  },
);

test('a .js specifier cannot choose arbitrarily between TypeScript implementations', async () => {
  const { paths } = fixture({
    'read.ts': `import {value} from './other.js';
/** @ensures result === 2 */
export function read() { return value; }`,
    'other.ts': 'export const value: number = 2;\n' + identity,
    'other.tsx': 'export const value: number = 1;',
  });
  const report = await verify(paths.slice(0, 2), { isolated: true });
  expect(report.verified).not.toContain('read');
  expect(report.diagnostics.length).toBeGreaterThan(0);
});
