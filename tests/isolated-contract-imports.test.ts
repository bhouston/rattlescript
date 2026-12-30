import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, expect, test } from 'vitest';
import { verify } from '../packages/core/src/verify.js';

const dir = mkdtempSync(join(tmpdir(), 'verifyscript-contract-imports-'));
afterAll(() => rmSync(dir, { recursive: true, force: true }));
let id = 0;
// Each case gets its own directory so that module names can repeat.
function check(files: Record<string, string>) {
  const base = join(dir, String(id++));
  mkdirSync(base);
  for (const [name, text] of Object.entries(files)) writeFileSync(join(base, name), text);
  return verify([join(base, 'main.js')], { isolated: true });
}

test('a rest parameter can flow to an imported contract through a renamed binding', async () => {
  const files = {
    'helper.js': `/** @param {number} x
      * @returns {number}
      * @ensures Object.is(result,x) */
      export function same(x){return x;}`,
    'main.js': `import {same as identity} from './helper.js';
      /** @param {readonly number[]} args
       * @returns {number}
       * @requires args.length > 0
       * @ensures Object.is(result,args[0]) */
      export function first(...args){return identity(args[0]);}`,
  };
  expect(await check(files)).toMatchObject({ verified: ['same', 'first'], diagnostics: [] });
  files['helper.js'] = files['helper.js'].replace('return x;', 'return 0;');
  expect((await check(files)).verified).not.toContain('first');
});

test('an imported trusted array contract still requires a nonempty input', async () => {
  const files = {
    'helper.js': `/** @trusted
     * @param {readonly number[]} xs
     * @returns {readonly number[]}
     * @requires xs.length > 0
     * @ensures result.length === xs.length && result.every((v,i)=>Object.is(v,xs[i])) */
     export function copy(xs){return Array.prototype.slice.call(xs);}`,
    'main.js': `import {copy} from './helper.js';
      /** @param {readonly number[]} xs
       * @returns {number}
       * @requires xs.length > 0
       * @ensures Object.is(result,xs[0]) */
      export function first(xs){const own = copy(xs); return own[0];}`,
  };
  expect(await check(files)).toMatchObject({ verified: ['first'], diagnostics: [] });
  files['main.js'] = files['main.js'].replace('@requires xs.length > 0', '');
  expect((await check(files)).diagnostics[0]?.message).toMatch(/Precondition/);
});

test('both sides of an import use function lowering', async () => {
  expect(
    await check({
      'helper.js': `/** @param {unknown} x
   * @returns {boolean}
   * @ensures result === (x === undefined) */
   export function missing(x){return x === undefined;}
   /** @param {number | undefined} x
    * @returns {x is undefined}
    * @ensures result === (x === undefined) */
   export function guard(x){return x === undefined;}
   /** @param {string} key
    * @returns {int}
    * @ensures result === (key === "a" ? 1 : 2) */
   export function choose(key){switch(key){case "a": return 1; default: return 2;}}
   /** @param {int} year
    * @requires 1970 <= year && year <= 2100
    * @returns {int}
    * @ensures 0 <= result && result <= 6 */
   export function weekday(year){const d=new Date(0); d.setUTCFullYear(year,0,1);return d.getUTCDay();}`,
      'main.js': `import {missing, guard, choose, weekday} from './helper.js';
   /** @param {number} n
    * @returns {boolean}
    * @ensures !result */
   export function present(n){return missing("x") || guard(n);}
   /** @returns {int}
    * @ensures result <= 6 */
   export function read(){switch(choose("a")){case 1:return weekday(2024);default:return 99;}}`,
    }),
  ).toMatchObject({ verified: expect.arrayContaining(['present', 'read']), diagnostics: [] });
});

test('a helper that needs the method checker also takes its callers with it', async () => {
  const files = {
    'inner.js': `/** @param {int} x
     * @returns {int} */
     export function step(x){return x;}`,
    'middle.js': `import {step} from './inner.js';
     /** @param {int} x
      * @returns {int}
      * @ensures result === x */
     export function same(x){return step(x);}`,
    'main.js': `import {same} from './middle.js';
     /** @param {int} x
      * @returns {int}
      * @ensures result === x */
     export function top(x){return same(x);}`,
  };
  const result = await check(files);
  expect(result.diagnostics).toEqual([]);
  expect(result.verified).toContain('top');
  files['inner.js'] = files['inner.js'].replace('return x;', 'return 0;');
  expect((await check(files)).verified).not.toContain('top');
});
