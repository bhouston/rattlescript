import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, expect, test } from 'vitest';
import { verify } from '../packages/core/src/verify.js';

const root = mkdtempSync(join(tmpdir(), 'verifyscript-export-clauses-'));
afterAll(() => rmSync(root, { recursive: true, force: true }));
async function check(code: string, mode: string) {
  const path = join(mkdtempSync(join(root, 'src')), 'comment.' + (mode === 'ts' ? 'ts' : 'js'));
  writeFileSync(path, code);
  return verify([path], { isolated: mode === 'isolated' });
}

test.each(['ts', 'js', 'isolated'])('a condition inside an export in %s', async (mode) => {
  const code =
    mode === 'ts'
      ? `export /** @ensures result === x */ function f(x:string):string{return x;}`
      : `/** @param {string} x
 * @returns {string} */
export /** @ensures result === x */ function f(x){return x;}`;
  const good = await check(code, mode);
  expect(good.diagnostics).toEqual([]);
  expect(good.verified).toEqual(['f']);
  const bad = await check(code.replace('===', '!=='), mode);
  expect(bad.diagnostics[0]).toMatchObject({
    message: 'Postcondition failed',
    column: 21,
    line: mode === 'ts' ? 1 : 3,
    counterexample: expect.any(Object),
  });
});

test('keeps the positions of a warning and a rejected tag inside an export', async () => {
  const source = 'export /** @Ensures: result === x */ function f(x:string):string {return x;}';
  expect((await check(source, 'ts')).warnings?.[0]).toMatchObject({ line: 1, column: 12 });
  const bad = await check(source.replace('@Ensures:', '@ensure'), 'ts');
  expect(bad.verified).toEqual([]);
  expect(bad.diagnostics[0]).toMatchObject({
    line: 1,
    column: 12,
    message: expect.stringContaining('Unknown contract tag'),
  });
});
test('keeps a leading postcondition and leaves strings alone', async () => {
  const source = `const s='export /** @ensures false */ function f';
/** @ensures result !== x */
export /** @ensures result === x */ function f(x: string): string {return x;}`;
  const checked = await check(source, 'ts');
  expect(checked.diagnostics[0]).toMatchObject({ line: 2, column: 14, message: 'Postcondition failed' });
});

test.each(['ts', 'js', 'isolated'])('reads every clause in an ordinary block in %s', async (mode) => {
  const code = `/** @param {string} x
 * @returns {string} */
/* @requires x.length > 0
 * @ensures result.length > 0
 * @Ensures: result === x */
export function f(x${mode === 'ts' ? ':string' : ''}) {return x;}`;
  const good = await check(code, mode);
  expect(good.diagnostics).toEqual([]);
  expect(good.verified).toEqual(['f']);
  for (const [clause, line, column] of [
    ['result.length > 0', 4, 13],
    ['result === x', 5, 14],
  ] as const) {
    const bad = await check(code.replace(clause, '!(' + clause + ')'), mode);
    expect(bad.verified).toEqual([]);
    expect(bad.diagnostics[0]).toMatchObject({
      line,
      column,
      message: 'Postcondition failed',
      counterexample: expect.any(Object),
    });
  }
});
