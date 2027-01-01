import { expect, test } from 'vitest';
import { checker } from './adversarial-helpers.js';
import { expectProofPair } from './proof-pair.js';

const check = checker('verifyscript-isolated-record-writes-');
const run = async (source: string) => {
  const { verified, diagnostics } = await check(source);
  return { verified, messages: diagnostics.map((d) => d.message) };
};
const failed = 'Postcondition failed';

test('an isolated function changes a parameter with an inline object type (#1630)', async () => {
  const reset = (body: string) => `/**
   * @param {{x: number}} p
   * @returns {void}
   * @ensures p.x === 0
   */
  export function reset(p) { ${body} }`;
  expect(await run(reset('p.x = 0;'))).toEqual({ verified: ['reset'], messages: [] });
  expect(await run(reset('p.x = 1;'))).toEqual({ verified: [], messages: [failed] });
});

test('two parameters can be one object, also in a field (#1630)', async () => {
  const source = (requires: string) => `/**
   * @param {{x: number}} a
   * @param {{x: number, name: string}} b
   * ${requires}
   * @ensures Object.is(b.x, old(b.x)) && b.name === 'b'
   */
  export function plain(a, b) { b.name = 'b'; a.x = 1; }
  /**
   * @param {{at: {x: number}}} a
   * @param {{at: {x: number}}} b
   * ${requires.replaceAll(/\b([ab])\b/g, '$1.at')}
   * @ensures Object.is(b.at.x, old(b.at.x))
   */
  export function nested(a, b) { a.at.x = 1; }`;
  expect(await run(source('@requires !Object.is(a, b)'))).toEqual({ verified: ['plain', 'nested'], messages: [] });
  expect(await run(source(''))).toEqual({ verified: [], messages: [failed, failed] });
});

test('a call changes the object of the caller between two reads (#1630)', async () => {
  const source = (body: string) => `/**
   * @param {{x: number}} p
   * @returns {void}
   * @ensures p.x === 0
   */
  export function reset(p) { p.x = 0; }
  /**
   * @param {{x: number}} p
   * @returns {number}
   * @requires p.x === 2
   * @ensures result === 2
   */
  export function take(p) { ${body} }`;
  expect(await run(source('const x = p.x; reset(p); return x;'))).toEqual({
    verified: ['reset', 'take'],
    messages: [],
  });
  expect(await run(source('reset(p); return p.x;'))).toEqual({ verified: ['reset'], messages: [failed] });
});

test('a record made in place is distinct from an unrelated instance with a narrower field (#3040)', async () => {
  const source = `export class Items {
    constructor() {
      /** @type {NonNegativeInteger} */
      this.count = 0;
    }
  }
  /** @typedef {Object} Limits
   * @property {float64} start
   * @property {float64} count */
  export class Range {
    constructor() {
      /** @type {Limits} */
      this.limits = { start: 0, count: Infinity };
    }
    /** @param {float64} count
     * @ensures target: Object.is(this.limits.count, count) */
    setCount(count) { this.limits.count = count; }
  }`;
  expect(await run(source)).toEqual({ verified: ['Range.setCount'], messages: [] });
  const bad = await check(source.replace('target: Object.is', 'target: !Object.is'));
  expect(bad.diagnostics).toMatchObject([
    { line: 16, clause: 'target', message: 'Postcondition failed', counterexample: expect.any(Object) },
  ]);
  for (const store of ['this.limits = other;', 'this[key] = other;', 'Object.assign(this, { limits: other });']) {
    const alias = source.replace(
      '    /** @param',
      `    replace(other, key) { ${store} }
    /** @param`,
    );
    expect((await run(alias)).messages).toContainEqual(
      expect.stringContaining('which can break the type NonNegativeInteger'),
    );
  }
});

test('a write cannot break the invariant of a class (#1630)', async () => {
  const box = `/** @invariant this.x >= 0 && this.half >= 0 */
  export class Box {
    constructor() { this.x = 0; this.w = 0; this.z = 0; }
    get half() { return this.w / 2; }
    /** @returns {number}
     * @ensures result >= 0 */
    get() { return this.x; }
  }`;
  const write = (key: string, body = `p.${key} = -1;`) => `${box}
  /**
   * @param {{${key}: number}} p
   * @returns {void}
   * @ensures p.${key} === -1
   */
  export function write(p) { ${body} }`;
  expect(await run(write('z'))).toEqual({ verified: expect.arrayContaining(['Box.get', 'write']), messages: [] });
  for (const wrong of [write('x'), write('w'), write('x', "const q = p; q['x'] = -1;")])
    expect(await run(wrong)).toEqual({
      verified: ['Box.get'],
      messages: [expect.stringContaining('is changed here, which can break the @invariant of Box')],
    });
  const push = `${box}
  /**
   * @param {number[]} xs
   * @returns {void}
   * @ensures xs.length > 0
   */
  export function push(xs) { xs.push(1); }`;
  expect((await run(push)).verified).toEqual(['Box.get']);
});

