import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, expect, test } from 'vitest';
import { verify } from '../packages/core/src/verify.js';

const root = mkdtempSync(join(tmpdir(), 'verifyscript-object-functions-'));
afterAll(() => rmSync(root, { recursive: true, force: true }));
const point = `export class Point {
  constructor() {
    /** @type {number} */
    this.x = 0;
  }
}
export const LIMIT = 4;
export function clampX(x) { return Math.min(x, LIMIT); }`;
async function check(source: string, dependency = point, float64 = true) {
  const dir = mkdtempSync(join(root, 'src'));
  writeFileSync(join(dir, 'point.js'), dependency);
  const file = join(dir, 'use.js');
  writeFileSync(file, source);
  const { verified, diagnostics } = await verify([file], {
    isolated: true,
    numericMode: float64 ? 'float64' : 'safe-integer',
  });
  return { verified, messages: diagnostics.map((d) => d.message) };
}
const source = `/** @import { Point } from './point.js' */
import { clampX } from './point.js';
/** @ensures Object.is(result, p.x)
 * @param {Point} p
 * @returns {number} */
export function getX(p) { return p.x; }
/** @ensures result <= 4 || Object.is(result, NaN)
 * @param {number} x
 * @returns {number} */
export function near(x) { return clampX(x); }`;
test('a class imported in JSDoc and a numeric helper from the same module', async () => {
  expect(await check(source)).toEqual({ verified: ['getX', 'near'], messages: [] });
});

test('ordinary imports, local class fields, and incorrect values', async () => {
  const imported = source.replace("/** @import { Point } from './point.js' */", "import { Point } from './point.js';");
  expect(await check(imported)).toEqual({ verified: ['getX', 'near'], messages: [] });
  expect(await check(imported.replace('return p.x;', 'return 0;'), point.replace('Math.min', 'Math.max'))).toEqual({
    verified: [],
    messages: ['Postcondition failed', 'Postcondition failed'],
  });
  const local = `class Box {
    constructor() {
      /** @type {boolean} */
      this.ready = false;
    }
  }
  /** @param {Box} box
   * @return {boolean}
   * @ensures result === box.ready */
  function isReady(box) { return box.ready; }`;
  expect(await check(local)).toEqual({ verified: ['isReady'], messages: [] });
  expect((await check(local.replace('return box.ready;', 'return !box.ready;'))).messages).toContain(
    'Postcondition failed',
  );
});

test('a function calling another isolated function uses the same proof path', async () => {
  const caller =
    source +
    `
  /** @param {number} x
   * @returns {number}
   * @ensures result <= 4 || Object.is(result, NaN) */
  export function limit(x){ return near(x); }
  /** @param {number} x
   * @returns {number}
   * @ensures result <= 4 || Object.is(result, NaN) */
  export function outer(x){ return limit(x); }
  /** @param {number} clampX
   * @ensures Object.is(result, clampX) */
  export function id(clampX){return clampX;}`;
  const result = await check(caller);
  expect(result.messages).toEqual([]);
  expect(result.verified.toSorted()).toEqual(['getX', 'id', 'limit', 'near', 'outer']);
  expect((await check(caller.replace('return near(x);', 'return near(x) + 1;'))).verified.toSorted()).toEqual([
    'getX',
    'id',
    'near',
  ]);
});

test('a result can be an argument, and two arguments can be the same object', async () => {
  const alias = `import { Point } from './point.js';
    /** @param {Point} a
     * @param {Point} b
     * @returns {Point}
     * @requires a !== b
     * @ensures result === b
     * @ensures Object.is(a.x, old(b.x))
     * @ensures b.x === 1 */
    export function copy(a,b){a.x=b.x;b.x=1;return b;}`;
  expect(await check(alias)).toEqual({ verified: ['copy'], messages: [] });
  expect((await check(alias.replace('@requires a !== b', ''))).messages).toContain('Postcondition failed');
  expect((await check(alias.replace('return b;', 'return a;'))).messages).toContain('Postcondition failed');
});

