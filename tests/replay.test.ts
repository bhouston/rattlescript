import { methodPlan } from '../packages/core/src/method-replay.js';
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterAll, expect, test } from 'vitest';
import { replayCounterexample, verifyWithReplay } from '../packages/core/src/replay.js';

const dir = mkdtempSync('replay-');
afterAll(() => rmSync(dir, { recursive: true, force: true }));
const cli = (...args: string[]) =>
  spawnSync(process.execPath, ['--import', 'tsx', 'packages/cli/src/cli.ts', ...args], { encoding: 'utf8' });

test('CLI preserves the failed clause and reports the actual result, then no replay after a fix', () => {
  const file = join(dir, 'next #1%.ts');
  const source = `/** @ensures grows: result > x */
export function next(x: bigint): bigint { return x === 0n ? x : x + 1n; }`;
  writeFileSync(file, source);
  const before = cli('replay', file);
  expect(before.status).toBe(1);
  expect(before.stderr).toContain('Postcondition failed [grows]');
  expect(before.stderr).toContain('x = 0');
  expect(before.stderr).toContain('confirmed  result = 0n');
  writeFileSync(file, source.replace('x === 0n ? x : ', ''));
  const after = cli('replay', file, '--json');
  expect(after.status).toBe(0);
  expect(JSON.parse(after.stdout)).toMatchObject({ verified: ['next'], diagnostics: [], replays: [] });
});

test('CLI keeps the failure status for a spurious model, throw, missing local, timeout and skipped cases', () => {
  const file = join(dir, 'observations.ts');
  const mark = join(dir, 'visited');
  // The trusted summary deliberately disagrees with the running function.
  writeFileSync(
    file,
    `import { appendFileSync } from 'node:fs';
/** @trusted @ensures result === 0n */
function helper(x: bigint): bigint {
  if (x === 1n) throw Error('boom');
  if (x === 2n) return eval('missingInput') as bigint;
  if (x === 3n) while (true) {}
  appendFileSync(${JSON.stringify(mark)}, 'x');
  return 1n;
}
${[0, 1, 2, 3]
  .map(
    (x) => `/** @requires x === ${x}n @ensures result === 1n */
export function case${x}(x: bigint): bigint { return helper(x); }`,
  )
  .join('\n')}
/** @ensures result === 1n */
export function abstract(): bigint { return helper(0n); }
/** @ensures result > 0 */
export function lengthOf(a: readonly number[]): number { return a.length; }
`,
  );
  const checked = cli('check', file, '--types', 'node', '--json');
  const replayed = cli('replay', file, '--types', 'node', '--timeout', '2000MS', '--json');
  expect(checked.status).toBe(1);
  expect(replayed.status).toBe(1);
  const report = JSON.parse(replayed.stdout);
  expect(report.diagnostics).toEqual(JSON.parse(checked.stdout).diagnostics);
  expect(report.replays).toEqual([
    { diagnostic: 0, status: 'not-reproduced', actual: '1n' },
    { diagnostic: 1, status: 'threw', reason: 'Error: boom' },
    { diagnostic: 2, status: 'error', reason: expect.stringContaining('missingInput') },
    { diagnostic: 3, status: 'timeout' },
    { diagnostic: 4, status: 'skipped', reason: 'abstract-model' },
    { diagnostic: 5, status: 'confirmed', actual: '0' },
  ]);
  expect(readFileSync(mark, 'utf8')).toBe('x');
});

test('checks scalar preconditions and preserves signed zero and NaN through the child process', async () => {
  const file = join(dir, 'numbers.ts');
  writeFileSync(
    file,
    `/** @requires Number.isNaN(x)
 * @ensures result === x */
export function nan(x: number): number { return x; }
/** @requires Object.is(x, -0)
 * @ensures !Object.is(result, -0) */
export function negativeZero(x: number): number { return x; }`,
  );
  expect((await verifyWithReplay([file])).replays).toEqual([
    { diagnostic: 0, status: 'confirmed', actual: 'NaN' },
    { diagnostic: 1, status: 'confirmed', actual: '-0' },
  ]);
});

test('invalid witnesses cannot trigger calls and a loader failure is a replay error', () => {
  const file = join(dir, 'input.js');
  const plan = { name: 'run', path: ['run'], args: '1', guard: '1 < 0', check: 'false' };
  expect(replayCounterexample(file, plan, 5000).status).toBe('error');
  writeFileSync(file, "export function run() { throw Error('unexpected call'); }");
  expect(replayCounterexample(file, plan, 5000)).toEqual({ status: 'precondition-failed' });
});

test('rejects a missing file list or invalid timeout', async () => {
  expect(cli('replay').status).toBe(2);
  await expect(verifyWithReplay([], {}, 0)).rejects.toThrow(/timeout/);
});

