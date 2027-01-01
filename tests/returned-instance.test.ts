import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, expect, test } from 'vitest';
import { verify } from '../packages/core/src/verify.js';

const root = mkdtempSync(join(tmpdir(), 'verifyscript-returned-instance-'));
afterAll(() => rmSync(root, { recursive: true, force: true }));
let id = 0;

async function check(code: string, isolated: boolean) {
  const file = join(root, `${++id}.js`);
  writeFileSync(file, code);
  const { verified, diagnostics } = await verify([file], { isolated });
  return { verified: verified.toSorted(), messages: diagnostics.map((d) => d.message) };
}

const guard = 'if (x instanceof Pair) return x;';
const pair = (start: string, members = '', after = '') => `export class Pair {
  /**
   * @param {number | Pair} x
   * @param {number} [y]
   */
  constructor(x, y) {
    ${start}
    /** @type {number} */
    this.x = x;
    /** @type {number} */
    this.y = y ?? 0;
  }
  /** @returns {number} @ensures Object.is(result, this.x) */
  first() { return this.x; }
  ${members}
}
${after}`;

test.each([
  guard,
  'if (x instanceof Pair) { return x; }',
  'y ??= 1;\n    if (x instanceof Pair) { return x; }',
  'if (x === 0) return;\n    if (x instanceof Pair) return x;',
])('checks the methods of a class whose constructor returns a given instance: %s', async (start) => {
  const other =
    '/** @param {Pair} p @returns {number} @ensures Object.is(result, p.y) */\nexport function second(p) { return p.y; }\n';
  for (const isolated of [false, true]) {
    const { verified, messages } = await check(pair(start, '', other), isolated);
    // A plain return leaves an object without a value in its fields.
    if (start.includes('return;')) expect(verified).toEqual([]);
    else expect({ verified, messages }).toEqual({ verified: ['Pair.first', 'second'], messages: [] });
  }
});

// The object can be anything, the parameter can still be an instance, or other code can keep the unfinished object.
test.each([
  ['another class', 'if (x instanceof Date) return x;'],
  ['no test', 'if (y) return x;'],
  ['the opposite test', 'if (!(x instanceof Pair)) return x;'],
  ['a wider test', 'if (x instanceof Pair || y) return x;'],
  ['the other branch', 'if (x instanceof Pair) {} else return x;'],
  ['a test that can be skipped', 'if (y) {} else if (x instanceof Pair) return x;'],
  ['a condition inside', 'if (x instanceof Pair) { if (y) return x; }'],
  ['another value', 'if (x instanceof Pair) return y;'],
  ['an object', 'if (x instanceof Pair) return { first: () => 1 };'],
  ['a new value of the parameter', 'if (x instanceof Pair) { x = {}; return x; }'],
  ['a later new value', `${guard} x = 'a';`],
  ['another variable of the same name', 'if (x instanceof Pair) { const x = {}; return x; }'],
  ['another class of the same name', `${guard}\n    { class Pair {} if (x instanceof Pair) return x; }`],
  ['an object that is kept before', `keep(this); ${guard}`],
  ['an object that a field keeps', guard, 'k = keep(this);'],
  ['its own instanceof', guard, 'static [Symbol.hasInstance]() { return true; }'],
])('rejects a class whose constructor returns a value with %s', async (_, start, members = '') => {
  for (const isolated of [false, true]) {
    const code = 'const all = [];\nfunction keep(o) { all.push(o); }\n' + pair(start, members);
    expect((await check(code, isolated)).verified).toEqual([]);
  }
});

test.each([
  ['a base class', '', '', `class Base { static [Symbol.hasInstance]() { return true; } }\n`],
  ['a static field', 'static q = Object.defineProperty(this, Symbol.hasInstance, { value: () => true });', '', ''],
  ['an alias', '', 'const A = Pair;\nObject.defineProperty(A, Symbol.hasInstance, { value: () => true });', ''],
])('rejects such a class if %s changes instanceof', async (_, members, after, before) => {
  const user = `/** @param {Pair} p @returns {boolean} @ensures result === true */
export function number(p) { return typeof p.x === 'number'; }
`;
  let code = before + pair(guard, members, user + after);
  if (before) code = code.replace('class Pair {', 'class Pair extends Base {').replace(guard, `${guard}\n    super();`);
  for (const isolated of [false, true]) {
    const { verified, messages } = await check(code, isolated);
    expect(verified).toEqual([]);
    expect(messages).toContainEqual(expect.stringContaining('mentions Symbol.hasInstance'));
  }
  // The same code under another name changes nothing.
  const { verified } = await check(code.replaceAll('hasInstance', 'toStringTag'), false);
  expect(verified).toContain('Pair.first');
});

