import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { afterAll, expect, test } from 'vitest';
import { verify } from '../packages/core/src/verify.js';

const dir = mkdtempSync(join(tmpdir(), 'verifyscript-contract-imports-'));
afterAll(() => rmSync(dir, { recursive: true, force: true }));
let id = 0;
// Each case gets its own directory so that module names can repeat.
function check(files: Record<string, string>, names = ['main.js']) {
  const base = join(dir, String(id++));
  mkdirSync(base);
  for (const [name, text] of Object.entries(files)) {
    mkdirSync(dirname(join(base, name)), { recursive: true });
    writeFileSync(join(base, name), text);
  }
  return verify(
    names.map((name) => join(base, name)),
    { isolated: true },
  );
}

test('an isolated function reads the value from an explicit package module', async () => {
  const files = {
    'node_modules/lib/package.json': JSON.stringify({ name: 'lib', type: 'module' }),
    'node_modules/lib/flags.js': 'export const FlagA = 1;',
    'main.js': `import {FlagA} from 'lib/flags.js';
      /** @param {uint32} flags
       * @returns {boolean}
       * @ensures result === ((flags & 1) !== 0) */
      export function hasA(flags) { return (flags & FlagA) !== 0; }`,
  };
  expect(await check(files)).toMatchObject({ verified: ['hasA'], diagnostics: [] });
  const bad = await check({ ...files, 'main.js': files['main.js'].replace('!== 0', '=== 0') });
  expect(bad.diagnostics[0]).toMatchObject({
    message: 'Postcondition failed',
    line: 4,
    counterexample: expect.anything(),
  });
  files['node_modules/lib/package.json'] = JSON.stringify({
    name: 'lib',
    type: 'module',
    exports: { './flags.js': './other.js' },
  });
  const mapped = await check({ ...files, 'node_modules/lib/other.js': 'export const FlagA = 2;' });
  expect(mapped.diagnostics[0]?.message).toContain('FlagA is imported');
});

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

const head = `import { first } from './first.js';
/** @param {readonly number[]} xs
 * @returns {number}
 * @requires xs.length > 0
 * @ensures Object.is(result, xs[0]) */
export function head(xs) { return first(xs); }`;
const firstBody = `/** @param {readonly number[]} xs
 * @returns {number}
 * @requires xs.length > 0
 * @ensures Object.is(result, xs[0]) */
`;
const first = firstBody + 'export function first(xs) { return xs[0]; }';

test('an array parameter can be passed to an imported function', async () => {
  expect(await check({ 'first.js': first, 'main.js': head })).toMatchObject({
    verified: ['first', 'head'],
    diagnostics: [],
  });
  const wrong = await check({ 'first.js': first, 'main.js': head.replace('Object.is(result, xs[0])', 'result === 0') });
  expect(wrong.verified).toEqual(['first']);
  expect(wrong.diagnostics.map((d) => d.message)).toEqual(['Postcondition failed']);
  const unsafe = await check({ 'first.js': first, 'main.js': head.replace(' * @requires xs.length > 0\n', '') });
  expect(unsafe.verified).toEqual(['first']);
  expect(unsafe.diagnostics[0]?.message).toMatch(/^Precondition/);
});

test.each([
  ['a default export', { 'first.js': first.replace('export function', 'export default function') }],
  ['a separate export', { 'first.js': firstBody + 'function one(xs) { return xs[0]; }\nexport default one;' }],
  [
    'a re-export',
    { 'first.js': "export { one as default } from './deep/one.js';", 'deep/one.js': first.replace('first', 'one') },
  ],
])('the contract of a helper is found behind %s', async (_, files) => {
  const main = head.replace('{ first }', 'first');
  expect(await check({ ...files, 'main.js': main })).toMatchObject({
    verified: expect.arrayContaining(['head']),
    diagnostics: [],
  });
  const wrong = await check({ ...files, 'main.js': main.replace('Object.is(result, xs[0])', 'result === 0') });
  expect(wrong.verified).not.toContain('head');
});

