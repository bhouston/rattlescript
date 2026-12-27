import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, expect, test } from 'vitest';
import { verify } from '../packages/core/src/verify.js';

const dir = mkdtempSync(join(tmpdir(), 'rattlescript-shadowing-'));
afterAll(() => rmSync(dir, { recursive: true, force: true }));
let index = 0;
async function check(source: string, extra: Record<string, string> = {}) {
  const folder = join(dir, String(++index));
  mkdirSync(folder);
  for (const [name, text] of Object.entries({ ...extra, 'a.js': source })) writeFileSync(join(folder, name), text);
  const { verified, diagnostics } = await verify([join(folder, 'a.js')], { isolated: true });
  return { verified, messages: diagnostics.map(({ message }) => message) };
}

const shadowed = expect.stringContaining('Shadowed intrinsics are unsupported');
const checked = (ensures = 'Object.is(result, Math.abs(x))') => `
/**
 * @param {number} x
 * @returns {number}
 * @ensures ${ensures}
 */
function same(x) { return Math.abs(x); }
`;

test.each([
  'function other(context) { var Array = context.Array; return Array; }',
  'function other() { var undefined; return undefined; }',
  'function other(Math, { Object, x: [Number] }, ...String) { let Map = 1; const Set = 2; }',
  'function other() { if (x) { var Array = 1; } for (var Map of []); try {} catch (Set) {} }',
  'const other = (Array) => Array.length;',
  'const other = { m(Array) {}, set x(Map) {} };',
  'function other(Function, eval) {}',
  '(function () { var undefined; var Math = 1; class Inner { m(Array) {} } })();',
  'function other(x, Map) { var Array; Array = x; [Map] = x; for (Array of x); }',
  // `undefined` in a type is a keyword.
  '/** @param {undefined|number} x */ function other(x, undefined) {}',
  '/** @param {Array<number>} xs */ function other(xs, Map) {}',
])('accepts a name of a built-in that only unchecked code sees: %s', async (other) => {
  expect(await check(checked() + other)).toEqual({ verified: ['same'], messages: [] });
  expect(await check(checked('result === x') + other)).toEqual({
    verified: [],
    messages: [expect.stringContaining('Postcondition failed')],
  });
});

test.each([
  // The scope of the module.
  'var undefined;',
  'let Array = 1;',
  '{ var Array = 1; }',
  '{ let Array = 1; }',
  'if (x) { var Array = 1; }',
  'for (var Array of []);',
  '{ function Array() {} }',
  'if (x) function Array() {}',
  'function Array() {}',
  'try {} catch (Array) {}',
  '(class Array {});',
  // Other declarations.
  'function other() { class Array {} }',
  'function other() { function Array() {} }',
  // The members of a top-level class.
  'class Other { m(Array) {} }',
  'class Other { static { var Array = 1; } }',
  // Checked code.
  '/** @ensures true */ function f(Array) { return 1; }',
  '/** @ensures true */ function f(x) { var undefined; return 1; }',
  '/** @ensures true */ const f = (Array) => 1;',
  '/** @param {Array<number>} xs\n * @ensures true */ function f(xs) { return xs.every((Array) => true); }',
  'class Q { /** @ensures true */ m(Array) { return 1; } }',
  'class Q { /** @ensures true */ m() { var undefined; return 1; } }',
  'function outer(Array) { /** @ensures true */ function f() { return 1; } }',
  'function outer(Array) { class Q { /** @ensures true */ m() { return 1; } } }',
  '(function () { var undefined; /** @ensures true */ function f() { return 1; } })();',
  'function outer() { return class Array { /** @ensures true */ m() { return 1; } }; }',
  'function outer() { try {} catch (Array) { class Q { /** @ensures true */ m() { return 1; } } } }',
  // Writes to the global. The name of a local does not hide one in another scope, and a write to a member of a local counts too.
  'function other() { Array = 1; }',
  'function other(x) { { let Array = 1; } Array = x; }',
  'function other(x) { (function (Array) {})(); Array = x; }',
  'function other(x) { function inner() { var Array; } Array = x; }',
  'function other(x, Array) { globalThis.Array = x; }',
  'function other(x, Array) { Array.prototype.every = x; }',
  'function other(x) { { let Array; } Array.prototype.every = x; }',
  'function other(x) { { let Array; } Object.defineProperty(Array, "from", x); }',
  'function other(x) { { let Array; } [Array] = x; }',
  'function other(x) { { let Array; } ({ Array } = x); }',
  'function other(x) { { let Array; } for (Array of x); }',
])('rejects a name of a built-in that checked code may see: %s', async (other) => {
  expect(await check(checked() + other)).toEqual({ verified: [], messages: [shadowed] });
});

