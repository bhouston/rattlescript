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
