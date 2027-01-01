import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, expect, test } from 'vitest';
import { verify } from '../packages/core/src/verify.js';

const dir = mkdtempSync(join(tmpdir(), 'vs-comment-at-'));
afterAll(() => rmSync(dir, { recursive: true, force: true }));
let id = 0;
function check(code: string, mode: string) {
  const path = join(dir, ++id + (mode === 'ts' ? '.ts' : '.js'));
  writeFileSync(path, code);
  return verify([path], { isolated: mode === 'isolated' });
}

test.each(['ts', 'js', 'isolated'])('an at sign in an ordinary clause in %s', async (mode) => {
  for (const clause of ["// @ensures result === 'a@b'", '/* @ensures result === `a@b` */']) {
    const code =
      (mode === 'ts' ? '' : '/** @returns {string} */\n') + clause + "\nexport function address(){return 'a@b';}";
    const result = await check(code, mode);
    expect(result.verified).toEqual(['address']);
    expect(result.diagnostics).toEqual([]);
    const bad = await check(code.replace('===', '!=='), mode);
    expect(bad.verified).toEqual([]);
    expect(bad.diagnostics[0]).toMatchObject({
      line: mode === 'ts' ? 1 : 2,
      column: 13,
      message: 'Postcondition failed',
      counterexample: expect.any(Object),
    });
  }
});
test.each(['@trusted', '@param {string} x', '@requires false', '*/ throw 1; /*'])(
  'rejects a second directive or terminator %s',
  async (directive) => {
    const report = await check('// @ensures false ' + directive + '\nexport function f(){return true;}', 'js');
    expect(report.verified).toEqual([]);
    expect(report.diagnostics[0]?.message).toContain('ordinary comment');
  },
);

test('the same reader retains literal text in a block between export and function', async () => {
  const code = "export /* @requires true\n * @ensures result === '@ensures' */ function address(){return '@ensures';}";
  expect(await check(code, 'ts')).toMatchObject({ verified: ['address'], diagnostics: [] });
  const bad = await check(code.replace('===', '!=='), 'ts');
  expect(bad.diagnostics[0]).toMatchObject({
    line: 2,
    column: 13,
    message: 'Postcondition failed',
    counterexample: expect.any(Object),
  });
});