test('a body says more than its contract if the method checker can read it', async () => {
  const files = {
    'square.js': `/** @param {number} x
      * @returns {number}
      * @requires Number.isFinite(x)
      * @ensures result >= 0 */
      export function sq(x) { return x * x; }`,
    'main.js': `import { sq } from './square.js';
      /** @param {number} x
       * @returns {number}
       * @requires x === 3
       * @ensures result === 9 */
      export function nine(x) { return sq(x); }`,
  };
  expect(await check(files)).toMatchObject({ verified: ['nine'], diagnostics: [] });
  // The false claim fails once. The other path does not get a try.
  files['main.js'] = files['main.js'].replace('=== 9', '=== 10');
  const { verified, diagnostics } = await check(files);
  expect(verified).toEqual([]);
  expect(diagnostics.map((d) => d.message)).toEqual(['Postcondition failed']);
});

const half = `/** @param {number} x
 * @returns {number} */
export function half(x) { return x / 2; }`;
const applyToHalf = `import { half } from './half.js';
/** @pure f
 * @param {(x: number) => number} f
 * @param {number} x
 * @returns {number}
 * @ensures implies(x === 4, Object.is(result, f(2))) */
export function applyToHalf(f, x) { return f(half(x)); }`;

test('a function parameter does not rule out an imported helper without a contract', async () => {
  expect(await check({ 'half.js': half, 'main.js': applyToHalf })).toMatchObject({
    verified: ['half', 'applyToHalf'],
    diagnostics: [],
  });
  const wrong = await check({ 'half.js': half, 'main.js': applyToHalf.replace('f(2)', 'f(3)') });
  expect(wrong.verified).toEqual(['half']);
  expect(wrong.diagnostics).toMatchObject([{ message: 'Postcondition failed' }]);
});

test('a helper is found in a file that was read before', async () => {
  const files = { 'half.js': half, 'main.js': applyToHalf };
  for (const order of [
    ['half.js', 'main.js'],
    ['main.js', 'half.js'],
  ])
    expect((await check(files, order)).verified.toSorted()).toEqual(['applyToHalf', 'half']);
});

test('a problem of the other file stops only the functions that need it', async () => {
  const other = `
/** @param {number} x
 * @returns {number}
 * @ensures Object.is(result, x) */
export function same(x) { return x; }`;
  // The helper is refused, its proof fails or its own contract cannot be read.
  const broken = first.replace('return xs[0];', 'return eval("xs[0]");');
  const wrong = first.replace('return xs[0];', 'return 0;');
  const malformed = first.replace('@ensures', '@ensurez');
  for (const text of [broken, wrong, malformed]) {
    const { verified, diagnostics } = await check({ 'first.js': text, 'main.js': head + other });
    expect(verified).toEqual(['same']);
    expect(diagnostics.length).toBeGreaterThan(0);
  }
  const file = first + '\n/** @ensurez true */\nfunction g() {}';
  const unrelated = await check({ 'first.js': file, 'main.js': head + other });
  expect(unrelated.verified.toSorted()).toEqual(['first', 'head', 'same']);
  expect(unrelated.diagnostics).toMatchObject([{ message: expect.stringContaining('Unknown contract tag @ensurez') }]);
});

test('a file that only a call leads to is checked for the called functions', async () => {
  const wrong = '\n/** @returns {number}\n * @ensures result === 2 */\nexport function one() { return 1; }';
  expect(await check({ 'first.js': first + wrong, 'main.js': head })).toMatchObject({
    verified: ['first', 'head'],
    diagnostics: [],
  });
  const both = await check({ 'first.js': first + wrong, 'main.js': head }, ['main.js', 'first.js']);
  expect(both.verified.toSorted()).toEqual(['first', 'head']);
  expect(both.diagnostics.map((d) => d.message)).toEqual(['Postcondition failed']);
});

test('a chain of files keeps each contract', async () => {
  const files = {
    'first.js': first,
    'main.js': head.replaceAll('first', 'second').replace("'./first.js'", "'./second.js'"),
    'second.js': head.replace('function head', 'function second'),
  };
  expect(await check(files)).toMatchObject({ verified: ['first', 'second', 'head'], diagnostics: [] });
  files['first.js'] = first.replace('return xs[0]', 'return xs[0] + 1');
  expect((await check(files)).verified).toEqual([]);
});