test('projection matrices preserve other entries and branch on the projection kind', async () => {
  const matrix = `export class Matrix4 {
    constructor(){ this.elements = []; }
  }`;
  const frame = Array.from({ length: 16 }, (_, i) => i)
    .filter((i) => i !== 10 && i !== 14)
    .map((i) => `@ensures Object.is(m.elements[${i}],old(m.elements[${i}]))`)
    .join('\n    * ');
  const projection = `import {Matrix4} from './point.js';
    /** @param {Matrix4} m
     * @requires m.elements.length === 16
     * ${frame}
     * @ensures Object.is(m.elements[10], old(m.elements[11]) === -1 ? -old(m.elements[10]) - 1 : -old(m.elements[10]))
     * @ensures Object.is(m.elements[14], old(m.elements[11]) === -1 ? -old(m.elements[14]) : 1 - old(m.elements[14])) */
    export function reverse(m) {
      const e = m.elements;
      if (e[11] === -1) {
        e[10] = -e[10] - 1;
        e[14] = -e[14];
      } else {
        e[10] = -e[10];
        e[14] = 1 - e[14];
      }
    }`;
  expect(await check(projection, matrix)).toEqual({ verified: ['reverse'], messages: [] });
  for (const bad of [
    projection.replace('e[10] = -e[10]', 'e[10] = -e[14]'),
    projection.replace('const e = m.elements;', 'const e = m.elements; e[0] = 1;'),
  ])
    expect((await check(bad, matrix)).messages).toContain('Postcondition failed');
});

test('ordinary integer and float64 parameters have the same behavior as in methods', async () => {
  const read = `import { Point } from './point.js';
    /** @param {Point} p
     * @returns {number}
     * @ensures Object.is(result, p.x + 1) */
    function next(p) { return p.x + 1; }`;
  expect(await check(read)).toEqual({ verified: ['next'], messages: [] });
  const integer = read.replace('Object.is(result, p.x + 1)', 'result === p.x + 1');
  expect((await check(integer, point, false)).verified).toEqual([]);
  const bounded = integer.replace('@returns', '@requires p.x < 100\n * @returns');
  expect(await check(bounded, point, false)).toEqual({ verified: ['next'], messages: [] });
});

test('checks class invariants and runs imported methods', async () => {
  const cls = `/** @invariant this.x >= 0 */
  export class Point {
    constructor() { this.x = 0; }
    clear() { this.x = 0; }
  }`;
  const clear = `import {Point} from './point.js';
    /** @param {Point} p
     * @ensures old(p.x) >= 0 */
    export function reset(p) { p.clear(); }`;
  expect(await check(clear, cls)).toEqual({ verified: ['reset'], messages: [] });
  expect((await check(clear, cls.replace('clear() { this.x = 0;', 'clear() { this.x = -1;'))).verified).toEqual([]);
  expect((await check(clear, cls + ' Point.prototype.clear = function(){};')).verified).toEqual([]);
  expect((await check(clear, cls + ' class Other extends Point {clear(){}}')).verified).toEqual([]);
});

test('the helper must run the body of a stable synchronous declaration', async () => {
  for (const helper of [
    'export function clampX(x){return Math.max(x,4);}',
    'export async function clampX(x){return 1;}',
    'export function* clampX(x){return 1;}',
    'export const clampX = x => 1;',
    'export function clampX(x){return 1;} clampX = n => 10;',
    'export function clampX(x){return clampX(x);}',
    '/** @trusted */\nexport function clampX(x){return 1;}',
    'export function clampX(x){return 1;}\nexport function clampX(x){return 10;}',
  ]) {
    const result = await check(source, point.slice(0, point.indexOf('export function')) + helper);
    expect(result.verified, helper).not.toContain('near');
  }
});

test('a helper parameter without a type must receive a number', async () => {
  const text = source.replace('return clampX(x);', 'return clampX("0");');
  expect((await check(text)).verified).not.toContain('near');
  expect((await check(source.replace('function near(x)', 'async function near(x)'))).verified).not.toContain('near');
});