test('replays a complete array of records in the CLI and keeps the clause and actual result', () => {
  const file = join(dir, 'nested.ts');
  writeFileSync(
    file,
    `type Item = { price: number };
/** @ensures nonnegative: result >= 0 */
export function first(items: Item[]): number { return items.length === 0 ? 0 : items[0].price; }`,
  );
  const before = cli('replay', file);
  expect(before.status).toBe(1);
  expect(before.stderr).toContain('Postcondition failed [nonnegative]');
  expect(before.stderr).toContain('confirmed  result = -');
  const report = JSON.parse(cli('replay', file, '--json').stdout);
  expect(report.replays[0]).toMatchObject({
    diagnostic: 0,
    status: 'confirmed',
    actual: report.diagnostics[0].counterexample.$result,
  });
  expect(Number(report.replays[0].actual)).toBeLessThan(0);
});

test('preserves record identities and checks dependent array guards and a named input', async () => {
  const file = join(dir, 'identities.ts');
  writeFileSync(
    file,
    `type Item = { price: number };
/** @requires items.length === 2
 * @ensures !result */
export function same(items: Item[]): boolean { return items[0] === items[1]; }
/** @requires items.length === 1 && items.every(item => Object.is(item.price, -0))
 * @ensures !Object.is(result, -0) */
export function negative(items: Item[]): number { return items[0].price; }
/** @requires items.length === 1 && items[0].price === value && value === 10
 * @ensures result !== items[0].price */
export function get(value: number, items: Item[]): number { return items[0].price; }`,
  );
  const report = await verifyWithReplay([file]);
  expect(report.diagnostics[0]?.counterexample?.['items[0] === items[1]']).toBe('true');
  expect(report.replays).toMatchObject([
    { status: 'confirmed', actual: 'true' },
    { status: 'confirmed', actual: '-0' },
    { status: 'confirmed', actual: '10' },
  ]);
});

test('preserves nonfinite and bigint fields and rejects incomplete or ambiguous input models', async () => {
  const file = join(dir, 'multiple.ts');
  writeFileSync(
    file,
    `type Item = { x: number; y: number; z: bigint; label: string };
/** @requires items.length === 1 && Number.isNaN(items[0].x) && items[0].y === Infinity && items[0].z === 9007199254740993n && items[0].label === "quote\\""
 * @ensures result !== 9007199254740993n */
export function big(items: Item[]): bigint { return items[0].z; }
/** @requires items.length > 99
 * @ensures result < 0 */
export function long(items: Item[]): number { return items.length; }
/** @ensures result < 0 */
export function pair(items: Item[], other: Item[]): number { return items.length; }`,
  );
  const report = await verifyWithReplay([file]);
  expect(report.replays).toMatchObject([
    { status: 'confirmed', actual: '9007199254740993n' },
    { status: 'skipped', reason: 'incomplete-model' },
    { status: 'skipped', reason: 'unknown-aliasing' },
  ]);
});

test('skips a record array when the precondition cannot be reconstructed', async () => {
  const file = join(dir, 'unsupported.ts');
  writeFileSync(
    file,
    `type Item = { price: number };
/** @requires items.length === 1 && Math.abs(items[0].price) <= 10
 * @ensures result === 1 */
export function guarded(items: Item[]): number { return 2; }`,
  );
  expect((await verifyWithReplay([file])).replays).toEqual([
    { diagnostic: 0, status: 'skipped', reason: 'unsupported-precondition' },
  ]);
});

test('replays a named default declaration without falling back to a different default', async () => {
  const typed = join(dir, 'default.ts');
  writeFileSync(typed, '/** @ensures result > x */\nexport default function same(x: bigint) { return x; }');
  expect((await verifyWithReplay([typed])).replays).toMatchObject([{ status: 'confirmed' }]);
  const file = join(dir, 'default.js');
  const source = `/**
 * @param {string} s
 * @ensures result.length > 0
 */
export default function label(s) { return s.trim(); }`;
  writeFileSync(file, source);
  expect((await verifyWithReplay([file], { isolated: true })).replays).toEqual([
    { diagnostic: 0, status: 'confirmed', actual: "''" },
  ]);
  writeFileSync(file, source.replace('export default ', '') + '\nexport default function other() { return "ok"; }');
  expect((await verifyWithReplay([file], { isolated: true })).replays).toMatchObject([
    { status: 'skipped', reason: 'not-named-export' },
  ]);
  writeFileSync(file, source + '\nlabel = function label(s) { return "ok"; };');
  expect((await verifyWithReplay([file], { isolated: true })).replays).toMatchObject([
    { status: 'skipped', reason: 'unsupported-diagnostic' },
  ]);
});

