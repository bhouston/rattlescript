import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, expect, test } from 'vitest';
import { verify } from '../packages/core/src/verify.js';

const root = mkdtempSync(join(tmpdir(), 'verifyscript-continued-'));
afterAll(() => rmSync(root, { recursive: true, force: true }));
async function check(code: string, mode: string) {
  const path = join(mkdtempSync(join(root, 'src')), 'comment.' + (mode === 'ts' ? 'ts' : 'js'));
  writeFileSync(path, code);
  return verify([path], { isolated: mode === 'isolated' });
}

test.each(['ts', 'js', 'isolated'])('multiline preconditions and postconditions in %s', async (mode) => {
  const fn = mode === 'ts' ? 'export function f(x:bigint):bigint {return x;}' : 'export function f(x){return x;}';
  const code = `/** @param {bigint} x
 * @returns {bigint}
 * @requires x >= 0n &&
 *   x < 5n
 * @ensures bound: result >= 0n &&
 *   result < 5n
 */
${fn}`.replaceAll('\n', '\r\n');
  const good = await check(code, mode);
  expect(good.diagnostics).toEqual([]);
  expect(good.verified).toEqual(['f']);
  const bad = await check(code.replace('result < 5n', 'result < 4n'), mode);
  expect(bad.diagnostics[0]).toMatchObject({
    message: 'Postcondition failed',
    clause: 'bound',
    counterexample: expect.any(Object),
  });
  const missing = await check(code.replace('result < 5n', 'missing < 5n'), mode);
  expect(missing.diagnostics[0]).toMatchObject({ line: 6, column: 6 });
});
test('literal line breaks remain illegal', async () => {
  const report = await check("/** @ensures result === `a\n * b` */\nexport function f():string{return 'a   b';}", 'ts');
  expect(report.verified).toEqual([]);
  expect(report.diagnostics[0]?.message).toContain('Expected one expression');
});

test.each(['ts', 'js', 'isolated'])('a quoted marker has its literal value in %s', async (mode) => {
  for (const literal of ["'@ensures'", '`@requires`', "'a@assert'"]) {
    const source = `/** @returns {string}
 * @ensures result === ${literal}
 */
export function example(){return ${literal};}`;
    const good = await check(source, mode);
    expect(good.diagnostics).toEqual([]);
    expect(good.verified).toEqual(['example']);
    const bad = await check(source.replace('===', '!=='), mode);
    expect(bad.verified).toEqual([]);
    expect(bad.diagnostics[0]).toMatchObject({
      line: 2,
      column: 13,
      message: 'Postcondition failed',
      counterexample: expect.any(Object),
    });
  }
});

test('a quoted keyword cannot hide a later false postcondition', async () => {
  const code = `/** @ensures result === '@ensures'
 * @ensures result === 'other' */
export function example():string{return '@ensures';}`;
  const report = await check(code, 'ts');
  expect(report.verified).toEqual([]);
  expect(report.diagnostics[0]).toMatchObject({
    line: 2,
    column: 13,
    message: 'Postcondition failed',
    counterexample: expect.any(Object),
  });
});
