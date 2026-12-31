import { expect, test } from 'vitest';
import { checker } from './adversarial-helpers.js';

const check = checker('verifyscript-inline-records-');
const source = `
/**
 * @ensures Object.is(result.x, x)
 * @param {number} x
 * @returns {{x: number}}
 */
export function make(x) {
  return { x };
}
export class Point {
  constructor() {
    /** @type {number} */
    this.x = 0;
  }
  /**
   * @ensures Object.is(result.x, this.x)
   * @returns {{x: number}}
   */
  toJSON() { return { x: this.x }; }

  /**
   * @ensures Object.is(this.x, options.x)
   * @param {{x: number}} options
   */
  setFrom(options) { this.x = options.x; }

  /**
   * @ensures Object.is(result, this.x)
   * @returns {number}
   */
  local() { const data = { x: this.x }; return data.x; }
}
`;

test('fresh JSDoc results, numeric inputs and scalar locals in isolation (#800)', async () => {
  expect(await check(source)).toMatchObject({
    diagnostics: [],
    verified: ['make', 'Point.toJSON', 'Point.setFrom', 'Point.local'],
  });
});

test('several scalar types and the order of field initialization', async () => {
  const result = await check(`export class Point {
    constructor(){ this.x = 0; }
    /** @returns {{x:number, y:string, z:boolean}}
      * @ensures Object.is(result.x,this.x) && result.y === 'dispose' && result.z */
    event(){ const data = { type:'dispose' }; return {x:this.x, y:data.type, z:true}; }
    /** @returns {{x:number, y:number}}
      * @ensures Object.is(result.x, old(this.x)) */
    ordered(){return {x:this.x, y:this.change()};}
    change(){this.x=1;return 0;}
  }`);
  expect(result).toMatchObject({ diagnostics: [], verified: ['Point.event', 'Point.ordered'] });
});

test.each([
  ['make', 'return { x };', 'return { x:x+1 };'],
  ['Point.toJSON', 'return { x: this.x };', 'return { x: this.x+1 };'],
  ['Point.setFrom', 'this.x = options.x;', 'this.x = options.x+1;'],
  ['Point.local', 'return data.x;', 'this.x=7; return data.x;'],
])('%s rejects an incorrect field value', async (name, before, after) => {
  const result = await check(source.replace(before, after));
  expect(result.verified).not.toContain(name);
  expect(result.diagnostics).toContainEqual(expect.objectContaining({ message: 'Postcondition failed' }));
});

function method(code: string, extra = '') {
  return check(`export class Point {
    constructor(){ this.x=0; }
    change(){ this.x=7; return 0; }
    ${code}
  }
  ${extra}`);
}

test.each(['this', 'other'])('a record parameter can alias %s', async (name) => {
  const result = await method(`/** @param {{x:number}} p
    * ${name === 'other' ? '@param {{x:number}} other' : ''}
    * @ensures Object.is(${name}.x,old(${name}.x)) */
    mutate(p${name === 'other' ? ',other' : ''}) { p.x=7; }`);
  expect(result.verified).toEqual([]);
  expect(result.diagnostics[0]?.message).toBe('Postcondition failed');
});

test.each([
  'const c = {get x(){return Math.random();}};',
  'class Accessor {get x(){return Math.random();}}',
  'Object.defineProperty({}, "x", {get:()=>1});',
])('rejects possible accessors: %s', async (extra) => {
  const result = await method(
    `/** @param {{x:number}} p
    * @ensures Object.is(this.x,p.x) */
    read(p) { this.x=p.x; }`,
    extra,
  );
  expect(result.verified).toEqual([]);
  expect(result.diagnostics[0]?.message).toMatch(/accessor/);
});

test.each([
  ['{Point}', 'return {x:this.x};'],
  ['{Point}', 'const r={x:this.x};return r;'],
  ['{{x:number}}', 'return {get x(){return 7;}};'],
  ['{{x:number}}', 'return {["x"]:this.x};'],
  ['{{x:number,y:number}}', 'return {y:this.change(),x:this.x};'],
])('refuses an unsupported result %s with %s', async (type, body) => {
  const result = await method(`/** @returns ${type}
   * @ensures Object.is(result.x,old(this.x)) */
   bad(){ ${body} }`);
  expect(result.verified).toEqual([]);
  expect(result.diagnostics).toHaveLength(1);
});

test('a @typedef in front of another statement (#1979)', async () => {
  const read = (name: string, type: string, claim: string, body: string) => `/**
   * @param {${type}} p
   * @returns {number}
   * @ensures ${claim}
   */
  export function ${name}(p) { ${body} }
  `;
  const { verified, diagnostics } = await check(`/** @typedef {{x: number, at: Q}} P */
  /** @invariant this.x >= 0 */
  export class Box {
    constructor() { this.x = 0; }
    /** @returns {boolean}
     * @ensures result */
    ok() { return this.x >= 0; }
  }
  /** @typedef {{y: number}} Q */
  export const one = 1;
  /** @typedef {{b: Box}} WithClass */
  export const two = 2;
  ${read('good', 'P', 'Object.is(result, p.at.y)', 'return p.at.y;')}
  ${read('last', 'End', 'result === 1', "return p === 'a' ? 1 : p.length;")}
  ${read('wrong', 'P', 'Object.is(result, p.x)', 'return p.at.y;')}
  ${read('missing', 'P', 'result === 1', 'return p.z;')}
  ${read('withClass', 'WithClass', 'result === 1', 'return 1;')}
  /** @typedef {'a'|'b'} End */
  `);
  expect(verified).toEqual(expect.arrayContaining(['Box.ok', 'good', 'last']));
  expect(verified).toHaveLength(3);
  const messages = diagnostics.map(({ message }) => message);
  expect(messages).toContain('Postcondition failed');
  // Each type error stops only its own function.
  expect(messages).toContainEqual(expect.stringContaining("Property 'z' does not exist"));
  expect(messages).toContainEqual(expect.stringContaining("Cannot find name 'WithClass'"));
});

test('a numeric parameter field can coexist with a nested nullable object', async () => {
  const source = `export class B {
    /** @type {Set<number>} */
    ids;
    constructor() { this.ids = new Set(); }
    /** @param {{id: number, name: {value: string} | null}} identifier
     * @returns {boolean}
     * @ensures result === this.ids.has(identifier.id)
     */
    used(identifier) { return this.ids.has(identifier.id); }
  }`;
  expect(await check(source)).toMatchObject({ verified: ['B.used'], diagnostics: [] });
  expect((await check(source.replace('===', '!=='))).diagnostics[0]).toMatchObject({
    message: 'Postcondition failed',
    counterexample: expect.any(Object),
  });
  expect(
    (await check(source.replace('return this.ids.has(identifier.id);', 'return identifier.name === null;')))
      .diagnostics[0]?.message,
  ).toContain('Undeclared numeric record field name');
});