test('replays an isolated function through each way to export it', async () => {
  const folder = join(dir, 'common');
  mkdirSync(folder);
  // The folder is in a package of ES modules.
  writeFileSync(join(folder, 'package.json'), '{ "type": "commonjs" }');
  const fn = `/**
 * @param {number} x
 * @returns {number}
 * @ensures above: result > x
 */
function same(x) {
  return x;
}
`;
  const save = (name: string, exports: string, start = fn) => {
    const file = join(folder, name);
    writeFileSync(file, `${start}${exports}\n`);
    return file;
  };
  const files = [
    save('whole.js', 'module.exports = same;'),
    save('listed.js', 'module.exports = { other: 1, same };'),
    save('renamed.js', 'module.exports = { id: same };'),
    save('property.js', 'exports.id = same;'),
    save('member.js', 'module.exports.same = same;'),
  ];
  const { replays } = await verifyWithReplay(files, { isolated: true }, 30_000);
  expect(replays).toEqual(
    files.map((_, diagnostic) => ({ diagnostic, status: 'confirmed', actual: expect.any(String) })),
  );
  const cases: [string, object][] = [
    [save('private.js', ''), { status: 'skipped', reason: 'not-named-export' }],
    ...[
      'module.exports = same;\nmodule.exports = function wrapped(x) { return x; };',
      'exports.id = same; exports.id = function same(x) { return x + 1; };',
      'exports.id = same;\nfunction init() { module.exports["id"] = init; }',
      'module.exports = { id: same };\nmodule.exports.id = null;',
      'exports.id = same;\nmodule.exports = { id: 1 };',
    ].map((exports, i): [string, object] => [
      save(`again${i}.js`, exports),
      { status: 'skipped', reason: 'reassigned-export' },
    ]),
    // Another function with the same name.
    [
      save('same.js', 'exports.id = same;\nconst api = exports;\napi.id = function same(x) { return x + 1; };'),
      { status: 'error', reason: 'Error: The module exports another function' },
    ],
    [save('both.js', 'module.exports = same;\nmodule.exports.same = same;'), { status: 'confirmed' }],
    [
      save('gone.js', 'exports.same = same;\nmodule.exports = {};'),
      { status: 'error', reason: 'Error: Missing function export' },
    ],
    [save('module.mjs', '', fn.replace('function same', 'export function same')), { status: 'confirmed' }],
  ];
  for (const [file, expected] of cases)
    expect((await verifyWithReplay([file], { isolated: true }, 30_000)).replays, file).toMatchObject([expected]);

  const run = cli('replay', '--isolated', files[0]!);
  expect(run.status).toBe(1);
  expect(run.stderr).toContain('Postcondition failed [above]');
  expect(run.stderr).toMatch(/whole\.js:4:\d+ {2}confirmed {2}result = /);
  const fixed = cli(
    'replay',
    '--isolated',
    '--json',
    save('fixed.js', 'module.exports = same;', fn.replace('> x', '=== x || x !== x')),
  );
  expect(fixed.status).toBe(0);
  expect(JSON.parse(fixed.stdout)).toMatchObject({ verified: ['same'], replays: [] });
});

test('replays an isolated method on an object with the fields of the counterexample (#1883)', async () => {
  const file = join(dir, 'method.js');
  writeFileSync(
    file,
    `/** @invariant this.x >= 0 */
export class A {
  constructor() { /** @type {number} */ this.x = 0; }
  /** @returns {number} @ensures result > this.x */
  get() { return this.x; }
  /** @param {number} n @returns {number} @requires n > 3 && Number.isFinite(this.x) @ensures result < 0 */
  give(n) { return n; }
  /** @param {A} other @returns {void} @ensures this.x === old(this.x) */
  change(other) { other.x = this.x + 1; }
  /** @param {A} other @returns {number} @requires other !== this && this.x > 2 @ensures result !== old(this.x) */
  apart(other) { other.x = 1; return this.x; }
  /** @returns {number} @requires Math.abs(this.x) > 1 @ensures result === 1 */
  size() { return this.x; }
  /** @returns {number} @ensures result === 1 */
  again() { return this.get(); }
}
`,
  );
  const { replays } = await verifyWithReplay([file], { isolated: true }, 30_000);
  const confirmed = { status: 'confirmed', actual: expect.any(String) };
  const byLine = [confirmed, confirmed, { status: 'confirmed', actual: 'undefined' }, confirmed];
  expect(replays).toMatchObject([
    ...byLine,
    { status: 'skipped', reason: 'unsupported-precondition' },
    { status: 'skipped', reason: 'unsupported-isolated-method' },
  ]);
  const run = cli('replay', '--isolated', file);
  expect(run.status).toBe(1);
  expect(run.stderr).toMatch(/method\.js:4:\d+ {2}confirmed {2}result = /);
});

test('an object of a method replay has the values that the failure needs', () => {
  const source = `export class A {
  /** @returns {number} @requires this.x > 2 @ensures result === 0 */
  get() { return this.x; }
}
`;
  const at = { file: 'a.js', line: 2, column: 57, message: 'Postcondition failed' };
  const plan = (counterexample: Record<string, string>) => methodPlan(source, { ...at, counterexample });
  expect(plan({ 'this.x': '3' })).toMatchObject({ name: 'A.get', path: ['A', 'prototype', 'get'], args: 'object0' });
  // The precondition stops the call for a value that the model left out.
  expect(plan({})).toMatchObject({ setup: expect.stringContaining('["x"]: 0'), guard: '(object0["x"] > 2)' });
});
