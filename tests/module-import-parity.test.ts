import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test, expect } from 'vitest';
import { verify } from '../packages/core/src/verify.js';

test('exported patterns need all consumers, even alongside isolated literal imports (#2216)', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'module-parity-'));
  try {
    const file = join(dir, 'main.js');
    writeFileSync(
      join(dir, 'constants.js'),
      String.raw`export const digits = /^\d+$/;
export const limits = Object.freeze({ low: 0, high: 10 });
export const isServer = false;`,
    );
    const source = `import { digits, limits, isServer } from './constants.js';
/** @param {string} text
 * @return {boolean}
 * @ensures empty: implies(text.length === 0, !result)
 */
export function isDigits(text) { return digits.test(text); }
/** @param {number} a
 * @return {boolean}
 * @ensures implies(a < 0, !result)
 */
export function isAllowed(a) { return a >= limits.low && a <= limits.high; }
/** @param {boolean} a
 * @return {boolean}
 * @ensures result === a
 */
export function either(a) { return a || isServer; }`;
    writeFileSync(file, source);
    const partial = await verify([file], { isolated: true });
    expect(partial.verified.toSorted()).toEqual(['either', 'isAllowed']);
    expect(partial.diagnostics).toMatchObject([{ message: expect.stringContaining('--closed-regex-imports') }]);
    const options = { closedRegexImports: true };
    const all = await verify([file], options);
    expect(all.diagnostics).toEqual([]);
    expect(all.verified.toSorted()).toEqual(['either', 'isAllowed', 'isDigits']);
    writeFileSync(file, source.replace('!result', 'result'));
    expect((await verify([file], options)).diagnostics).toMatchObject([
      { file, line: 4, clause: 'empty', message: 'Postcondition failed', counterexample: { text: '""' } },
    ]);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
