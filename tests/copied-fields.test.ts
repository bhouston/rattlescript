import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, describe, expect, test } from 'vitest';
import { verify } from '../packages/core/src/verify.js';

// TypeScript accepts `this` as an object with an optional `size`, so `this.options` can lose its size without an error.
const directory = mkdtempSync(join(tmpdir(), 'verifyscript-copied-fields-'));
afterAll(() => rmSync(directory, { force: true, recursive: true }));
let count = 0;
async function check(source: string, ext = 'js') {
  const folder = join(directory, String(++count));
  mkdirSync(folder);
  const file = join(folder, 'm.' + ext);
  writeFileSync(file, source);
  return verify([file]);
}

const number = '/** @type {number} */\n    ';
const view = '/** @type {{ options: { size?: number } }} */\n    const v = this;\n    ';
const wide = view + 'v.options = {};';
const copy = number + 'this.total = this.options.size;';
const source = (store: string, body = copy, { before = '', members = '', claim = 'this.total' } = {}) => `${before}
export class A {
  constructor() {
    /** @type {{ size: number }} */
    this.options = { size: 1 };
    ${store}
    ${body}
  }
  ${members}
  /** @returns {boolean}
   * @ensures result === true */
  claim() { return typeof ${claim} === 'number'; }
}
`;

describe('a copy of a field with a value of another type', () => {
  // Whether each new object has a number there, as `run` finds with Node.
  const cases: [name: string, holds: boolean, source: string][] = [
    ['no other store', true, source('')],
    ['a store that fits', true, source(view + 'v.options = { size: 2 };')],
    ['a direct copy', false, source(wide)],
    ['Object.assign', false, source('Object.assign(this, { options: {} });')],
    ['Reflect.set', false, source("Reflect.set(this, 'options', {});")],
    [
      'a helper with a wider parameter',
      false,
      source('put(this);', copy, {
        before: '/** @param {{ options: { size?: number } }} o */\nfunction put(o) { o.options = {}; }',
      }),
    ],
    ['a constant', false, source(wide, `const o = this.options;\n    ${number}this.total = o.size;`)],
    ['a pattern', false, source(wide, `const { size } = this.options;\n    ${number}this.total = size;`)],
    [
      'a function',
      false,
      source(wide, number + 'this.total = sizeOf(this);', {
        before: '/** @param {A} a @returns {number} */\nfunction sizeOf(a) { return a.options.size; }',
      }),
    ],
    [
      'a method',
      false,
      source(wide, number + 'this.total = this.sizeOf();', {
        members: '/** @returns {number} */\n  sizeOf() { return this.options.size; }',
      }),
    ],
    [
      'a parameter',
      false,
      source(wide, number + 'this.total = 0;\n    this.set(this.options.size);', {
        members: '/** @param {number} n */\n  set(n) { this.total = n; }',
      }),
    ],
    [
      'a copy of a copy',
      false,
      source(wide, `${number}this.middle = this.options.size;\n    ${number}this.total = this.middle;`),
    ],
    [
      'the object itself',
      false,
      source(wide, '/** @type {{ size: number }} */\n    this.copy = this.options;', { claim: 'this.copy.size' }),
    ],
    [
      'a default, which another type passes',
      false,
      source(
        '/** @type {{ options: { size: number | string } }} */\n    const v = this;\n    v.options = { size: "a" };',
        number + 'this.total = this.options.size ?? 3;',
      ),
    ],
    [
      'a copy by Object.assign',
      false,
      source(wide, number + 'this.total = 0;\n    Object.assign(this, { total: this.options.size });'),
    ],
    ['an operator that gives a new number', true, source(wide, number + 'this.total = this.options.size * 2;')],
    [
      'a store of undefined in the copied field',
      false,
      source(
        `${number}this.size = 1;\n    /** @type {{ size?: number }} */\n    const w = this;\n    w.size = undefined;`,
        number + 'this.total = this.size;',
      ),
    ],
    [
      'another member of the object',
      true,
      source(
        "/** @type {{ size: number, tag: string }} */\n    this.named = { size: 1, tag: '' };\n    /** @type {{ named: { size: number, tag?: string } }} */\n    const w = this;\n    w.named = { size: 2 };",
        number + 'this.total = this.named.size;',
      ),
    ],
    [
      'a member of null, which throws',
      true,
      source(
        '',
        `${number}this.total = 1;\n    /** @type {{ options: { size: number } | null }} */\n    const w = this;\n    w.options = null;\n    try { this.total = this.options.size; } catch {}`,
      ),
    ],
    ['a copy of another field', true, source(wide, `${number}this.other = 1;\n    ${number}this.total = this.other;`)],
    ['a copy of itself', true, source(wide, `${number}this.total = 1;\n    this.total = this.total;`)],
  ];
  test.each(cases)('%s', async (_, holds, text) => {
    const { A } = await import(/* @vite-ignore */ 'data:text/javascript,' + encodeURIComponent(text));
    expect(new A().claim()).toBe(holds);
    const { verified, diagnostics } = await check(text);
    const messages = diagnostics.map((d) => d.message).join('\n');
    if (holds) expect(verified, messages).toContain('A.claim');
    else {
      expect(verified).not.toContain('A.claim');
      expect(messages).toMatch(
        /Field (total|copy) is given a value (in line \d+ of m\.js that can have|of) another type/,
      );
    }
  });

  test('in TypeScript, also from an initial value and in a subclass', async () => {
    const typed = (store: string) => `export class A {
  options: { size: number } = { size: 1 };
  constructor() {
    const v: { options: { size?: number } } = this;
    ${store}
  }
  /** @ensures result === 1 */
  one(): number { return 1; }
}
export class B extends A {
  total: number = this.options.size;
  /** @ensures result === true */
  claim(): boolean { return typeof this.total === 'number'; }
}`;
    expect((await check(typed('v.options = { size: 2 };'), 'ts')).verified).toEqual(['A.one', 'B.claim']);
    expect((await check(typed('v.options = {};'), 'ts')).verified).toEqual(['A.one']);
  });
});
