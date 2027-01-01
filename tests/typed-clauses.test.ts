import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, expect, test } from 'vitest';
import { verify } from '../packages/core/src/verify.js';
const root = mkdtempSync(join(tmpdir(), 'verifyscript-typed-tags-'));
afterAll(() => rmSync(root, { recursive: true, force: true }));
async function check(code: string, isolated: boolean) {
  const path = join(mkdtempSync(join(root, 'src')), 'comment.js');
  writeFileSync(path, code);
  return verify([path], { isolated });
}

const types = '/** @param {string} x\n * @returns {string} */\n';
test.each([
  '// @ensures result === x',
  '/* @ensures result === x */',
  '/** @ensures result === x */',
  '//@Requires: typeof x === "string"\n/*@ensures result === x */',
])('types before %s', async (clause) => {
  const source = types + clause + '\nexport function f(x) {return x;}';
  for (const isolated of [true, false]) {
    const good = await check(source, isolated);
    expect(good.diagnostics).toEqual([]);
    expect(good.verified).toEqual(['f']);
    const wrong = await check(source.replace('result === x', 'result !== x'), isolated);
    expect(wrong.diagnostics[0]).toMatchObject({ message: 'Postcondition failed', counterexample: expect.any(Object) });
  }
});
test('a contract following a type cannot conceal a wrong return value', async () => {
  const source = types + '// @ensures true\nexport function f(x){return 0;}';
  for (const isolated of [true, false])
    expect((await check(source, isolated)).diagnostics[0]?.message).toContain('not assignable');
});
