import { execFileSync, spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, expect, test } from 'vitest';
import { reviewContracts, verify } from '../packages/core/src/verify.js';
import { reviewFunction } from '../packages/core/src/review.js';

const dir = mkdtempSync(join(tmpdir(), 'verifyscript-review-'));
afterAll(() => rmSync(dir, { recursive: true, force: true }));
function fixture(name: string, code: string) {
  const path = join(dir, name);
  writeFileSync(path, code);
  return path;
}

test('only the weaker search contract permits an unconditional sentinel', async () => {
  const paths = ['examples/native/scan.rts', 'examples/native/first.rts'];
  const { review, ...report } = await reviewContracts(paths);
  expect(report).toEqual(await verify(paths));
  expect(review.filter((item) => item.replacement === 'items.length')).toMatchObject([
    { name: 'findNonzero', file: expect.stringMatching(/scan\.rts$/), status: 'allowed', abstract: true },
    { name: 'firstNonzero', status: 'rejected' },
  ]);
  expect(review).toHaveLength(6);
});

test('reports differing inputs, equivalent results and independent rejected candidates', async () => {
  const file = fixture(
    'cases.rts',
    `
    function twice(x: bigint): bigint requires x >= 0n; ensures result >= x; { return x + x; }
    function same(x: boolean): boolean ensures result === x; { return x; }
    function fixed(): boolean ensures result; { return true; }
    function bare(): bigint { return 2n; }
  `,
  );
  const { review, diagnostics } = await reviewContracts([file]);
  expect(diagnostics).toEqual([]);
  expect(review.map(({ replacement, status }) => [replacement, status])).toEqual([
    ['0n', 'rejected'],
    ['1n', 'rejected'],
    ['x', 'allowed'],
    ['false', 'rejected'],
    ['true', 'rejected'],
    ['x', 'equivalent'],
    ['false', 'rejected'],
    ['true', 'equivalent'],
  ]);
  expect(review[2]!.counterexample!.x).not.toBe('0');
});

test('keeps an original failure and skips its group', async () => {
  const report = await reviewContracts(['examples/failing/clamp.ts']);
  expect(report.diagnostics[0]?.message).toBe('Postcondition failed');
  expect(report.review).toEqual([]);
});

test('detects weak isolated clamp bounds and distinguishes signed zeros', async () => {
  const file = fixture(
    'clamp.js',
    `
    /**
     * @param {number} value
     * @param {number} min
     * @param {number} max
     * @returns {number}
     * @requires !Number.isNaN(value) && min <= max
     * @ensures min <= result && result <= max
     */
    function clamp(value, min, max) { return Math.max(min, Math.min(max, value)); }
    /** @returns {number}
     * @ensures result === 0
     */
    function signed() { return -0; }
  `,
  );
  const { review, diagnostics } = await reviewContracts([file], { isolated: true, numericMode: 'float64' });
  expect(diagnostics).toEqual([]);
  expect(review.filter((x) => x.status === 'allowed').map((x) => x.replacement)).toEqual(['min', 'max', '0']);
});

test('an inconclusive proof or equivalence check is never a surviving alternative', async () => {
  const loc = { file: 'test.ts', line: 1, column: 1 };
  const expr = { kind: 'literal', value: true, loc } as const;
  let n = 0;
  const cases = await reviewFunction(
    { loc, name: 'a', params: [], sort: 'boolean', body: [], requires: [], ensures: [{ result: 'r', expr }] },
    async () => (++n === 2 ? undefined : { ...loc, message: 'Inconclusive solver result' }),
  );
  expect(cases.map((c) => c.status)).toEqual(['inconclusive', 'inconclusive']);
});

test('CLI separates advisory output from diagnostics and rejects incompatible modes', () => {
  const cli = ['--import', 'tsx', 'packages/cli/src/cli.ts'];
  const args = ['check', '--review', 'examples/native/scan.rts'];
  const run = (...flags: string[]) => execFileSync(process.execPath, [...cli, ...args, ...flags], { encoding: 'utf8' });
  expect(run()).toContain('findNonzero: return items.length — allowed');
  expect(JSON.parse(run('--json')).review).toHaveLength(3);
  expect(spawnSync(process.execPath, [...cli, 'build', ...args.slice(1)]).status).toBe(2);
  expect(spawnSync(process.execPath, [...cli, ...args, '--gen-tests', 'bad.mjs']).status).toBe(2);
});