test('a circle of files cannot prove itself', async () => {
  const one = `import { b } from './b.js';
/** @param {readonly number[]} xs
 * @returns {number}
 * @ensures result === 1 */
export function a(xs) { return b(xs); }`;
  const two = `import { a } from './main.js';
/** @param {readonly number[]} xs
 * @returns {number}
 * @ensures result === 1 */
export function b(xs) { return a(xs); }`;
  const { verified } = await check({ 'main.js': one, 'b.js': two });
  expect(verified).toEqual([]);
});

test('an imported array write checks the index and invalidates the old value', async () => {
  const files = {
    'put.js': `/** @param {number[]} xs
      * @returns {number} */
      export function put(xs) { xs[0] = 7; return 1; }`,
    'main.js': `import { put } from './put.js';
      /** @param {number[]} xs
       * @returns {number}
       * @requires xs.length > 0 && xs[0] === 3
       * @ensures result === 3 */
      export function f(xs) { put(xs); return xs[0]; }`,
  };
  const { verified, diagnostics } = await check(files);
  expect(verified).toEqual([]);
  expect(diagnostics.map((d) => d.message)).toEqual([
    'Postcondition failed',
    'Type invariant failed: array index in bounds',
  ]);
});

test('a helper beside a declaration file keeps its contract, and its clauses can have names', async () => {
  const files = {
    'first.d.ts': 'export function first(xs: readonly number[]): string;',
    'first.js': first.replace('@ensures', '@ensures head:'),
    'main.js': head,
  };
  expect(await check(files)).toMatchObject({ verified: ['first', 'head'], diagnostics: [] });
  files['first.js'] = files['first.js'].replace('return xs[0]', 'return xs[0] + 1');
  expect((await check(files)).verified).toEqual([]);
});

test('a helper can be in a folder whose name begins with a dot', async () => {
  const files = { '.parts/first.js': first, 'main.js': head.replace('./first.js', './.parts/first.js') };
  expect(await check(files)).toMatchObject({ verified: ['first', 'head'], diagnostics: [] });
});

test('a helper without parameter types leaves its caller with the first reason', async () => {
  const files = { 'first.js': 'export function first(xs) { return xs[0]; }', 'main.js': head };
  const { verified, diagnostics } = await check(files);
  expect(verified).toEqual([]);
  expect(diagnostics.map((d) => d.message).join()).not.toContain(
    'is imported, and isolated functions cannot use imports',
  );
});

test('a caller of a contract can throw an imported error', async () => {
  const main = `import { Empty } from './error.js';\n${head}`
    .replace(' * @requires xs.length > 0\n', ' * @throws {Empty} when xs.length === 0\n')
    .replace('{ return', "{ if (xs.length === 0) throw new Empty('empty'); return");
  const files = { 'error.js': 'export class Empty extends Error {}', 'first.js': first, 'main.js': main };
  expect(await check(files)).toMatchObject({ verified: ['first', 'head'], diagnostics: [] });
  files['main.js'] = main.replace('if (xs.length === 0)', 'if (xs.length === 1)');
  expect((await check(files)).verified).toEqual(['first']);
});

test('an isolated caller imports an arrow through its checked binding', async () => {
  const files = {
    'helper.js': `/** @param {number} a
      * @returns {number}
      * @ensures Object.is(result, a * 2) */
      export const twice = a => a * 2;`,
    'main.js': `import { twice as scale } from './helper.js';
      /** @param {number} a
       * @returns {number}
       * @ensures Object.is(result, a * 2) */
      export function viaArrow(a) { return scale(a); }`,
  };
  expect(await check(files)).toMatchObject({ verified: ['twice', 'viaArrow'], diagnostics: [] });
  const bad = await check({ ...files, 'main.js': files['main.js'].replace('a * 2', '3') });
  expect(bad.diagnostics[0]).toMatchObject({
    message: expect.stringContaining('Postcondition failed'),
    line: 4,
    counterexample: expect.anything(),
  });
  files['helper.js'] = files['helper.js'].replace('const twice', 'let twice') + '\ntwice = a => 0;';
  expect((await check(files)).verified).not.toContain('viaArrow');
});
