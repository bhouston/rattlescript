import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, expect, test } from 'vitest';
import { verify } from '../packages/core/src/verify.js';

const dir = mkdtempSync(join(tmpdir(), 'verifyscript-error-imports-'));
afterAll(() => rmSync(dir, { recursive: true, force: true }));
let id = 0;
// Each case gets its own directory so that module names can repeat.
function check(files: Record<string, string>) {
  const base = join(dir, String(id++));
  mkdirSync(base);
  for (const [name, text] of Object.entries(files)) writeFileSync(join(base, name), text);
  return verify([join(base, 'main.js')], { isolated: true });
}

const main = `import {UnitError as Problem} from './error.js';
 /** @param {number} n
  * @returns {number}
  * @ensures result > 0 */
 export function positive(n){if(!(n>0)) throw new Problem(\`Invalid unit \${n>1}\`);return n;}`;
const error = 'export class UnitError extends Error {}';
test('throw an imported error with the inherited constructor', async () => {
  const run = (source: string) => check({ 'main.js': source, 'error.js': error });
  expect(await run(main)).toMatchObject({ verified: ['positive'], diagnostics: [], mayThrow: ['positive'] });
  expect((await run(main.replace('!(n>0)', 'n<0'))).verified).toEqual([]);
});
test.each([
  error.replace('{}', '{constructor(){super();}}'),
  error.replace('{}', '{x=1;}'),
  'class Error {}\n' + error,
  error + ' UnitError = class extends Error {};',
  error + ' Object.setPrototypeOf(UnitError, class {});',
])('rejects a nonstandard error constructor in %s', async (source) => {
  expect((await check({ 'main.js': main, 'error.js': source })).verified).toEqual([]);
});
