import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, test, expect } from 'vitest';
import { verify } from '../packages/core/src/verify.js';
const root = mkdtempSync(join(tmpdir(), 'vs-view-array-'));
afterAll(() => rmSync(root, { recursive: true, force: true }));
let n = 0;
async function check(plain = '[0, 0]', typed = 'new Float32Array(2)') {
  const file = join(root, `choice${n++}.js`);
  writeFileSync(
    file,
    `/**
 * @param {boolean} plain
 * @returns {Float32Array | number[]}
 * @ensures length: result.length === 2
 */
export function create(plain) {
  return plain ? ${plain} : ${typed};
}`,
  );
  return verify([file], {});
}
test('a function can return either a numeric array literal or a fresh typed array', async () => {
  expect(await check()).toMatchObject({ verified: ['create'], diagnostics: [] });
});
test.each([
  ['[0]', 'new Float32Array(2)', 'true'],
  ['[0,0]', 'new Float32Array(1)', 'false'],
])('check both branches %s %s', async (literal, view, plain) => {
  expect((await check(literal, view)).diagnostics).toMatchObject([
    { message: expect.stringMatching(/^Postcondition failed/), line: 4, clause: 'length', counterexample: { plain } },
  ]);
});
test('refuse a spread, which can change the length', async () => {
  expect((await check('[...[0,0]]')).diagnostics[0]?.message).toMatch(/without spreads/);
});