test.each(['function other(code) { var Array; eval(code); }', 'function other(eval, code) { eval(code); }'])(
  'rejects a direct eval: %s',
  async (other) => {
    expect((await check(checked() + other)).messages).toEqual([
      'eval is unsupported, because it runs text that is not checked and may replace any name. Write the code as a function',
    ]);
  },
);

const method = (rest: string) => `
export class Q {
  /** @returns {number}
   * @ensures result === 1 */
  a() { return 1; }
}
${rest}`;

test('does not trust a key from a parameter that is named Symbol', async () => {
  const rest = 'function other(Symbol) { return class extends Q { [Symbol.iterator]() { return 2; } }; }';
  const caller = `
export class User {
  /** @param {Q} q
   * @returns {number}
   * @ensures result === 1 */
  b(q) { return q.a(); }
}`;
  const { verified, messages } = await check(method(rest + caller));
  expect(verified).toEqual(['Q.a']);
  expect(messages[0]).toMatch(/^Q\.a is overridden/);
});

const holder = (rest: string) => `
export class Q {
  /** @returns {number}
   * @ensures Object.is(result, this.items.length) */
  a() { return this.items.length; }
}
${rest}`;

test.each([
  ['function other(q) { q.items = undefined; }', 'function other(q, undefined) { q.items = undefined; }'],
  ['function other(q) { q.items = new Array(); }', 'function other(q, Array) { q.items = new Array(); }'],
  ['function other(q, x) { q.items = Array.of(x); }', 'function other(q, Array, x) { q.items = Array.of(x); }'],
])('does not take a stored local for the built-in: %s', async (known, unknown) => {
  const local = await check(holder(unknown));
  expect(local.verified).toEqual([]);
  expect(local.messages[0]).toMatch(/^Cannot tell whether length is a data field/);
  expect((await check(holder(known))).messages[0]).not.toEqual(local.messages[0]);
});

test.each(['', 'var Map;'])('does not take an instance of a local class for a Map (%s)', async (again) => {
  const { verified, messages } = await check(`
class Rate { get() { return 2; } }
export class Q {
  /** @type {Rate} */
  rate = new Rate();
  /** @returns {number}
   * @ensures result === 2 */
  a() { return this.rate.get(); }
}
function other(Map) {
  ${again}
  const q = new Map();
  /** @type {string} */
  q.rate = 'a';
}
other(Q);`);
  expect(verified).toEqual([]);
  expect(messages[0]).toContain('Field rate is declared as Rate and also as string');
});

test('a method cannot expand a helper that shadows a built-in', async () => {
  const source = (parameter: string) => `
/** @param {number} x
 * @param {number} ${parameter} */
function half(x, ${parameter}) { return Math.abs(x); }
export class Q {
  /** @param {number} x
   * @returns {number}
   * @ensures Object.is(result, Math.abs(x)) */
  a(x) { return half(x, 1); }
}`;
  expect(await check(source('y'))).toEqual({ verified: ['Q.a'], messages: [] });
  expect(await check(source('Math'))).toEqual({ verified: [], messages: [shadowed] });
});

test('a module that a method uses can shadow a built-in', async () => {
  const source = `import { half } from './b.js';
export class Q {
  /** @param {number} x
   * @returns {number}
   * @ensures Object.is(result, Math.abs(x)) */
  a(x) { return half(x); }
}`;
  const helper = '/** @param {number} x */ export function half(x) { return Math.abs(x); }\n';
  expect((await check(source, { 'b.js': helper + 'function other() { var undefined; }' })).verified).toEqual(['Q.a']);
  expect((await check(source, { 'b.js': helper + 'function other(x) { Math = x; }' })).messages).toEqual([shadowed]);
});
