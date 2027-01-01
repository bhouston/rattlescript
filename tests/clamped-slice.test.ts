import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, test } from 'vitest';
import { verify } from '../packages/core/src/verify.js';

test('slice from a whole position clamped to the length of a string', async () => {
  const source = `/**
 * @trusted
 * @param {number} value
 * @returns {number}
 * @ensures Number.isInteger(result)
 */
function toInteger(value) {
  return Math.trunc(value) || 0;
}

/**
 * @param {number} number
 * @param {number} upper
 * @returns {number}
 * @ensures implies(number >= 0 && number <= upper, Object.is(result, number))
 * @ensures implies(number < 0, result === 0)
 * @ensures implies(number > upper && upper >= 0, result === upper)
 */
function limit(number, upper) {
  return number < 0 ? 0 : number > upper ? upper : number;
}

/**
 * @param {string} string
 * @param {string} target
 * @param {number} position
 * @returns {boolean}
 * @ensures empty: implies(target === '', result)
 */
export function startsWith(string, target, position) {
  const start = limit(toInteger(position), string.length);
  return string.slice(start, start + target.length) === target;
}
`;
  const dir = mkdtempSync(join(tmpdir(), 'clamped-position-'));
  try {
    const file = join(dir, 'slice.js');
    writeFileSync(file, source);
    const success = await verify([file]);
    expect(success.diagnostics).toEqual([]);
    expect(success.verified).toContain('startsWith');
    writeFileSync(file, source.replace("target === '', result", "target === '', !result"));
    const failure = await verify([file]);
    expect(failure.diagnostics).toMatchObject([
      {
        file,
        line: source.slice(0, source.indexOf('@ensures empty')).split('\n').length,
        clause: 'empty',
        message: 'Postcondition failed',
        counterexample: { target: expect.any(String) },
      },
    ]);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
