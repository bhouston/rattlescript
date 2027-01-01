import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, expect, test } from 'vitest';
import { verify } from '../packages/core/src/verify.js';

const root = mkdtempSync(join(tmpdir(), 'verifyscript-tag-errors-'));
afterAll(() => rmSync(root, { recursive: true, force: true }));
async function check(code: string, mode: string) {
  const path = join(mkdtempSync(join(root, 'src')), 'comment.' + (mode === 'ts' ? 'ts' : 'js'));
  writeFileSync(path, code);
  return verify([path], { isolated: mode === 'isolated' });
}

test.each(['ts', 'js', 'isolated'])('a bad tag does not suppress independent functions in %s', async (mode) => {
  const source = `/** @returns {boolean}
 * @ensures result */
export function valid(){return true;}
/** @returns {boolean}
 * @ensures result
 * @ensure false */
export function bad(){return true;}
/** @returns {boolean}
 * @ensures result */
export function caller(){return bad();}
`;
  for (const text of [source, source.replace('@ensure false', '@ensures result ===')]) {
    const report = await check(text, mode);
    expect(report.diagnostics).toContainEqual(
      expect.objectContaining({
        line: 6,
        column: 4,
        message: expect.stringMatching(/Unknown contract tag|Expected one expression/),
      }),
    );
    expect(report.verified).toEqual(['valid']);
    expect(report.diagnostics.map((d) => d.message)).toContain('Unverified callee bad');
  }
});

test.each(['ts', 'js', 'isolated'])('an invalid clause alone cannot yield a proof in %s', async (mode) => {
  const source = `/** @returns {boolean}
 * @ensure false */
export function bad() {return true;}
/** @returns {boolean}
 * @ensures result */
export function good() {return true;}`;
  const report = await check(source, mode);
  expect(report.verified).toEqual(['good']);
  expect(report.diagnostics).toEqual([
    expect.objectContaining({ line: 2, column: 4, message: expect.stringContaining('Unknown contract tag') }),
  ]);
});

test('a misplaced expression after export retains the original tag column', async () => {
  const code = `export /** @ensures result === */ function bad():boolean {return true;}
/** @ensures result */
export function good():boolean {return true;}`;
  const report = await check(code, 'ts');
  expect(report.verified).toEqual(['good']);
  expect(report.diagnostics).toEqual([
    expect.objectContaining({ line: 1, column: 12, message: expect.stringContaining('Expected one expression') }),
  ]);
});

test.each(['ts', 'js', 'isolated'])('several bad clauses leave only independent proofs in %s', async (mode) => {
  const code = `/** @returns {boolean}
 * @ensures result */
export function valid(){return true;}
/** @returns {boolean}
 * @ensure false */
export function misspelled(){return true;}
/** @returns {boolean}
 * @ensures result === */
export function malformed(){return true;}
/** @returns {boolean}
 * @ensures result */
export function first(){return misspelled();}
/** @returns {boolean}
 * @ensures result */
export function second(){return malformed();}`;
  const report = await check(code, mode);
  expect(report.verified).toEqual(['valid']);
  expect(report.diagnostics).toEqual(
    expect.arrayContaining([
      expect.objectContaining({ line: 5, column: 4, message: expect.stringContaining('Unknown contract tag') }),
      expect.objectContaining({ line: 8, column: 4, message: expect.stringContaining('Expected one expression') }),
      expect.objectContaining({
        message:
          mode === 'isolated' ? expect.stringContaining('misspelled has no contract') : 'Unverified callee misspelled',
      }),
      expect.objectContaining({
        message:
          mode === 'isolated' ? expect.stringContaining('malformed has no contract') : 'Unverified callee malformed',
      }),
    ]),
  );
});

test('type declarations can accompany functions with bad tags', async () => {
  const report = await check(
    `type Answer = boolean;
interface Options { value: Answer }
/** @ensure false */
export function bad(): Answer {return true;}
/** @ensures result */
export function good(): Answer {return true;}`,
    'ts',
  );
  expect(report.verified).toEqual(['good']);
  expect(report.diagnostics).toEqual([
    expect.objectContaining({ line: 3, column: 5, message: expect.stringContaining('Unknown contract tag') }),
  ]);
});

test.each(['ts', 'js', 'isolated'])('malformed clauses on arrows stay local in %s', async (mode) => {
  const code = `/** @returns {boolean}
 * @ensures result */
export const valid = () => true;
/** @returns {boolean}
 * @ensures result
 * @ensure false */
export const bad = () => true;
/** @returns {boolean}
 * @ensures result */
export function caller(){return bad();}
/** @returns {boolean}
 * @ensures result */
export const indirect = () => caller();`;
  for (const text of [code, code.replace('@ensure false', '@ensures result ===')]) {
    const report = await check(text, mode);
    expect(report.verified).toEqual(['valid']);
    expect(report.diagnostics).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          line: 6,
          column: 4,
          message: expect.stringMatching(/Unknown contract tag|Expected one expression/),
        }),
        expect.objectContaining({ message: 'Unverified callee bad' }),
        expect.objectContaining({ message: 'Unverified callee caller' }),
      ]),
    );
  }
});

test.each(['ts', 'js', 'isolated'])('literal constants do not stop local recovery in %s', async (mode) => {
  const code = `const good = true, bad = false;
/** @returns {boolean}
 * @ensures result */
export function first(){return good;}
/** @returns {boolean}
 * @ensures result === */
export function last(){return bad;}
/** @returns {boolean}
 * @ensures result */
export function caller(){return last();}`;
  const report = await check(code, mode);
  expect(report.verified).toEqual(['first']);
  expect(report.diagnostics).toEqual(
    expect.arrayContaining([
      expect.objectContaining({ line: 6, column: 4, message: expect.stringContaining('Expected one expression') }),
      expect.objectContaining({
        message: mode === 'isolated' ? expect.stringContaining('last has no contract') : 'Unverified callee last',
      }),
    ]),
  );
});

test.each(['ts', 'js', 'isolated'])('ordinary typos fail their function and its callers in %s', async (mode) => {
  const code = `/** @returns {boolean}
 * @ensures result */
export function valid(){return true;}
// @ensure false
/* @requiers false */
/** @returns {boolean}
 * @ensures result */
export function bad(){return true;}
/** @returns {boolean}
 * @ensures result */
export function caller(){return bad();}`;
  const report = await check(code, mode);
  expect(report.verified).toEqual(['valid']);
  expect(report.diagnostics).toEqual([
    expect.objectContaining({ line: 4, column: 4, message: expect.stringContaining('Unknown contract tag @ensure') }),
    expect.objectContaining({ line: 5, column: 4, message: expect.stringContaining('Unknown contract tag @requiers') }),
    expect.objectContaining({ message: 'Unverified callee bad' }),
  ]);
});