test('a parameter with an inline type beside one with a class (#1630)', async () => {
  const add = (requires: string) => `export class Point {
    constructor() { this.x = 0; }
  }
  /**
   * @param {Point} p
   * @param {{x: number}} v
   * ${requires}
   * @ensures Object.is(p.x, old(p.x) + v.x)
   */
  export function add(p, v) { p.x += v.x; }`;
  expect(await run(add('@requires p !== v'))).toEqual({ verified: ['add'], messages: [] });
  expect(await run(add(''))).toEqual({ verified: [], messages: [failed] });
  const spoil = add('')
    .replace('export class', '/** @invariant this.x >= 0 */ export class')
    .replace('@ensures Object.is(p.x, old(p.x) + v.x)', '@ensures v.x === -1')
    .replace('p.x += v.x;', 'v.x = -1;');
  expect((await run(spoil)).verified).toEqual([]);
});

test('a recursive function changes its parameter (#1877)', async () => {
  const reset = (ensures: string, next = 'n - 1') => `/**
   * @param {{ x: number }} p
   * @param {int} n
   * @returns {void}
   * @requires 0 <= n && n <= 10
   * @ensures ${ensures}
   * @decreases n
   */
  export function reset(p, n) { if (n > 0) reset(p, ${next}); p.x = 0; }`;
  expect(await run(reset('p.x === 0'))).toEqual({ verified: ['reset'], messages: [] });
  expect(await run(reset('p.x === 1'))).toEqual({ verified: [], messages: [failed] });
  expect(await run(reset('p.x === 0', 'n'))).toEqual({
    verified: [],
    messages: ['Recursive call did not strictly decrease'],
  });
});

test('a write cannot break the type of a class field (#1918)', async () => {
  const box = (type: string, value: string) => `export class Box {
    constructor() {
      ${type && `/** @type {${type}} */`}
      this.x = ${value};
    }
    /** @returns {boolean}
     * @ensures result === true */
    get() { return true; }
  }`;
  const write = (type: string, body: string, name = 'write') => `
  /**
   * @param {${type}} p
   * @returns {void}
   * @ensures true
   */
  export function ${name}(p) { ${body} }`;
  const breaks = [expect.stringContaining('is changed here, which can break the type')];
  for (const [declared, value, type, body] of [
    ['uint8', '0', '{x: number}', 'p.x = 300;'],
    ['uint8', '0', '{x: number}', 'p.x += 1;'],
    ['uint8', '0', '{x: number}', "const q = p; q['x'] = -1;"],
    ['int', '0', '{x: number}', 'p.x = 0.5;'],
    ['number', '0', '{x: number|null}', 'p.x = null;'],
    ['number', '0', '{x?: number}', 'p.x = undefined;'],
    ['', '0', '{x: number|null}', 'p.x = null;'],
    ["('a'|'b')", "'a'", '{x: string}', "p.x = 'c';"],
    ['{x: uint8}', '{ x: 0 }', '{x: number}', 'p.x = 300;'],
  ] as const) {
    const { verified, messages } = await run(box(declared, value) + write(type, body));
    expect([declared, body, messages.filter((m) => m.includes('is changed here'))]).toEqual([declared, body, breaks]);
    expect(verified).not.toContain('write');
  }
  for (const [declared, value, type, body] of [
    ['uint8', '0', '{x: number}', 'p.x = 255;'],
    ['uint8', '0', '{x: uint8}', 'p.x = 1;'],
    ['int', '0', '{x: uint8}', 'p.x = p.x;'],
    ['number', '0', '{x: number}', 'p.x += 0.5;'],
    ['number|null', '0', '{x: number|null}', 'p.x = null;'],
    ['', '0', '{x: number}', 'p.x = 0.5;'],
    ["('a'|'b')", "'a'", '{x: string}', "p.x = 'b';"],
    ["('a'|'b')", "'a'", '{x: number}', 'p.x = 300;'],
    ['uint8', '0', '{y: number}', 'p.y = 300;'],
  ] as const)
    expect([declared, body, await run(box(declared, value) + write(type, body))]).toEqual([
      declared,
      body,
      { verified: expect.arrayContaining(['write']), messages: [] },
    ]);
  // The parameter then has to keep the range itself.
  expect((await run(box('uint8', '0') + write('{x: uint8}', 'p.x = 300;'))).verified).not.toContain('write');
  const named = '\n/** @typedef {{x: number}} P */' + write('P', 'p.x = 300;');
  expect((await run(box('uint8', '0') + named)).verified).not.toContain('write');
  expect((await run(box('number', '0') + named)).verified).toContain('write');
});

