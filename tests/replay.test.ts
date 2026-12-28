import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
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
  const replayed = cli('replay', file, '--types', 'node', '--timeout', '2000', '--json');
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
    { diagnostic: 5, status: 'skipped', reason: 'unsupported-input' },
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
  const plan = { name: 'run', args: '1', guard: '1 < 0', check: 'false' };
  expect(replayCounterexample(file, plan, 5000).status).toBe('error');
  writeFileSync(file, "export function run() { throw Error('unexpected call'); }");
  expect(replayCounterexample(file, plan, 5000)).toEqual({ status: 'precondition-failed' });
});

test('rejects a missing file list or invalid timeout', async () => {
  expect(cli('replay').status).toBe(2);
  await expect(verifyWithReplay([], {}, 0)).rejects.toThrow(/timeout/);
});