test('a normalized projection uses the correct column and leaves the other entries untouched', async () => {
  const matrix = `export class Matrix4 {
    constructor(){ this.elements = []; }
  }`;
  const rows = Array.from({ length: 16 }, (_, i) => i);
  const contract = rows
    .map(
      (i) =>
        `@ensures Object.is(m.elements[${i}],${i % 4 === 2 ? `(old(m.elements[${i}]) + old(m.elements[${i + 1}])) * 0.5` : `old(m.elements[${i}])`})`,
    )
    .join('\n    * ');
  const normalize = `import {Matrix4} from './point.js';
    /** @param {Matrix4} m
     * @requires m.elements.length === 16
     * ${contract} */
    export function normalize(m) {
      const e = m.elements;
      ${rows
        .filter((i) => i % 4 === 2)
        .map((i) => `e[${i}] = (e[${i}] + e[${i + 1}]) * 0.5;`)
        .join('\n')}
    }`;
  expect(await check(normalize, matrix)).toEqual({ verified: ['normalize'], messages: [] });
  expect((await check(normalize.replace('e[11]', 'e[15]'), matrix)).messages).toContain('Postcondition failed');
  expect((await check(normalize.replace('length === 16', 'length === 15'), matrix)).verified).toEqual([]);
});

test('shadowed helpers and missing classes cannot acquire the meaning of a top-level binding', async () => {
  for (const wrong of [
    'function clampX(x) { return 99; } return clampX(x);',
    'const clampX = x => 99; return clampX(x);',
    'return 99;',
  ]) {
    const bad = source.replace('return clampX(x);', wrong);
    expect((await check(bad)).verified).not.toContain('near');
  }
  expect((await check(source, point.replace('class Point', 'class Other'))).verified).not.toContain('getX');
});

test('a local class can provide an accessor and a new result', async () => {
  const body = `class Box {
    constructor() { this.n = 0; }
    get value() { return this.n; }
  }
  /** @param {Box} b
   * @returns {Box}
   * @ensures result !== b
   * @ensures Object.is(result.value, b.value) */
  function copy(b) { const out = new Box(); out.n = b.n; return out; }`;
  expect(await check(body)).toEqual({ verified: ['copy'], messages: [] });
  expect((await check(body.replace('return out;', 'return b;'))).messages).toContain('Postcondition failed');
});

test('an imported helper precondition is an obligation of the caller', async () => {
  const constrained = point.replace(
    'export function clampX',
    `/** @param {number} x
   * @requires x >= 0
   * @returns {number} */
  export function clampX`,
  );
  const consumer = source
    .replace('import { clampX }', 'import { clampX as cap }')
    .replace('return clampX(x);', 'return cap(x);');
  expect((await check(consumer, constrained)).messages.join()).toContain('Precondition');
  const guarded = consumer.replace('@param {number} x', '@param {number} x\n * @requires x >= 0');
  expect(await check(guarded, constrained)).toEqual({ verified: ['getX', 'near'], messages: [] });
});

test('one function reads an imported class and calls an imported helper', async () => {
  const both = `/** @import { Point } from './point.js' */
  import { clampX } from './point.js';
  /** @param {Point} p
   * @returns {number}
   * @ensures Object.is(result, Math.min(p.x, 4)) */
  export function readX(p) { return clampX(p.x); }`;
  expect(await check(both)).toEqual({ verified: ['readX'], messages: [] });
  expect((await check(both.replace('p.x, 4', 'p.x, 5'))).messages).toContain('Postcondition failed');
});

test('a function with a class parameter returns a new object (#1633)', async () => {
  const copy = (body: string) => `/** @import { Point } from './point.js' */
  /** @param {Point} p
   * @returns {{ readonly x: number, readonly set: boolean }}
   * @ensures Object.is(result.x, old(p.x)) && result.set */
  export function copy(p) { ${body} }`;
  const bump = point.replace('  }\n}', '  }\n  /** @returns {boolean} */\n  bump() { this.x = 5; return true; }\n}');
  expect(await check(copy('return { x: p.x, set: true };'), bump)).toEqual({ verified: ['copy'], messages: [] });
  expect(await check(copy('return { x: p.x, set: p.bump() };'), bump)).toEqual({ verified: ['copy'], messages: [] });
  for (const wrong of ['return { x: 0, set: true };', 'p.bump(); return { x: p.x, set: true };'])
    expect(await check(copy(wrong), bump)).toEqual({ verified: [], messages: ['Postcondition failed'] });
  // The object of the caller is no new one.
  expect(await check(copy('return p;'), bump)).toEqual({ verified: [], messages: ['Return a fresh object literal'] });
});