test('an object from such a constructor can be one that other code has', async () => {
  const members = `/** @param {Pair} o @returns {number} @ensures Object.is(result, old(o.x)) */
  copy(o) { const p = new Pair(o); p.x = 1; return o.x; }
  /** @param {Pair} o @returns {number} @ensures Object.is(result, old(o.x)) */
  other(o) { const p = new this.constructor(o); p.x = 1; return o.x; }
  /** @param {Pair} o @returns {number} @ensures Object.is(result, old(o.x)) */
  store(o) { this.x = 1; return o.x; }`;
  const after = `export class Two {
  constructor() {
    this.a = new Pair(1);
    this.b = new Pair(this.a);
  }
  /** @returns {number} @ensures Object.is(result, old(this.a.x)) */
  read() { this.b.x = 7; return this.a.x; }
}
/** @param {Pair} o @returns {number} @ensures Object.is(result, old(o.x)) */
export function copy(o) { const p = new Pair(o); p.x = 1; return o.x; }
`;
  for (const isolated of [false, true]) {
    const { verified, messages } = await check(pair(guard, members, after), isolated);
    expect(verified).toEqual(['Pair.first']);
    if (isolated)
      expect(messages).toContainEqual(expect.stringContaining('so new Pair(...) is unsupported in checked code'));
  }
});

test('an instance of a subclass may be one of the base class', async () => {
  const child = `export class Child extends Pair {
  constructor() { super(1); /** @type {number} */ this.z = 1; }
  /** @returns {number} @ensures Object.is(result, this.z) */
  own() { return this.z; }
}
`;
  for (const isolated of [false, true]) {
    const { verified, messages } = await check(pair(guard, '', child), isolated);
    expect(verified).not.toContain('Child.own');
    expect(messages).toContain(
      'The constructor of Pair can return another object, so an instance of Child may not be one',
    );
  }
});

test('an omitted constructor argument can only be stored unobserved', async () => {
  const code = `export class Curve {
    /** @param {float64} size */
    constructor(size) {
      this.size = size;
      this.count = 0;
    }
    /** @return {Curve}
     * @ensures result.count === 0 */
    clone() { return new this.constructor(); }
  }`;
  expect(await check(code, true)).toEqual({ verified: ['Curve.clone'], messages: [] });
  expect((await check(code.replace('count === 0', 'count === 1'), true)).messages).toEqual(['Postcondition failed']);
  expect((await check(code.replace('result.count === 0', 'typeof result.size === "number"'), true)).verified).toEqual(
    [],
  );
  expect((await check(code.replace('this.count = 0', 'this.count = size'), true)).messages).toEqual([
    expect.stringContaining('constructor argument was omitted'),
  ]);
  const reader =
    code.slice(0, code.lastIndexOf('}')) +
    `
    /** @return {float64} @ensures Object.is(result, this.size) */
    read() { return this.size; }
  }`;
  expect((await check(reader, true)).verified).not.toContain('Curve.read');
  expect((await check(code.replace('this.count = 0', 'this.count = size + 1'), true)).verified).toEqual([]);
});

test('a derived constructor may add an unobserved field after super', async () => {
  const source = `export class Item {
    constructor() { this.size = 0; }
    /** @param {Item} source
     * @return {Item}
     * @ensures Object.is(this.size, source.size)
     * @ensures result === this */
    copy(source) { this.size = source.size; return this; }
    /** @return {Item}
     * @ensures Object.is(result.size, this.size) */
    clone() { return new this.constructor().copy(this); }
  }
  export class Big extends Item {
    /** @param {float64} scale */
    constructor(scale) { super(); this.scale = scale; }
  }`;
  expect(await check(source, true)).toEqual({ verified: ['Item.clone', 'Item.copy'], messages: [] });
  expect((await check(source.replace('Object.is(result.size', '!Object.is(result.size'), true)).messages).toEqual([
    'Postcondition failed',
  ]);
  for (const bad of ['this.size = scale;', 'this.scale = run();', 'return {};', 'this.__proto__ = scale;'])
    expect((await check(source.replace('this.scale = scale;', bad), true)).verified).not.toContain('Item.clone');
});

test('a constructor can return a fresh instance of its own class', async () => {
  const duration = `export class Duration {
   /** @param {number} input
    * @param {boolean} negate */
   constructor(input, negate) {
     /** @type {number} */
     this.ms = input;
     if (negate) { return new Duration(-input, false); }
   }
   /** @returns {number}
    * @ensures Object.is(result, this.ms) */
   valueOf() { return this.ms; }
 }`;
  const make = `/** @param {number} input
  * @returns {Duration}
  * @ensures Object.is(result.ms, input) */
 export const make = input => new Duration(input, false);`;
  const both = duration + '\n' + make;
  expect(await check(both, false)).toEqual({ verified: ['Duration.valueOf', 'make'], messages: [] });
  expect((await check(both.replace('Object.is(result.ms', '!Object.is(result.ms'), false)).messages).toEqual([
    'Postcondition failed',
  ]);
  expect(
    (await check(both.replace('Object.is(result, this.ms)', '!Object.is(result, this.ms)'), false)).messages,
  ).toEqual(['Postcondition failed']);
  const standalone = duration.slice(0, duration.indexOf('/** @returns')) + '}\n' + make;
  expect(await check(standalone, false)).toEqual({ verified: ['make'], messages: [] });
  for (const replacement of ['{}', 'new Duration(-input, true)', 'new Other(-input,false)'])
    expect((await check(both.replace('new Duration(-input, false)', replacement), false)).verified).toEqual([]);
  expect(
    (await check(both.replace('new Duration(input, false)', 'new Duration(input, true)'), false)).verified,
  ).not.toContain('make');
});
