import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, describe, expect, test } from 'vitest';
import { verify } from '../packages/core/src/verify.js';
import { evaluate } from './adversarial-helpers.js';

// False contracts that once verified, found by the second review before launch.
const dir = mkdtempSync(join(tmpdir(), 'verifyscript-false-proofs-'));
afterAll(() => rmSync(dir, { recursive: true, force: true }));
let index = 0;
function check(code: string, isolated: boolean, extension = '.js') {
  const path = join(dir, ++index + extension);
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

// A caller that leaves an argument out gives no value that a @requires could restrict. So a @requires that names the
// parameter of a default, or a later one, must not hide a value of the default that leaves its type (#1042).
// Each source has places such as `<<wrong|||right>>`. Node breaks the contract of the wrong program.
const twins = (source: string) =>
  [1, 2].map((i) => source.replace(/<<([\s\S]*?)\|\|\|([\s\S]*?)>>/g, (...match) => match[i])) as [string, string];
const tags = (...lines: string[]) => `/** ${lines.filter(Boolean).join('\n   * ')} */`;
const types = (...names: string[]) => names.map((type, i) => `@param {${type}} ${'abc'[i]}`);
const inC = (...members: string[]) => `export class C {\n  ${members.join('\n  ')}\n}\n`;
const split = `${tags(...types('uint8', 'uint8'), '@returns {number}', '<<|||@requires a < 255>>', '@requires b > a', '@ensures result <= 255')}
  m(a, b = a + 1) { return b; }`;

describe.each([false, true])('the default of a parameter that a @requires names (isolated %s)', (isolated) => {
  test.each<[string, string, string, string[], string[]?]>([
    ['a method', inC(split), 'new C().m(<<255|||254>>) <= 255', ['C.m']],
    [
      'a constructor',
      `/** @invariant this.x <= 255 */
export class C {
  ${tags(...types('uint8', 'uint8'), '<<|||@requires a < 255>>', '@requires b > a')}
  constructor(a, b = a + 1) {
    /** @type {number} */
    this.x = b;
  }
}
`,
      'new C(<<255|||254>>).x <= 255',
      ['C.constructor'],
    ],
    [
      'an int',
      inC(`${tags(...types('int', 'int'), '@returns {number}', '<<|||@requires a < 1000>>', '@requires b > a', '@ensures Number.isSafeInteger(result)')}
  m(a, b = a + 1) { return b; }`),
      'Number.isSafeInteger(new C().m(<<Number.MAX_SAFE_INTEGER|||999>>))',
      ['C.m'],
    ],
    [
      'a uint32',
      inC(`${tags(...types('uint32', 'uint32'), '@returns {number}', '<<|||@requires a < 4294967295>>', '@requires b > a', '@ensures result <= 4294967295')}
  m(a, b = a + 1) { return b; }`),
      'new C().m(<<4294967295|||4294967294>>) <= 4294967295',
      ['C.m'],
    ],
    [
      'a type with a rule',
      inC(`${tags(...types('NonNegativeInteger', 'NonNegativeInteger'), '@returns {number}', '<<|||@requires a > 0>>', '@requires b < a', '@ensures result >= 0')}
  m(a, b = a - 1) { return b; }`),
      'new C().m(<<0|||1>>) >= 0',
      ['C.m'],
    ],
    [
      'a float32',
      inC(`${tags(...types('uint8', 'float32'), '@returns {number}', '@requires b < 10', '@ensures result === Math.fround(result)')}
  m(a, b = <<0.1|||0.5>>) { return b; }`),
      'new C().m(1) === Math.fround(new C().m(1))',
      ['C.m'],
    ],
    [
      'a default that reads another default',
      inC(`${tags(...types('uint8', 'uint8', 'uint8'), '@returns {number}', '@requires a < <<255|||254>>', '<<|||@requires b < 255>>', '@requires c > b', '@ensures result <= 255')}
  m(a, b = a + 1, c = b + 1) { return c; }`),
      'new C().m(<<254|||253>>) <= 255',
      ['C.m'],
    ],
    [
      'a @requires that names a later parameter',
      inC(`${tags(...types('uint8', 'uint8', 'uint8'), '@returns {number}', '<<|||@requires a < 255>>', '@requires c > a', '@ensures result <= 255')}
  m(a, b = a + 1, c = 255) { return b; }`),
      'new C().m(<<255|||254>>) <= 255',
      ['C.m'],
    ],
    [
      'a field with the name of the parameter',
      `export class C {
  constructor() {
    /** @type {uint8} */
    this.b = 255;
  }
  ${split.replace('<<|||@requires a < 255>>', '<<|||@requires a < this.b>>')}
}
`,
      'new C().m(<<255|||254>>) <= 255',
      ['C.m'],
    ],
    [
      'a constant in a method',
      inC(`${tags(...types('uint8', 'uint8'), '@returns {number}', '@requires b < 40', '@ensures result <= 255')}
  m(a, b = <<300|||30>>) { return b; }`),
      'new C().m(1) <= 255',
      ['C.m'],
    ],
    [
      'a constant in a function',
      `/** ${types('uint8', 'uint8').join('\n * ')}
 * @returns {number}
 * @requires b < 40
 * @ensures result <= 255 */
export function m(a, b = <<300|||30>>) { return b; }
`,
      'm(1) <= 255',
      ['m'],
    ],
    [
      'a caller that leaves the argument out',
      inC(
        split.replace('<<|||@requires a < 255>>', '@requires a < 255'),
        `${tags('@returns {number}', '@ensures result <= 255')}
  omit() { return this.m(<<255|||254>>); }`,
      ),
      'new C().omit() <= 255',
      ['C.m', 'C.omit'],
      ['C.m'],
    ],
    [
      'a caller of such a method',
      inC(
        split,
        `${tags('@returns {number}', '@ensures result <= 255')}
  omit() { return this.m(<<255|||254>>); }`,
        `${tags('@returns {number}', '@ensures result <= 255')}
  pass() { return this.m(3, 9); }`,
      ),
      'new C().omit() <= 255',
      ['C.m', 'C.omit', 'C.pass'],
      ['C.pass'],
    ],
    [
      'an override',
      `export class B {
  ${split}
}
export class C extends B {
  ${split.replace('return b', 'return b - 0')}
}
`,
      'new C().m(<<255|||254>>) <= 255',
      ['B.m', 'C.m'],
    ],
  ])('%s', async (_, source, holds, verified, rest = []) => {
    const [wrong, right] = twins(source);
    const [broken, kept] = twins(`const holds = ${holds};`);
    expect(evaluate(wrong + broken, 'holds').holds).toBe(false);
    expect(evaluate(right + kept, 'holds').holds).toBe(true);
    const accepted = await check(right, isolated);
    expect(accepted.diagnostics.map((d) => d.message)).toEqual([]);
    expect(accepted.verified.toSorted()).toEqual(verified);
    expect((await check(wrong, isolated)).verified).toEqual(rest);
  });

  // Correct programs that are rejected: the check of the default stops at the first @requires that names `b`.
  test.each([
    ['one clause for both', '@requires a < 255 && b > a'],
    ['the clause of the default first', '@requires b > a\n   * @requires a < 255'],
  ])('%s', async (_, requires) => {
    const { verified, diagnostics } = await check(
      inC(twins(split)[1].replace(/@requires[^]*b > a/, requires)),
      isolated,
    );
    expect(verified).toEqual([]);
    expect(diagnostics.map((d) => d.message)).toEqual(['Type invariant failed: uint8']);
  });

  test.each([
    ['a static method', 'static m(a, b = a + 1) { return b; }', '@requires b > a'],
    ['a default that reads this', 'm(a, b = this.x + 1) { return b; }', '@requires b > this.x'],
  ])('%s is unsupported', async (_, method, requires) => {
    const source = `export class C {
  constructor() {
    /** @type {uint8} */
    this.x = 255;
  }
  ${tags(...types('uint8', 'uint8'), '@returns {number}', requires, '@ensures result <= 255')}
  ${method}
}
`;
    expect((await check(source, isolated)).verified).toEqual([]);
  });
});

test('the default of a method in TypeScript', async () => {
  const source = `import { type uint8 } from '@verifyscript/core';
export class C {
  /** <<|||@requires a < 255
   *  >>@requires b > a
   *  @ensures result <= 255 */
  m(a: uint8, b: uint8 = a + 1): uint8 {
    return b;
  }
}
`;
  const [wrong, right] = twins(source);
  expect((await check(right, false, '.ts')).verified).toEqual(['C.m']);
  const { verified, diagnostics } = await check(wrong, false, '.ts');
  expect(verified).toEqual([]);
  expect(diagnostics.map((d) => d.message)).toEqual(['Type invariant failed: uint8']);
});
