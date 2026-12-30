import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, expect, test } from 'vitest';
import { verify } from '../packages/core/src/verify.js';

// Node can violate every contract under `falseClaims`, and each once verified.
// `trueClaims` are close variants that must keep verifying.
type Case = { name: string; source: string; extra?: Record<string, string>; numericMode?: 'mixed' };

const directory = mkdtempSync(join(tmpdir(), 'verifyscript-object-soundness-'));
afterAll(() => rmSync(directory, { force: true, recursive: true }));
let count = 0;
function check({ source, extra = {}, numericMode }: Case) {
  const folder = join(directory, String(++count));
  mkdirSync(folder);
  const file = join(folder, 'm.js');
  writeFileSync(file, source + '\n');
  for (const [name, text] of Object.entries(extra)) writeFileSync(join(folder, name), text);
  return verify([file], numericMode ? { isolated: true } : { isolated: true, numericMode: 'float64' });
}

const view = (field: string, setup: string, contract: string) => `export class A {
  constructor() {
    this.itemSize = 1;
    ${setup}
  }
  /**
   * @param {number} index
   * @param {number} x
   * ${contract}
   * @ensures result === this
   */
  setX(index, x) {
    this.${field}[index * this.itemSize] = x;
    return this;
  }
}`;
const strided = `@requires stridedFloat64(this.array, this.itemSize, 0, 1, index)
   * @requires completeRow(this.array)
   * @ensures writesRow(this.array, x)`;
const matrix = (setup: string) => `export class M {
  constructor() {
    ${setup}
  }
  /**
   * @param {number} x
   * @requires this.elements.length === 2
   * @ensures Object.is(this.elements[0], x)
   * @ensures result === this
   */
  set(x) {
    this.elements[0] = x;
    return this;
  }
}`;
const single = (setup: string) =>
  matrix(setup).replace('@requires', '@requires float64View(this.elements)\n   * @requires');
const point = (extra = '') => `export class P {
  constructor() {
    this.x = 0;
  }
  ${extra}
  /** @param {number} v */
  set(v) {
    this.x = v;
    return this;
  }
}`;
const caller = (extra: string) => `import { P } from './p.js';
${extra}
export class C {
  /**
   * @param {P} p
   * @param {number} v
   * @ensures result === p
   * @ensures Object.is(p.x, v)
   */
  move(p, v) {
    return p.set(v);
  }
}`;
const lerp = (extra: string, tail = '') => `import { Base } from './base.js';
export class D extends Base {
  /**
   * @param {number} i
   * @requires disjointFloat64(this.input, this.output)
   * @requires this.input.length === 1
   * @requires this.output.length === 1
   * @requires this.stride === 1
   * @ensures Object.is(this.output[0], this.input[0])
   */
  run(i) {
    return this.copy(i);
  }
  ${extra}
}
${tail}`;
const base = {
  'base.js': `export class Base {
  constructor(input, output) {
    this.input = input;
    this.output = output;
    this.stride = 1;
  }
  /** @param {number} i */
  copy(i) {
    const from = this.input, to = this.output, stride = this.stride;
    for (let k = 0; k !== stride; ++k) { to[k] = from[k]; }
    return to;
  }
}`,
};
const count1 = (data: string) => `${data}
export class C {
  constructor() {
    /** @type {Data} */
    this.data = new Data();
  }
  /**
   * @returns {number}
   * @ensures Object.is(result, this.data.count)
   */
  get size() {
    return this.data.count;
  }
}`;
const scratch = (extra: string) => `class V {
  constructor() {
    this.x = 0;
  }
  /** @param {number} x */
  set(x) {
    this.x = x;
    return this;
  }
}
/** @scratch */
const _v = new V();
${extra}
export class C {
  /**
   * @param {V} p
   * @returns {number}
   * @ensures Object.is(p.x, old(p.x))
   */
  f(p) {
    _v.set(5);
    return 1;
  }
}`;
const push = (extra: string) => `${extra}
export class L {
  constructor() {
    this.ranges = [];
  }
  /**
   * @param {number} start
   * @param {number} count
   * @requires writableRanges(this.ranges)
   * @requires this.ranges.length < 4294967295
   * @ensures appendedRange(this.ranges, start, count)
   */
  add(start, count) {
    this.ranges.push({ start, count });
  }
}`;
const every = (patch: string) => `${patch}
${patch && 'p.every = function () { return true; };'}
/**
 * @param {readonly number[]} xs
 * @returns {boolean}
 * @requires xs.length === 1
 * @requires xs[0] === 0
 * @ensures result === false
 */
export function f(xs) {
  return xs.every((v) => v > 1);
}`;
// Multiplying by one changes every value that is not a number.
const field = (setup: string, tail = '') => `export class C {
  constructor(on) {
    ${setup}
  }
  /**
   * @returns {boolean}
   * @ensures result === true
   */
  same() {
    return Object.is(this.value, this.value * 1);
  }
}
${tail}`;
const union = (value: string) => `class A {
  constructor() {
    this.value = ${value};
  }
}
class B {
  constructor() {
    this.value = ${value};
  }
}
export class C {
  /**
   * @param {A|B} p
   * @returns {boolean}
   * @ensures result === true
   */
  same(p) {
    return Object.is(p.value, p.value * 1);
  }
}`;

