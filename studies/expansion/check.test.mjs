import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, expect, test } from 'vitest';
import { assurance } from './assurance.mjs';
import { check } from './check.mjs';
import { checkInventory } from './inventory.mjs';
import { measure } from './measurement.mjs';
import { reviewCounts } from './review-counts.mjs';
import { compareEffects } from './strict-stores.mjs';

const cwd = mkdtempSync(join(tmpdir(), 'study-check-'));
afterAll(() => rmSync(cwd, { recursive: true, force: true }));
const output = join(cwd, 'fork');
const partial = output + '.partial.json';
const run = (source) => {
  writeFileSync(join(cwd, 'cli.mjs'), source);
  return check(cwd, output, ['cli.mjs'], []);
};

test('save the partial CLI report separately and reject it even on an unexpected successful exit', () => {
  const result = { complete: false, signal: 'SIGKILL', outcomes: [{ name: 'a', status: 'verified' }] };
  expect(() => run(`console.log(JSON.stringify(${JSON.stringify(result)}))`)).toThrow(/stopped/);
  expect(JSON.parse(readFileSync(partial, 'utf8'))).toEqual(result);
  expect(existsSync(output + '.json')).toBe(false);
});

test('a crash before proofs cannot reuse an earlier run', () => {
  writeFileSync(partial, '{}');
  writeFileSync(output + '.json', '{}');
  expect(() => run('process.exitCode = 2')).toThrow();
  expect(JSON.parse(readFileSync(partial, 'utf8'))).toMatchObject({ complete: false, status: 2, outcomes: [] });
  expect(existsSync(output + '.json')).toBe(false);
});

test('distinguish truncated stdout from a complete report with diagnostics', () => {
  expect(() => run("console.log('{'); process.exitCode = 1")).toThrow();
  expect(existsSync(partial)).toBe(true);
  const report = { verified: [], diagnostics: [{ message: 'failed' }] };
  expect(run(`console.log(JSON.stringify(${JSON.stringify(report)})); process.exitCode = 1`)).toEqual(report);
  expect(existsSync(partial)).toBe(false);
  expect(JSON.parse(readFileSync(output + '.json', 'utf8'))).toEqual(report);
});

test('one root config merges overlapping group reviews and retains all worker metrics', () => {
  const target = join(realpathSync(cwd), 'target');
  mkdirSync(target);
  for (const file of ['a.ts', 'b.ts'])
    writeFileSync(join(target, file), '/** @ensures result === 2 */\nexport function same(): number { return 2; }');
  writeFileSync(
    join(target, 'verify.config.js'),
    `module.exports = { checks: [
    {name: 'both', isolated: true, project: false, files: ['a.ts','b.ts']},
    {name: 'again', isolated: true, project: false, files: ['a.ts']}
  ] };`,
  );
  const cli = [join(import.meta.dirname, '../../packages/cli/dist/cli.js')];
  const reviewed = check(target, join(cwd, 'review'), cli, ['--review']);
  const inventory = { roots: ['a.ts', 'b.ts'], total: 2, proofs: ['a.ts#same', 'b.ts#same'] };
  expect(reviewed.groups.map((g) => g.verified)).toEqual([2, 1]);
  checkInventory(target, inventory, reviewed);
  expect(measure('example', { ref: 'commit' }, target, reviewed).proofs).toEqual(inventory.proofs);
  expect(assurance([reviewed]).functional).toMatchObject({ total: 2, conditional: 2 });
  expect(reviewCounts([reviewed], inventory)).toMatchObject({ conditional: 2, missing: 0 });
  const measured = check(target, join(cwd, 'metrics'), cli, ['--study-metrics']);
  const { after } = compareEffects('example', target, [measured], [measured]);
  expect(after.proofs).toBe(2);
  expect(after.attempts).toBe(measured.metrics.attempts);
  expect(measured.metrics.events.filter((e) => e.kind === 'group').flatMap((e) => e.files)).toHaveLength(3);
  expect(existsSync(join(target, 'a.ts.js'))).toBe(false);
}, 30000);
