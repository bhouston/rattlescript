import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, describe, expect, test } from 'vitest';
import { verify } from '../packages/core/src/index.js';

const dir = mkdtempSync(join(tmpdir(), 'rattlescript-mixed-'));
afterAll(() => rmSync(dir, { recursive: true, force: true }));
let count = 0;

const fn = `/** @ensures result === 1 */
export function f(): number { return 1; }
`;
const arrow = `/** @ensures result === 1 */
export const f = (): number => 1;
`;
const cls = (name = 'C', method = 'get') => `export class ${name} {
  n = 0;
  /** @ensures Object.is(result, this.n) */
  ${method}(): number { return this.n; }
}
`;

describe.each(['.ts', '.tsx'])('a %s file with contracts on functions and classes', (extension) => {
  async function check(source: string) {
    const file = join(dir, `mixed${count++}${extension}`);
    writeFileSync(file, source);
    const report = await verify([file]);
    expect(report.diagnostics.every((d) => d.file === file)).toBe(true);
    return {
      verified: report.verified.toSorted(),
      errors: report.diagnostics.map((d) => `${d.line} ${d.message}`),
    };
  }

  test.each([
    ['function first', fn + cls(), ['C.get', 'f']],
    ['class first', cls() + fn, ['C.get', 'f']],
    ['const arrow', arrow + cls(), ['C.get', 'f']],
    ['two classes', cls('A') + fn + cls('B'), ['A.get', 'B.get', 'f']],
    ['a method with the name of the function', fn + cls('C', 'f'), ['C.f', 'f']],
  ])('checks both: %s', async (_, source, verified) => {
    expect(await check(source)).toEqual({ verified, errors: [] });
  });

  test.each([
    ['function first', fn, cls()],
    ['class first', cls(), fn],
    ['const arrow', arrow, cls()],
    ['a method with the name of the function', fn, cls('C', 'f')],
  ])('reports a false contract at its own line: %s', async (_, first, second) => {
    const source = first + second;
    const line = (text: string) => source.slice(0, source.indexOf(text)).split('\n').length;
    const method = source.includes('  f()') ? 'C.f' : 'C.get';
    expect(await check(source.replace('result === 1', 'result === 2'))).toEqual({
      verified: [method],
      errors: [`${line('result === 1')} Postcondition failed`],
    });
    expect(await check(source.replace('return this.n;', 'return this.n + 1;'))).toEqual({
      verified: ['f'],
      errors: [`${line('Object.is')} Postcondition failed`],
    });
  });

  test("still rejects the user's own helper name", async () => {
    for (const own of [
      'export const __rattlescript_js_ensures = 1;\n',
      "import { ensures as __rattlescript_js_ensures } from '@rattlescript/core';\n",
    ]) {
      const { verified, errors } = await check(own + fn + cls());
      expect(verified).not.toContain('f');
      expect(errors).toContain('1 Reserved JSDoc helper identifier');
    }
  });
});