const falseClaims: (Case & { message: string })[] = [
  {
    name: 'matrix storage created as Float32Array',
    source: matrix('this.elements = new Float32Array(2);'),
    message: 'Field elements holds Float32Array',
  },
  {
    name: 'matrix storage created as Float32Array on one path',
    source: matrix('this.elements = globalThis.big ? [0, 0] : Uint8Array.of(0, 0);'),
    message: 'Field elements holds Uint8Array',
  },
  {
    name: 'Float64Array view over a field created as Float32Array',
    source: single('this.elements = new Float32Array(2);'),
    message: 'Field elements holds Float32Array',
  },
  {
    name: 'Float64Array view over a field declared Float32Array',
    source: single('/** @type {Float32Array} */\n    this.elements = globalThis.make();'),
    message: 'Expected Float64Array fields, but the type of elements is Float32Array',
  },
  {
    name: 'strided store into a Float32Array',
    source: view('array', 'this.array = new Float32Array(9);', strided),
    message: 'Field array holds Float32Array',
  },
  {
    name: 'imported method replaced on its prototype',
    source: caller('P.prototype.set = function () { return this; };'),
    extra: { 'p.js': point() },
    message: 'P.set may be replaced',
  },
  {
    name: 'imported method overridden by a class of the checked file',
    source: caller('export class Q extends P { set() { return this; } }'),
    extra: { 'p.js': point() },
    message: 'P.set is overridden in Q',
  },
  {
    name: 'imported getter redefined',
    source: caller(`Object.defineProperty(P.prototype, 'total', { get() { return 7; } });`)
      .replace('@ensures result === p\n', '@returns {number}\n')
      .replace('Object.is(p.x, v)', 'Object.is(result, p.x)')
      .replace('p.set(v)', 'p.total'),
    extra: { 'p.js': point('get total() { return this.x; }') },
    message: 'P.total may be redefined as an accessor',
  },
  {
    name: 'inherited buffer helper overridden under a quoted name',
    source: lerp(`'copy'() { return this.output; }`),
    extra: base,
    message: 'Base.copy is overridden in D',
  },
  {
    name: 'inherited buffer helper replaced on the derived prototype',
    source: lerp('', 'D.prototype.copy = function () { return this.output; };'),
    extra: base,
    message: 'Base.copy may be replaced',
  },
  {
    name: 'delegated read of a field redefined as an accessor',
    source: count1(
      `class Data { constructor() { this.count = 1; Object.defineProperty(this, 'count', { get: Math.random }); } }`,
    ),
    message: 'Data.count may be redefined as an accessor',
  },
  {
    name: 'delegated read of a field overridden by an accessor',
    source: count1(
      'class Data { constructor() { this.count = 1; } }\nclass Live extends Data { get count() { return Math.random(); } }',
    ),
    message: 'Data.count is overridden in Live',
  },
  {
    name: 'range push through a patched array prototype',
    source: push('const p = [].__proto__;\np.push = function () { return 0; };'),
    message: 'The array method push may be replaced',
  },
  {
    name: 'array callback replaced through an instance',
    numericMode: 'mixed',
    source: every('const p = [].__proto__;'),
    message: 'The method every may be replaced',
  },
  {
    name: 'protected input that a strided store writes',
    source: view('array', 'this.array = new Float64Array(9);', strided + '\n   * @preserves this.array'),
    message: 'Float64Array contracts do not support @preserves',
  },
  ...[
    'export const leak = () => _v;',
    'export class Keep { constructor() { this.v = _v; } }',
    'export function leak() { const a = _v; return a; }',
    'export function leak(on) { return on ? _v : undefined; }',
    'export function leak() { return [_v]; }',
    'export function leak() { return { _v }; }',
  ].map((leak) => ({
    name: 'scratch object leaked by ' + leak,
    source: scratch(leak),
    message: 'Scratch objects cannot escape',
  })),
  ...[
    'this.value = on > 0;',
    'this.value = !on;',
    'this.value = typeof on;',
    `this.value = on ? 1 : 'a';`,
    `this.value = this.other = 'a';`,
    `this['value'] = 'a';`,
    `(this).value = 'a';`,
  ].map((setup) => ({
    name: 'undeclared field that is not a number: ' + setup,
    source: field(setup),
    message: 'which is not a number',
  })),
  {
    name: 'undeclared field set only on the prototype',
    source: field('this.other = 0;', 'C.prototype.value = true;'),
    message: 'Field value holds true',
  },
  { name: 'field of a union parameter', source: union(`'a'`), message: `Field value holds 'a'` },
];

test.each(falseClaims)('rejects $name', async (item) => {
  const { verified, diagnostics } = await check(item);
  expect(verified).toEqual([]);
  expect(diagnostics[0]?.message).toContain(item.message);
});

const trueClaims: Case[] = [
  { name: 'matrix storage created as an array', source: matrix('this.elements = [0, 0];') },
  { name: 'matrix storage given by an untyped parameter', source: matrix('this.elements = globalThis.make();') },
  { name: 'Float64Array view', source: single('this.elements = new Float64Array(2);') },
  { name: 'strided store', source: view('array', 'this.array = new Float64Array(9);', strided) },
  { name: 'imported method', source: caller(''), extra: { 'p.js': point() } },
  {
    name: 'imported method next to an unrelated field of the same name',
    source: caller('export class Other { constructor() { this.set = 1; } }'),
    extra: { 'p.js': point() },
  },
  { name: 'array callback', numericMode: 'mixed', source: every('') },
  { name: 'range push', source: push('export const copy = (list) => Array.prototype.slice.call(list);') },
  { name: 'inherited buffer helper', source: lerp(''), extra: base },
  { name: 'delegated read', source: count1('class Data { constructor() { this.count = 1; } }') },
  { name: 'private scratch object', source: scratch('export function f() { const a = _v; return a.x; }') },
  { name: 'field of a union parameter', source: union('1') },
];

test.each(trueClaims)('still verifies $name', async (item) => {
  const { verified, diagnostics } = await check(item);
  expect(diagnostics).toEqual([]);
  expect(verified).toHaveLength(1);
});