test('a method and a helper cannot break the type of a class field either (#1918)', async () => {
  const source = (type: string, value: string) => `export class Box {
    constructor() {
      /** @type {uint8} */
      this.x = 0;
      /** @type {{x: ${type}}} */
      this.at = { x: 0 };
    }
    /**
     * @param {{x: ${type}}} p
     * @returns {void}
     * @ensures p.x === ${value}
     */
    put(p) { p.x = ${value}; }
    /**
     * @returns {void}
     * @ensures this.at.x === ${value}
     */
    inner() { this.at.x = ${value}; }
  }`;
  expect(await run(source('number', '300'))).toEqual({
    verified: [],
    messages: Array(2).fill(expect.stringContaining('which can break the type uint8 that Box gives x')),
  });
  expect(await run(source('number', '30'))).toEqual({ verified: ['Box.put', 'Box.inner'], messages: [] });
});

test('an array of class instances keeps the types of their fields (#1918)', async () => {
  const source = (type: string) => `export class Spot {
    constructor() {
      /** @type {number} */
      this.x = 1;
    }
  }
  export class User {
    /**
     * @param {Spot[]} spots
     * @returns {number}
     * @requires spots.length > 0
     * @ensures typeof result === 'number'
     */
    first(spots) { return spots[0].x; }
  }
  /**
   * @param {{x: ${type}}} p
   * @returns {void}
   * @ensures p.x === 2
   */
  export function set(p) { p.x = 2; }
  /**
   * @param {{x: ${type}}} p
   * @returns {void}
   * @requires p.x === ${type === 'number' ? '3' : 'null'}
   * @ensures p.x === ${type === 'number' ? '3' : 'null'}
   */
  export function same(p) { p.x = ${type === 'number' ? '3' : 'null'}; }`;
  expect((await run(source('number'))).verified).toEqual(expect.arrayContaining(['set', 'same']));
  expect(await run(source('number|null'))).toEqual({
    verified: expect.not.arrayContaining(['same']),
    messages: expect.arrayContaining([expect.stringContaining('p.x is changed here, which can break the type')]),
  });
});

test('a swap through a matching TypeScript interface keeps the field type (#3114)', async () => {
  const report = await check(
    `export interface XY { x: number }
     export class Point implements XY {
       x: number = 0;
       /** @ensures Object.is(that.x, old(this.x)) && Object.is(this.x, old(that.x)) */
       swap(that: XY) {
         const x = this.x;
         this.x = that.x;
         that.x = x;
       }
     }`,
    { numericMode: 'float64' },
    'ts',
  );
  expect(report.diagnostics).toEqual([]);
  expect(report.verified).toContain('Point.swap');
});

test('an optional interface member still permits a write that breaks a class field (#3114)', async () => {
  const report = await check(
    `export interface XY { x?: number }
     export class Point {
       x: number = 0;
       /** @ensures true */
       clear(that: XY) { that.x = undefined; }
     }`,
    { numericMode: 'float64' },
    'ts',
  );
  expect(report.diagnostics.map((d) => d.message)).toContainEqual(expect.stringContaining('can break the type number'));
});

test('a method writes an optional field of its record without changing the receiver count (#2800)', async () => {
  await expectProofPair({
    source: `type Branch = { head?: string }
    export class Parser {
      private count = 0;
      readonly branch: Branch = {};
      /** @ensures target: Object.is(this.count, old(this.count)) */
      setHead(head: string): void { this.branch.head = head; }
    }`,
    name: 'Parser.setHead',
    property: 'Object.is(this.count, old(this.count))',
    replacement: '!Object.is(this.count, old(this.count))',
    witness: {},
  });
});

test('a method stores every number, including NaN, into an optional field of a parameter (#2877)', async () => {
  await expectProofPair({
    source: `interface Flags { era?: number }
    export class EraParser {
      /** @ensures target: Object.is(flags.era, value) */
      set(flags: Flags, value: number): void { flags.era = value; }
    }`,
    name: 'EraParser.set',
    property: 'Object.is(flags.era, value)',
    replacement: 'flags.era === value',
    witness: { value: 'NaN' },
  });
});