const reset = `import { Point } from './point.js';
  /** @param {Point} p
   * @returns {void}
   * @ensures p.x === 0 */
  export function reset(p) { p.x = 0; }
`;
test.each([
  ['the call and a write after it', 'p.y = 1; reset(p);', 'p.x === 0 && p.y === 1', 'p.x === 1'],
  ['a value read before the call', 'const x = p.x; reset(p); p.y = x;', 'Object.is(p.y, old(p.x))', 'p.y === p.x'],
  ['a call in a branch', 'p.x = 1; if (p.y > 0) reset(p);', 'p.x === (p.y > 0 ? 0 : 1)', 'p.x === 1'],
])('a function calls one that changes its argument: %s (#1629)', async (_, body, right, wrong) => {
  const caller = (claim: string) => `${reset}
  /** @param {Point} p
   * @returns {void}
   * @ensures ${claim} */
  export function caller(p) { ${body} }`;
  const xy = point.replace('this.x = 0;', 'this.x = 0; this.y = 0;');
  expect(await check(caller(right), xy)).toEqual({ verified: ['reset', 'caller'], messages: [] });
  expect(await check(caller(wrong), xy)).toEqual({ verified: ['reset'], messages: ['Postcondition failed'] });
});

test('a call that changes one argument can change another one that is the same object (#1629)', async () => {
  const caller = (requires: string) => `${reset}
  /** @param {Point} a
   * @param {Point} b
   * ${requires}
   * @ensures Object.is(b.x, old(b.x)) */
  export function first(a, b) { reset(a); }`;
  expect(await check(caller('@requires a !== b'))).toEqual({ verified: ['reset', 'first'], messages: [] });
  expect(await check(caller(''))).toEqual({ verified: ['reset'], messages: ['Postcondition failed'] });
});

test('a call as a statement proves the precondition and refuses recursion (#1629)', async () => {
  const caller = (body: string) => `${reset.replace('@returns {void}', '@returns {void}\n * @requires p.x > 0')}
  /** @param {Point} p
   * @returns {void}
   * @ensures p.x === 0 */
  export function caller(p) { ${body} }`;
  expect(await check(caller('p.x = 1; reset(p);'))).toEqual({ verified: ['reset', 'caller'], messages: [] });
  expect(await check(caller('reset(p);'))).toEqual({
    verified: ['reset'],
    messages: ['Precondition failed calling reset'],
  });
  expect(await check(caller('caller(p);'))).toEqual({ verified: ['reset'], messages: ['Recursive method call'] });
});

const spots = `class Spot {
  constructor() {
    /** @type {number} */
    this.x = 0;
    /** @type {number} */
    this.y = 0;
  }
}
`;
const overSpots = (body: string, claim: string, result = 'number', more = '') => `${spots}
  /** @param {Spot[]} spots${more}
   * @returns {${result}}
   * @requires spots.length > 0
   * @ensures ${claim} */
  export function use(spots${more && ', s'}) { ${body} }`;
test('a function reads the objects of a class in an array (#1842)', async () => {
  const loop = (claim: string) => `${spots}
  /** @param {Spot[]} spots
   * @returns {boolean}
   * @ensures ${claim} */
  export function use(spots) {
    for (let i = 0; i < spots.length; i++) { if (spots[i].x < 0) return false; }
    return true;
  }`;
  expect(await check(loop('implies(spots.length === 0, result)'))).toEqual({ verified: ['use'], messages: [] });
  expect(await check(loop('result'))).toEqual({ verified: [], messages: ['Postcondition failed'] });
  const first = 'return spots[0].x;';
  expect(await check(overSpots(first, 'Object.is(result, spots[0].x)'))).toEqual({ verified: ['use'], messages: [] });
  for (const wrong of ['result === spots[0].x', 'Object.is(result, spots[0].y)', 'result >= 0'])
    expect(await check(overSpots(first, wrong)), wrong).toEqual({ verified: [], messages: ['Postcondition failed'] });
});

test('an object in the array can be another parameter (#1842)', async () => {
  for (const [body, claim, result] of [
    ['s.x = 5; return spots[0].x;', 'Object.is(result, old(spots[0].x))'],
    ['return spots[0] === s;', '!result', 'boolean'],
  ] as const) {
    const report = await check(overSpots(body, claim, result, '\n   * @param {Spot} s'));
    expect(report.verified, body).toEqual([]);
    expect(report.messages, body).not.toEqual([]);
  }
});

