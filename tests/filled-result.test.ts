import { afterAll, expect, test } from 'vitest';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { verify } from '../packages/core/src/verify.js';

const dir = mkdtempSync(join(tmpdir(), 'vs-filled-result-'));
afterAll(() => rmSync(dir, { recursive: true, force: true }));
let id = 0;
function check(body: string) {
  const path = join(dir, 'array' + ++id + '.js');
  writeFileSync(path, body);
  return verify([path]);
}

const example = `/** @typedef {{ la: number, yb: number }} Environment */

/**
 * @param {number} la
 * @param {number} yb
 * @returns {Environment}
 * @ensures Object.is(result.la, la)
 */
export function environment(la, yb) {
  const env = /** @type {Environment} */ ({});
  env.la = la;
  env.yb = yb;
  return env;
}
`;
test('checks fields filled before returning the object', async () => {
  expect(await check(example)).toMatchObject({ verified: ['environment'], diagnostics: [] });
  expect((await check(example.replace('result.la, la', 'result.la, yb'))).diagnostics).toMatchObject([
    { message: 'Postcondition failed', line: 7, counterexample: expect.any(Object) },
  ]);
});
test('the parameter assigned to each field determines its value', async () => {
  const swaps = example.replace('env.la = la;', 'env.la = yb;').replace('result.la, la', 'result.la, yb');
  expect(await check(swaps)).toMatchObject({ verified: ['environment'], diagnostics: [] });
});
test.each([
  '',
  'env.la = yb;',
  'if (yb > 0) env.yb = yb;',
  'env.yb = env.la;',
  'const copy = env; env.yb = yb;',
  'env.yb = yb; env.la = yb;',
])('rejects a partial, escaped, or overwritten record %#', async (replacement) => {
  const report = await check(example.replace('env.yb = yb;', replacement));
  expect(report.verified).toEqual([]);
  expect(report.diagnostics[0]?.message).toMatch(/cannot prove that the value has this type/);
});
