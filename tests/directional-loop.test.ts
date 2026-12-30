import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, expect, test } from 'vitest';
import { verify } from '../packages/core/src/verify.js';

const dir = mkdtempSync(join(tmpdir(), 'verifyscript-directional-loop-'));
afterAll(() => rmSync(dir, { recursive: true, force: true }));
let id = 0;
function check(text: string, isolated: boolean) {
  const file = join(dir, 'input' + ++id + '.js');
  writeFileSync(file, text);
  return verify([file], { isolated });
}

test.each([true, false])('count in either direction, isolated %s', async (isolated) => {
  const source = `/**
 * @param {int} left
 * @param {int} right
 * @returns {int}
 * @requires 0 <= left && left <= 10 && 0 <= right && right <= 10
 * @ensures result >= 0
 */
export function steps(left, right) {
    const ascending = left < right;
    let count = 0;
    /** @invariant count >= 0 */
    for (let i = left; ascending ? i < right : i > right; ascending ? i++ : i--) {
        count++;
    }
    return count;
}
`;
  expect(await check(source, isolated)).toEqual({ verified: ['steps'], diagnostics: [] });
  expect((await check(source.replace('i++ : i--', 'i++ : i++'), isolated)).verified).toEqual([]);
  expect((await check(source.replace('result >= 0', 'result > 0'), isolated)).verified).toEqual([]);
  expect((await check(source.replace('i++ : i--', 'i++ : i'), isolated)).verified).toEqual([]);
});