test.each([
  ['a getter', 'class Spot { get x() { return Math.random(); } }', 'x is a getter'],
  ['a getter of a subclass', `${spots} class Sub extends Spot { get x() { return Math.random(); } set x(v) {} }`, 'x'],
  [
    'a value of another type',
    "class Spot { constructor() { this.x = 0; } name() { this.x = 'a'; } }",
    "Field x holds 'a'",
  ],
  [
    'a field without a value',
    'class Spot { constructor(set) { if (set) { /** @type {number} */ this.x = 0; } } }',
    'x can be undefined in a new Spot',
  ],
])('%s is no field of an object in an array (#1842)', async (_, classes, message) => {
  const source = overSpots('return spots[0].x;', 'Object.is(result, spots[0].x)').replace(spots, classes);
  const { verified, messages } = await check(source);
  expect(verified).toEqual([]);
  expect(messages.join()).toContain(message);
});

// Like `check`, with the names of the trusted functions.
async function trust(source: string, dependency = point) {
  const dir = mkdtempSync(join(root, 'src'));
  writeFileSync(join(dir, 'point.js'), dependency);
  const file = join(dir, 'use.js');
  writeFileSync(file, source);
  const { verified, trusted = [], diagnostics } = await verify([file], { isolated: true });
  return { verified, trusted, messages: diagnostics.map((d) => d.message) };
}
const read = `/**
 * @trusted
 * @param {Point} p
 * @returns {number}
 * @ensures Object.is(result, p.x)
 */
export function read(p) {
  return p.x;
}`;
const imported = "/** @import { Point } from './point.js' */\n";

test('a trusted function can have a class as a parameter (#1880)', async () => {
  const good = { verified: [], trusted: ['read'], messages: [] };
  expect(await trust(imported + read)).toEqual(good);
  expect(await trust("import { Point } from './point.js';\n" + read)).toEqual(good);
  expect(
    await trust("import Point from './point.js';\n" + read, point.replace('export class', 'export default class')),
  ).toEqual(good);
  expect(await trust(point + '\n' + read)).toEqual(good);
  // Any code can be in the body.
  expect(await trust(imported + read.replace('return p.x;', 'return [p.x].map((x) => x)[0];'))).toEqual(good);
  // The other functions of the file are checked.
  const same = `
/** @param {number} x
 * @returns {number}
 * @ensures Object.is(result, x) */
export function same(x) { return x; }`;
  expect(await trust(imported + read + same)).toEqual({ ...good, verified: ['same'] });
  expect(await trust(imported + read + same.replace('return x', 'return x + 1'))).toEqual({
    ...good,
    messages: ['Postcondition failed'],
  });
});

test('the contract of a trusted function with a class is read, and its changes are refused (#1880)', async () => {
  const refused = async (text: string) => {
    const { messages, ...others } = await trust(imported + text);
    expect(others, text).toEqual({ verified: [], trusted: [] });
    return messages;
  };
  expect(await refused(read.replace('p.x)', 'q.x)'))).toHaveLength(1);
  expect(await refused(read.replace('return p.x;', 'p.x = 1; return 1;'))).toEqual([
    expect.stringContaining('Cannot trust read: '),
  ]);
  expect(await refused(read.replace(' * @returns {number}\n', ''))).toHaveLength(1);
});

test('no check relies on a trusted function with a class (#1880)', async () => {
  // The contract is false.
  const wrong = read.replace('Object.is(result, p.x)', 'result === 1');
  const callers = [
    `/** @param {Point} p
 * @returns {number}
 * @ensures result === 1 */
export function use(p) { return read(p); }`,
    `/** @returns {number}
 * @ensures result === 1 */
export function use() { return read({ x: 2 }); }`,
    `/** @param {{ readonly x: number }} p
 * @returns {number}
 * @ensures result === 1 */
export function use(p) { return read(p); }`,
  ];
  for (const caller of callers) {
    const own = await trust(`${imported}${wrong}\n${caller}`);
    expect(own.verified, caller).toEqual([]);
    expect(own.messages, caller).toHaveLength(1);
    const other = await trust(
      `/** @import { Point } from './point.js' */\nimport { read } from './point.js';\n${caller}`,
      `${point}\n${wrong}`,
    );
    expect(other.verified, caller).toEqual([]);
    expect(other.messages.length, caller).toBeGreaterThan(0);
  }
});
