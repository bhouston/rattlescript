import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, expect, test } from 'vitest';
import { verify } from '../packages/core/src/verify.js';

// False contracts that once verified, found by the second review before launch.
const dir = mkdtempSync(join(tmpdir(), 'rattlescript-false-proofs-'));
afterAll(() => rmSync(dir, { recursive: true, force: true }));
let index = 0;
function check(code: string, isolated: boolean) {
  const path = join(dir, ++index + '.js');
  writeFileSync(path, code);
  return verify([path], { isolated });
}

test.each([false, true])('keeps a Map or Set apart from one that shadows it (isolated %s)', async (isolated) => {
  const nested = (outer: string, inner: string, ensures = 'result === !vip') => `/** @param {string} code
 * @param {boolean} vip
 * @returns {boolean}
 * @ensures ${ensures} */
export function used(code, vip) {
  ${outer}
  if (vip) {
    ${inner}
  }
  return m.has(code);
}
`;
  const set = '/** @type {Set<string>} */ const m = new Set(); m.add(code);';
  const map = '/** @type {Map<string, string>} */ const m = new Map(); m.set(code, code);';
  for (const [outer, inner] of [
    [set, set.replace('add(code)', "add(code + '-vip')")],
    [map, map.replace('set(code', "set(code + '-vip'")],
    [set, 'const m = 1;'],
  ]) {
    const report = await check(nested(outer!, inner!), isolated);
    expect(report.verified).toEqual([]);
    expect(report.diagnostics[0]!.message).toBe(
      isolated ? 'Shadowing is supported only for scalar locals in isolated mode' : 'Postcondition failed',
    );
    const right = await check(nested(outer!, inner!, 'result'), isolated);
    expect(right.verified).toEqual(isolated ? [] : ['used']);
  }
  const scalar = await check(nested('const m = 1;', set).replace('m.has(code)', 'm === 1'), isolated);
  expect(scalar.verified).toEqual([]);
});

test.each([false, true])('checks a default against its parameter type (isolated %s)', async (isolated) => {
  const source = (type: string, value: string, ensures: string) => `/** @param {${type}} [x]
 * @returns {number}
 * @ensures ${ensures} */
export function level(x = ${value}) { return x; }
`;
  expect((await check(source('uint8', '255', 'result <= 255'), isolated)).verified).toEqual(['level']);
  expect((await check(source('uint8', '300', 'result <= 255'), isolated)).verified).toEqual([]);
  expect((await check(source('FiniteNumber', '0.5', 'Number.isFinite(result)'), isolated)).verified).toEqual(['level']);
  expect((await check(source('FiniteNumber', '1 / 0', 'Number.isFinite(result)'), isolated)).verified).toEqual([]);
});

const patched = (code: string) => `export class A {
  constructor() { /** @type {number} */ this.n = 1; }
  get twice() { return this.n * 2; }
  /** @returns {number}
   * @requires this.n === 1
   * @ensures result === 2 */
  f() { return this.twice; }
}
/** @param {number} a
 * @returns {number}
 * @requires a > 1
 * @ensures result === a */
export function max(a) { return Math.max(a, 1); }
${code}
`;

test.each([
  "Object.defineProperty(A.prototype, 'twice', { value: 7 });",
  'Object.defineProperties(A.prototype, { twice: { value: 7 } });',
  "const k = 'twi' + 'ce'; Object.defineProperty(A.prototype, k, { value: 7 });",
  'delete A.prototype.twice;',
  "Reflect.deleteProperty(A.prototype, 'twice');",
  "Object['defineProperty'](A.prototype, 'twice', { value: 7 });",
  "(Object).defineProperty(A.prototype, 'twice', { value: 7 });",
  "globalThis.Object.defineProperty(A.prototype, 'twice', { value: 7 });",
  "A.prototype['__defineGetter__']('twice', () => 7);",
])('rejects a getter that is replaced: %s', async (code) => {
  expect((await check(patched(code), true)).verified).not.toContain('A.f');
});

test('keeps ordinary uses of the same objects', async () => {
  const code = `const has = Object.prototype.hasOwnProperty;
const keys = Object.keys({}).map(Math.abs).map(Number);
const plain = (x) => x.constructor === Object || x instanceof Object || Number(x) === Math.PI;`;
  expect((await check(patched(code), true)).verified.toSorted()).toEqual(['A.f', 'max']);
});
