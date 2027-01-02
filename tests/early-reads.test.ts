import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import ts from 'typescript';
import { afterAll, describe, expect, test, vi } from 'vitest';
import { literalProperty } from '../packages/core/src/undone-checks.js';
import { verify } from '../packages/core/src/verify.js';

// A constructor that reads a field before it sets it gives `y` the value undefined in Node. The method promises a number.
const directory = mkdtempSync(join(tmpdir(), 'verifyscript-early-reads-'));
afterAll(() => rmSync(directory, { force: true, recursive: true }));
let count = 0;
async function check(source: string, { isolated = false, ext = 'js' } = {}) {
  const folder = join(directory, String(++count));
  mkdirSync(folder);
  const file = join(folder, 'm.' + ext);
  writeFileSync(file, source + '\n');
  return verify([file], { isolated });
}
const js = (body: string, members = '', before = '', after = '') => `${before}
export class C {
  constructor(/** @type {number} */ a) { ${body} }
  ${members}
  /** @returns {number}
   * @ensures result !== result || result <= 0 || result > 0 */
  read() { return this.y; }
}
${after}`;
const early = /`\w+` is read before the constructor sets it/;

const possible = /`\w+` can be read before the constructor sets it, because line \d+ of m\.[jt]s runs code that/;
/** Forms that run a function which the check cannot find. The twin is accepted only if it sets every field first. */
const notFound = new Set([
  'a calculated key',
  'assign from options',
  'Object.assign with an optional property',
  'a record of values of type Function',
  'a spread in an object of a constant',
  'a spread in one of two object literals',
  'a spread in the conditional initializer of a variable',
  'a spread of a changed object',
  'a spread of any functions in an object literal',
  'the initializer of a derived class',
  'Object.assign by another name',
  'Object.assign that replaces a method',
  'Object.assign under another name',
  'Object.assign with a list of arguments',
  'Reflect.set',
  'Reflect.set with a receiver',
  'Reflect.set in a helper',
  'a store into a dictionary that Reflect.set makes the object',
  'a field with two possible values',
  'a function beside the object',
  'a function default on a field',
  'a function of an earlier call',
  'a getter in a descriptor',
  'a parameter of two calls in a closure',
  'a parameter that is the object or a function',
  'a write in a class that is made elsewhere',
  'a write in a function that a list holds',
  'a write before throw in a recursion',
  'another prototype',
  'another prototype that a class gives the same object',
  'descriptor of any',
  'descriptor record',
  'element access to setPrototypeOf',
]);
const setFirst = (name: string) =>
  'this.x = a; ' +
  (notFound.has(name) ? 'this.y = 0; ' : '') +
  (name === 'a function default on a field' ? 'this.f = () => 0; ' : '');

const get = 'get() { return this.x; }';
// The constructor calls `start` before it sets `x`.
const starting = 'this.y = 0; this.start(a); this.x = a;';
const start = (body: string) => `async start(/** @type {number} */ k) { ${body} }`;
const read = 'this.y = this.x;';
const wrong: [name: string, source: string][] = [
  ['a direct read', js('this.y = this.x; this.x = a;')],
  ['a read through a local', js('const t = this.x; this.y = t; this.x = a;')],
  ['a field only set in an if', js('if (a > 5) this.x = 1; this.y = this.x; this.x = a;')],
  [
    'a loop that can stop early',
    js('do { if (a > 0) continue; this.x = a; } while (a > 5); this.y = this.x; this.x = a;'),
  ],
  ['an alias', js('const s = this; this.y = s.x; this.x = a;')],
  ['a pattern', js('const { x } = this; this.y = x; this.x = a;')],
  ['a method', js('this.y = this.get(); this.x = a;', get)],
  ['a bound method', js('const g = this.get.bind(this); this.y = g(); this.x = a;', get)],
  ['a getter', js('this.y = this.v; this.x = a;', 'get v() { return this.x; }')],
  ['an arrow function', js('const g = () => this.x; this.y = g(); this.x = a;')],
  ['a callback', js('this.y = 0; [1].forEach(() => { this.y = this.x; }); this.x = a;')],
  [
    'a function that gets the object',
    js('this.y = take(this); this.x = a;', '', 'const take = (/** @type {C} */ c) => c.x;'),
  ],
  ['an object that holds the object', js('const o = { c: this }; this.y = o.c.x; this.x = a;')],
  ['a calculated key', js("const k = 'x'; this.y = this[k]; this.x = a;")],
  [
    'the order of class fields',
    'export class C {\n  y = this.x;\n  x = 1;\n  /** @returns {number}\n   * @ensures result !== result || result <= 0 || result > 0 */\n  read() { return this.y; }\n}',
  ],
  [
    'a method of a subclass that super() calls',
    js(
      'this.x = a; this.y = 2; this.init();',
      'init() {}',
      '',
      'export class D extends C {\n  z = 1;\n  init() { this.y = this.z; }\n}',
    ),
  ],
  [
    'a subclass in an expression',
    js(
      'this.x = a; this.y = 2; this.init();',
      'init() {}',
      '',
      'export const D = class extends C {\n  z = 1;\n  init() { this.y = this.z; }\n};',
    ),
  ],
];

describe.each([false, true])('isolated: %s', (isolated) => {
  test.each(wrong)('rejects %s', async (_, source) => {
    const report = await check(source, { isolated });
    expect(report.verified).toEqual([]);
    expect(report.diagnostics.map((d) => d.message).join('\n')).toMatch(early);
  });

  test.each([
    ['the field is set first', js('this.x = a; this.y = this.x;')],
    ['each branch sets it', js('if (a > 5) this.x = 1; else this.x = 2; this.y = this.x;')],
    ['the other branch throws', js('if (a > 5) throw new Error("a"); this.x = a; this.y = this.x;')],
    [
      'a method sets it',
      js('this.init(a); this.y = this.x;', 'init(/** @type {number} */ a) { this.x = a; }', '').replace(
        'class C {',
        'class C {\n  x = 0;',
      ),
    ],
    ['a function runs later', js('const g = () => this.x; this.x = a; this.y = g();')],
    [
      'a parameter of the same class',
      js('this.y = a; if (b) this.x = b.x; else this.x = 0;').replace('*/ a)', '*/ a, /** @type {C | undefined} */ b)'),
    ],
    [
      'an object of the class that knows this one',
      js(
        'this.p = b; this.y = b.x; this.x = a; this.list = []; b.list.push(this);',
        '/** @type {C[]} */\nlist;\n/** @type {C} */\np;\n/** @type {number} */\nx;\n/** @type {number} */\ny;',
      ).replace('*/ a)', '*/ a, /** @type {C} */ b)'),
    ],
  ])('accepts the read if %s', async (_, source) => {
    const report = await check(source, { isolated });
    expect(report.diagnostics.map((d) => d.message).join('\n')).not.toMatch(early);
    expect(report.verified, JSON.stringify(report.diagnostics)).toEqual(['C.read']);
  });
});

// Each verifies if `x` is set at the top.
const S = 'const s = this;';
const some =
  '/** @returns {{ x: number } | {}} */ function some(/** @type {number} */ a) { return a > 5 ? { x: a } : {}; }';
const twins: [name: string, body: string, members?: string, before?: string][] = [
  ['an object method that returns', `${S} const o = { m() { return 1; } }; this.y = s.x; o.m(); this.x = a;`],
  ['an object method that sets it later', `${S} const o = { m() { s.x = 1; } }; this.y = s.x; o.m(); this.x = a;`],
  [
    'a setter after its getter',
    'this.y = 0; this.v = 1; this.x = a;',
    'get v() { return 1; } set v(/** @type {number} */ n) { this.y = this.x; }',
  ],
  [
    'a getter after its setter',
    'this.y = this.v; this.x = a;',
    'set v(/** @type {number} */ n) {} get v() { return this.x; }',
  ],
  ['a switch without default', `${S} let t = 0; switch (a) { case 1: t = s.x; } this.y = t; this.x = a;`],
  ['finally', `${S} let t = 0; try { t = s.x; } finally { a++; } this.y = t; this.x = a;`],
  [
    'the second round of a loop',
    `${S} let t = 0; this.y = 0; for (let i = 0; i < 2; i++) { this.y = t; t = s.x; } this.x = a;`,
  ],
  [
    'the second round after continue',
    `${S} let t = 0; this.y = 0; for (let i = 0; i < 2; i++) { this.y = t; t = s.x; if (a) continue; } this.x = a;`,
  ],
  [
    'a function that runs again',
    `${S} let t = 0; this.y = 0; const g = () => { this.y = t; }; g(); t = s.x; g(); this.x = a;`,
  ],
  [
    'a function that runs when each field is set',
    `${S} this.y = 0; const t = s.x; this.x = a; const g = () => { this.y = t; }; g();`,
  ],
  ['an async method', 'this.init(); this.y = this.x; this.x = a;', 'async init() { await null; this.x = 1; }'],
  ['a generator', 'this.init(); this.y = this.x; this.x = a;', '*init() { this.x = 1; }'],
  [
    'a tagged template',
    'this.y = tag`${this}`; this.x = a;',
    '',
    '/** @param {TemplateStringsArray} _ @param {C} c */ function tag(_, c) { return c.x; }',
  ],
  ['Object.assign with an optional field', 'Object.assign(this, some(a)); this.y = this.x; this.x = a;', '', some],
  [
    'a local that gets another object',
    `${S} let o = /** @type {C | D} */ (this); o = new D(); o.x = 1; this.y = s.x; this.x = a;`,
    '',
    'class D { x = 5; }',
  ],
  [
    'a local that is the object in one branch',
    `${S} let o = /** @type {C | D} */ (new D()); if (a > 5) o = this; o.x = 1; this.y = s.x; this.x = a;`,
    '',
    'class D { x = 5; }',
  ],
  ['one of two functions', `${S} const g = a > 5 ? () => 0 : () => s.x; this.y = g(); this.x = a;`],
  [
    'a function that a variable gets later',
    `${S} let g = () => s.x; if (a > 5) g = () => 0; this.y = g(); this.x = a;`,
  ],
  [
    'a store in one of two functions',
    `${S} const g = a > 5 ? () => { s.x = 1; } : () => {}; g(); this.y = s.x; this.x = a;`,
  ],
  [
    'import * as',
    'this.y = ns.take(this); this.x = a;',
    '',
    `import * as ns from './m.js';\nexport /** @param {C} c */ function take(c) { return c.x; }`,
  ],
  [
    'a shorthand member',
    'this.y = U.take(this); this.x = a;',
    '',
    '/** @param {C} c */ function take(c) { return c.x; }\nconst U = { take };',
  ],
  [
    'a static arrow function',
    'this.y = U.take(this); this.x = a;',
    '',
    'class U { static take = (/** @type {C} */ c) => c.x; }',
  ],
  [
    'a second name of a function',
    'this.y = take2(this); this.x = a;',
    '',
    '/** @param {C} c */ function take(c) { return c.x; }\nconst take2 = take;',
  ],
  [
    'a function from a pattern',
    'this.y = take3(this); this.x = a;',
    '',
    '/** @param {C} c */ function take(c) { return c.x; }\nconst { take: take3 } = { take };',
  ],
  [
    'a spread argument',
    'this.y = take(...[this]); this.x = a;',
    '',
    '/** @param {C} c */ function take(c) { return c.x; }',
  ],
  [
    'a rest parameter',
    'this.y = first(this); this.x = a;',
    '',
    '/** @param {...C} cs */ function first(...cs) { return cs[0].x; }',
  ],
  ['a default parameter', 'this.y = this.d(); this.x = a;', 'd(c = this) { return c.x; }'],
  ['a pattern as a default parameter', 'this.y = this.d(); this.x = a;', 'd({ x } = this) { return x; }'],
  ['a function in a list', `${S} const fs = [() => s.x]; this.y = fs[0](); this.x = a;`],
  ['a function that a function returns', `${S} const make = () => () => s.x; this.y = make()(); this.x = a;`],
  ['the object as a result', 'const me = () => this; this.y = me().x; this.x = a;'],
  ['the object from a getter', 'this.y = this.me.x; this.x = a;', '/** @returns {C} */\n get me() { return this; }'],
  [
    'an inherited constructor',
    'this.y = new H(this).v; this.x = a;',
    '',
    'class G { constructor(/** @type {C} */ c) { /** @type {number} */\n this.v = c.x; } } class H extends G {}',
  ],
  [
    'super() of another class',
    'this.y = new H(this).v; this.x = a;',
    '',
    'class G { constructor(/** @type {C} */ c) { /** @type {number} */\n this.v = c.x; } } class H extends G { constructor(/** @type {C} */ c) { super(c); } }',
  ],
  [
    'a class in a constant',
    'this.y = new H(this).v; this.x = a;',
    '',
    'const H = class G { constructor(/** @type {C} */ c) { /** @type {number} */\n this.v = c.x; } };',
  ],
  ['a local class', `${S} class H { v = s.x; } this.y = new H().v; this.x = a;`],
  ['a static field of a local class', `${S} class H { static v = s.x; } this.y = H.v; this.x = a;`],
  ['a pattern in an assignment', 'let x = 0; ({ x } = this); this.y = x; this.x = a;'],
  ['an array pattern in an assignment', 'let t = { x: 1 }; [t] = [this]; this.y = t.x; this.x = a;'],
  ['a property of a pattern', 'let t = { x: 1 }; ({ t } = { t: this }); this.y = t.x; this.x = a;'],
  [
    'a property of a pattern with another name',
    'let t = { x: 1 }; ({ s: t } = { s: this }); this.y = t.x; this.x = a;',
  ],
  [
    'a method after an array pattern',
    'let t = { m: () => 1 }; [t] = [this]; this.y = t.m(); this.x = a;',
    'm() { return this.x; }',
  ],
  [
    'a method after a pattern',
    'let t = { m: () => 1 }; ({ t } = { t: this }); this.y = t.m(); this.x = a;',
    'm() { return this.x; }',
  ],
  [
    'a method after a pattern in a pattern',
    'let t = { m: () => 1 }; [{ t }] = [{ t: this }]; this.y = t.m(); this.x = a;',
    'm() { return this.x; }',
  ],
  [
    'a store after a pattern that swaps',
    'let t = { x: 1 }, u = { x: 1 }; [u, t] = [this, u]; t.x = a; this.y = this.x; this.x = a;',
  ],
  [
    'a pattern that changes a name after it reads it',
    'let s, t; s = { x: 1 }; [t] = [s, (s = this)]; t.x = a; this.y = this.x; this.x = a;',
  ],
  [
    'a pattern that changes a name in a nested literal',
    'let s, t; s = { x: 1 }; ({ t } = { t: s, u: (s = this) }); t.x = a; this.y = this.x; this.x = a;',
  ],
  [
    'a second value from a pattern in if',
    'let t; t = { x: 1 }; if (a > 5) [t] = [this]; t.x = a; this.y = this.x; this.x = a;',
  ],
  ['a second value in if', 'let t; t = { x: 1 }; if (a > 5) t = this; t.x = a; this.y = this.x; this.x = a;'],
  [
    'a value in if and another in else',
    'let t; if (a > 5) t = { x: 1 }; else t = this; t.x = a; this.y = this.x; this.x = a;',
  ],
  ['a second value after &&', 'let t; t = { x: 1 }; a > 5 && ([t] = [this]); t.x = a; this.y = this.x; this.x = a;'],
  [
    'a second value in try',
    'let t; t = { x: 1 }; try { if (a > 5) throw 1; [t] = [this]; } catch {} t.x = a; this.y = this.x; this.x = a;',
  ],
  [
    'a second value in a loop',
    'let t; t = { x: 1 }; for (const i of a > 5 ? [1] : []) [t] = [this]; t.x = a; this.y = this.x; this.x = a;',
  ],
  [
    'a second value in switch',
    'let t; t = { x: 1 }; switch (a) { case 10: [t] = [this]; } t.x = a; this.y = this.x; this.x = a;',
  ],
  [
    'a second value in a function',
    'let t; t = { x: 1 }; const f = () => { [t] = [this]; }; if (a > 5) f(); t.x = a; this.y = this.x; this.x = a;',
  ],
  [
    'a method that runs twice',
    'if (a > 5) this.fill(this); this.fill({ x: 1 }); this.y = this.x; this.x = a;',
    'fill(/** @type {{ x: number }} */ o) { let t = o; t.x = 1; }',
  ],
  [
    'a parameter that gets another value',
    'this.fill({ x: 1 }, a); this.y = this.x; this.x = a;',
    'fill(/** @type {{ x: number }} */ o, /** @type {number} */ n) { if (n > 5) o = this; o.x = 1; }',
  ],
  [
    'a variable of the module that gets another value',
    'if (a > 5) t = this; t.x = a; this.y = this.x; this.x = a;',
    '',
    '/** @type {any} */ let t; const put = (/** @type {any} */ o) => { t = o; };\nput({ x: 1 });',
  ],
  [
    'a field that gets another value',
    'if (a > 5) this.s = this; this.s.x = a; this.y = this.x; this.x = a;',
    '/** @type {any} */ s = { x: 1 };',
  ],
  ['a value from ||=', 'let t = null; t ||= this; this.y = t.x; this.x = a;'],
  ['a value from &&=', 'let t = { x: 1 }; t &&= this; this.y = t.x; this.x = a;'],
  [
    'a function of an earlier call',
    'const make = (/** @type {{ x: number }} */ o) => () => o.x; const f = make(this); make({ x: 1 }); this.y = f(); this.x = a;',
  ],
  [
    'a method of an object that is made elsewhere',
    'let t = make(); [t] = [this]; this.y = t.m(); this.x = a;',
    'm() { return this.x; }',
    'const make = () => ({ m() { return 1; } });',
  ],
  [
    'a parameter that is the object or a function',
    'this.go(this); this.y = this.go(() => this.x); this.x = a;',
    "/** @returns {number} */ go(/** @type {any} */ o) { const t = o; return typeof t === 'function' ? t() : 0; }",
  ],
  [
    'a write in a function that a list holds',
    'let t = /** @type {{ x: number }} */ (this); const f = () => { t = { x: 1 }; }; for (const g of [[f]]) g[0](); t.x = a; this.y = this.x; this.x = a;',
  ],
  [
    'a write in a getter',
    'let t = /** @type {{ x: number }} */ (this); const o = { get p() { t = { x: 1 }; return 1; } }; o.p; t.x = a; this.y = this.x; this.x = a;',
  ],
  [
    'a write in a class that is made elsewhere',
    'let t = /** @type {{ x: number }} */ (this); class D { constructor() { t = { x: 1 }; } } Reflect.construct(D, []); t.x = a; this.y = this.x; this.x = a;',
  ],
  ['two declarations with var', 'var t = this; for (var t of [{ x: 1 }]) {} t.x = a; this.y = this.x; this.x = a;'],
  [
    'var with the name of a parameter',
    'this.fill(this); this.y = this.x; this.x = a;',
    'fill(/** @type {{ x: number }} */ o) { for (var o of [{ x: 1 }]) {} o.x = 1; }',
  ],
  [
    'a write before throw in a recursion',
    'let t = /** @type {{ x: number }} */ (this); const f = (/** @type {number} */ n) => { if (n > 0) { try { f(0); } catch {} t.x = a; } else { t = { x: 1 }; throw 1; } }; f(1); this.y = this.x; this.x = a;',
  ],
  [
    'a write in the target of a store',
    'let t = /** @type {{ x: number }} */ (this); (t = { x: 1 }, t).x = a; this.y = this.x; this.x = a;',
  ],
  [
    'a field that is replaced under a calculated key',
    "this.s = this; for (const k of ['s']) this[k] = { x: 1 }; this.s.x = a; this.y = this.x; this.x = a;",
    '/** @type {any} */ s;',
  ],
  [
    'a field that a method replaces',
    'this.s = this; this.g; this.s.x = a; this.y = this.x; this.x = a;',
    '/** @type {any} */ s; get g() { this.s = { x: 1 }; return 1; }',
  ],
  [
    'a private field',
    'if (a > 5) this.#s = this; this.#s.x = a; this.y = this.x; this.x = a;',
    '/** @type {any} */ #s = { x: 1 };',
  ],
  [
    'a function in a field, replaced only sometimes',
    'if (a > 5) this.f = () => { this.x = 1; }; this.f(); this.y = this.x; this.x = a;',
    'f = () => {};',
  ],
  [
    'a function in a field, replaced through another name',
    'this.f = () => { this.x = 1; }; for (const c of [this]) c.f = () => {}; this.f(); this.y = this.x; this.x = a;',
    'f = () => {};',
  ],
  [
    'a method of an object that is possibly another one',
    'this.s = this; if (a < 100) this.s = { put() {} }; this.s.put(); this.y = this.x; this.x = a;',
    '/** @type {any} */ s; put() { this.x = 1; }',
  ],
  ['a read before a comma', 'let k = 0; const t = ((k = this.x), this); this.y = k; t.x = 1; this.x = a;'],
  ['a default in a pattern', 'let t = { x: 1 }; [t = { x: 2 }] = [this]; this.y = t.x; this.x = a;'],
  ['a pattern in a pattern', 'let t = { x: 1 }; [{ t }] = [{ t: this }]; this.y = t.x; this.x = a;'],
  ['the rest of a pattern', 'let t = [{ x: 1 }]; [...t] = [this]; this.y = t[0].x; this.x = a;'],
  [
    'a function from a pattern in an assignment',
    'let g = () => 1; ({ g } = { g: () => this.x }); this.y = g(); this.x = a;',
  ],
  [
    'a function from an array pattern in an assignment',
    'let g = () => 1; [g] = [() => this.x]; this.y = g(); this.x = a;',
  ],
  [
    'a function from an object',
    'const o = { g: () => this.x }; let g = () => 1; ({ g } = o); this.y = g(); this.x = a;',
  ],
  ['a method from a pattern', `${S} let g = () => 1; ({ g } = { g() { return s.x; } }); this.y = g(); this.x = a;`],
  ['a function beside the object', 'let t, g = () => 1; [t, g] = [this, () => this.x]; this.y = g(); this.x = a;'],
  [
    'a function from a pattern in a loop',
    'let g = () => 1; for ({ g } of [{ g: () => this.x }]) {} this.y = g(); this.x = a;',
  ],
  ['a function as a default in a pattern', 'let g = () => 1; ({ g = () => this.x } = {}); this.y = g(); this.x = a;'],
  [
    'a function as a default in an array pattern',
    'let g = () => 1; [g = () => this.x] = []; this.y = g(); this.x = a;',
  ],
  ['the object as a default in a pattern', 'let t = { x: 1 }; ({ t = this } = {}); this.y = t.x; this.x = a;'],
  ['a pattern in a loop', 'let t = { x: 1 }; for (t of [this]) {} this.y = t.x; this.x = a;'],
  ['a pattern for a field', 'const o = { t: { x: 1 } }; [o.t] = [this]; this.y = o.t.x; this.x = a;'],
  ['a constant key in a pattern', 'const { [K]: q } = this; this.y = q; this.x = a;', '', `const K = 'x';`],
  ['a store in the default of a pattern', `${S} const { q = (this.x = 1) } = { q: a }; this.y = s.x; this.x = a;`],
  [
    'a shorthand property',
    `${S} this.y = f({ s }); this.x = a;`,
    '',
    '/** @param {{ s: C }} o */ function f(o) { return o.s.x; }',
  ],
  [
    'a type with the same members',
    'this.y = f({ c: this }); this.x = a;',
    '',
    '/** @param {{ c: { x: number } }} o */ function f(o) { return o.c.x; }',
  ],
  ['a list', '\n /** @type {C[]} */\n const l = []; l.push(this); this.y = l[0].x; this.x = a;'],
  [
    'a map',
    `\n /** @type {Map<string, C>} */\n const m = new Map(); m.set('a', this); this.y = /** @type {C} */ (m.get('a')).x; this.x = a;`,
  ],
  [
    'a variable of the module',
    'current = this; this.y = now(); this.x = a;',
    '',
    '/** @type {C} */\n let current; const now = () => current.x;',
  ],
  ['a static field', 'C.last = this; this.y = C.last.x; this.x = a;', '/** @type {C} */\n static last;'],
  ['a read after an await, because the constructor can throw', starting, start(`await 0; ${read}`)],
  ['a read before an await', starting, start(`${read} await 0;`)],
  ['a read in the operand of an await', starting, start('await (this.y = this.x);')],
  ['a value that a local keeps over an await', starting, start('const t = this.x; await 0; this.y = t;')],
  ['a value that an object keeps over an await', starting, start('const o = { t: this.x }; await 0; this.y = o.t;')],
  ['an await in one branch', starting, start(`if (k > 5) await 0; ${read}`)],
  ['an await after &&', starting, start(`k > 5 && (await 0); ${read}`)],
  ['an await in a loop that may not run', starting, start(`for (let i = 5; i < k; i++) await 0; ${read}`)],
  ['an await after continue', starting, start(`do { if (k > 0) continue; await 0; } while (false); ${read}`)],
  ['an await after break', starting, start(`l: { if (k > 0) break l; await 0; } ${read}`)],
  ['an await in one case', starting, start(`switch (k) { case 9: await 0; } ${read}`)],
  ['a read in catch', starting, start(`try { if (k > 0) throw 1; await 0; } catch { ${read} }`)],
  ['a read after catch', starting, start(`try { if (k > 0) throw 1; await 0; } catch {} ${read}`)],
  ['a read in finally', starting, start(`try { if (k > 0) throw 1; await 0; } finally { ${read} }`)],
  ['an operand that throws', starting, start(`try { await this.t(); } catch { ${read} }`) + ' t() { throw 1; }'],
  ['an await in a nested function', starting, start(`const f = async () => { await 0; }; f(); ${read}`)],
  ['an await for a function that reads', starting, start(`const f = async () => { ${read} }; await f();`)],
  [
    'another function with the name clearTimeout',
    'this.y = 0; const clearTimeout = (/** @type {number} */ v) => { this.y = v; }; clearTimeout(this.x); this.x = a;',
  ],
];

// Nothing in the constructor shows which code gets the object, so the check has to find each function that can run.
const takes =
  '/** @param {C} c */ function take(c) { return c.x; }\n/** @param {C} c */ function zero(c) { return 0; }';
const kept = `/** @type {(() => void)[]} */ const kept = [];`;
const readsBack = 'this.y = this.x;';
twins.push(
  [
    'a function in a variable of the module that other code changes',
    'this.y = alt(this); this.x = a;',
    '',
    `${takes}\nlet alt = zero; export function set() { alt = take; }`,
  ],
  [
    'a function in an object that other code changes',
    'this.y = h.f(this); this.x = a;',
    '',
    `${takes}\nconst h = { f: zero }; export function set() { h.f = take; }`,
  ],
  [
    'a method that a subclass of a parameter replaces',
    'this.y = b.m(this); this.x = a;',
    '',
    'class M { m(/** @type {C} */ c) { return 0; } } export class N extends M { m(/** @type {C} */ c) { return c.x; } }\n/** @type {M} */ const b = JSON.parse("{}");',
  ],
  [
    'a method of an object that keeps it',
    'const k = new K(this); this.y = k.go(); this.x = a;',
    '',
    'class K { constructor(/** @type {C} */ c) { this.c = c; } go() { return this.c.x; } }',
  ],
  [
    'a setter of another object',
    'this.y = 0; o.c = this; this.x = a;',
    '',
    'const o = { set c(/** @type {C} */ c) { c.y = c.x; } };',
  ],
  ['a hidden conversion', 'this.y = 0; JSON.stringify([this]); this.x = a;', `toJSON() { ${readsBack} return ''; }`],
  [
    'a hidden instanceof',
    'this.y = 0; this instanceof H; this.x = a;',
    '',
    'class H { static [Symbol.hasInstance](/** @type {C} */ c) { c.y = c.x; return true; } }',
  ],
  ['a catch clause', 'try { throw this; } catch (e) { this.y = /** @type {C} */ (e).x; } this.x = a;'],
  [
    'a listener',
    `${S} this.y = 0; const t = new EventTarget(); t.addEventListener('a', () => { s.y = s.x; }); t.dispatchEvent(new Event('a')); this.x = a;`,
  ],
  [
    'a method that bind gives to a list',
    'this.y = 0; kept.push(this.go.bind(this)); kept.forEach((f) => f()); this.x = a;',
    `go() { ${readsBack} }`,
    kept,
  ],
  [
    'a function that is declared below and that a list keeps',
    `${S} this.y = 0; kept.push(h); for (const f of kept) f(); function h() { s.y = s.x; } this.x = a;`,
    '',
    kept,
  ],
  [
    'a setter from defineProperty',
    `${S} this.y = 0; Object.defineProperty(this, 'v', { set() { s.y = s.x; } }); this.v = 1; this.x = a;`,
    '/** @type {number} */ v = 0;',
  ],
  [
    'a getter under a key known only at run time',
    "this.y = 0; probe(this, 'v'); this.x = a;",
    `get v() { ${readsBack} return 1; }`,
    'const probe = (/** @type {any} */ o, /** @type {string} */ k) => { if (o[k]) return 1; return 2; };',
  ],
);

describe.each([false, true])('with a twin that sets the field first, isolated: %s', (isolated) => {
  test.each(twins)('%s', async (name, body, members, before) => {
    const bad = await check(js(body, members, before), { isolated });
    expect(bad.verified).not.toContain('C.read');
    // For a call that returns the missing field, the check at the store can report the bad return first.
    const returned =
      name === 'a method of an object that keeps it' || name === 'a method that a subclass of a parameter replaces';
    expect(bad.diagnostics.map((d) => d.message).join('\n')).toMatch(
      returned
        ? /Field y is given a value of another type .*the function can return a value of type undefined/
        : /`\w+` (is|can be) read before the constructor/,
    );
    const good = await check(js(setFirst(name) + body, members, before), { isolated });
    expect(good.verified, JSON.stringify(good.diagnostics)).toContain('C.read');
  });

  const fields = '/** @type {number} */\nx;\n/** @type {number} */\ny;';
  // The second constructor differs only in a read that can give undefined.
  test.each<[name: string, good: string, bad: string, members?: string, before?: string]>([
    [
      'an object method that runs later',
      `${S} const o = { m() { return s.x; } }; this.x = a; this.y = o.m();`,
      `${S} const o = { m() { return s.x; } }; this.y = o.m(); this.x = a;`,
    ],
    [
      'a setter that returns early for the same value',
      'this.v = a; this.y = this.x;',
      'this.y = this.x; this.v = a;',
      'get v() { return this.x; } set v(/** @type {number} */ n) { if (this.x === n) return; this.x = n; }',
    ],
    [
      'a setter that reads the old value first',
      'this.v = a; this.y = this.x;',
      'this.y = this.x; this.v = a;',
      'get v() { return this.x; } set v(/** @type {number} */ n) { const old = this.x; if (old === n) return; this.x = n; }',
    ],
    ['??=', 'this.x ??= a; this.y = this.x;', 'this.x &&= a; this.y = this.x;'],
    ['||=', 'this.x ||= a; this.y = this.x;', 'this.y = this.x; this.x ||= a;'],
    [
      'Object.assign with a typed object',
      'Object.assign(this, some(a)); this.y = this.x;',
      'this.y = this.x; Object.assign(this, some(a));',
      '',
      'const some = (/** @type {number} */ x) => ({ x });',
    ],
    [
      'Object.assign with explicit initialization and untyped options',
      'this.x = a; Object.assign(this, some); this.y = this.x;',
      'this.y = this.x; Object.assign(this, some);',
      '',
      '/** @type {any} */\nconst some = JSON.parse(\'{"x":1}\');',
    ],
  ])('accepts %s', async (_, good, bad, members = '', before = '') => {
    const report = await check(js(good, `${fields} ${members}`, before), { isolated });
    expect(report.verified, JSON.stringify(report.diagnostics)).toEqual(['C.read']);
    const rejected = await check(js(bad, `${fields} ${members}`, before), { isolated });
    expect(rejected.verified).toEqual([]);
    expect(rejected.diagnostics.map((d) => d.message).join('\n')).toMatch(early);
  });
});

// `x` is missing after `new`, so other checks refuse the proofs that read it, and the fields that get it.
describe.each([false, true])('a field that is never set, isolated: %s', (isolated) => {
  const never = (body: string) =>
    js(
      '\n/** @type {number} */\n this.x; this.y = 0; this.start(a);',
      `${start(body)} log(/** @type {number} */ v) {}`,
    );
  const verified = async (body: string) => (await check(never(body), { isolated })).verified;

  test.each([
    'await 0; this.log(this.x);',
    'const r = await k; this.log(this.x + r);',
    'let r = 0; r = await k; this.log(this.x + r);',
    'if (k > 5) await 0; else await 1; this.log(this.x);',
    'if (k > 5) return; await 0; this.log(this.x);',
  ])('can be read in %s', async (body) => expect(await verified(body)).toEqual(['C.read']));

  test.each([
    'this.log(this.x); await 0;',
    'if (k > 5) await 0; this.log(this.x);',
    'k > 5 && (await 0); this.log(this.x);',
    'for (let i = 5; i < k; i++) await 0; this.log(this.x);',
    'try { if (k > 0) throw 1; await 0; } catch {} this.log(this.x);',
    // The value reaches the field that the proof reads.
    `await 0; ${read}`,
    'await 0; const t = this.x; this.y = t;',
    'const t = this.x; await 0; this.y = t;',
  ])('cannot be read in %s', async (body) => expect(await verified(body)).toEqual([]));
});

// In Node, each runs its proof with `x` undefined after `new P(9)` has thrown.
const logged = `log(): void { (globalThis as any).out = this.get(); }
  /** @ensures typeof result === 'number' */
  get(): number { return this.x; }`;
const later = 'async start(): Promise<void> { await null; this.log(); }';
test.each([
  ['a constructor', "if (a > 5) throw new Error('a'); this.x = a;", later],
  ['a function that it calls', 'this.x = parse(a);', later],
  ['a constructor before a copy', "if (a > 5) throw new Error('a'); this.x = a;", later.replace('this.log()', read)],
])('refuses a field after an await if %s can throw first', async (_, rest, async) => {
  const source = (
    first: string,
  ) => `const parse = (n: number): number => { if (n > 5) throw new Error('a'); return n; };
export class P {
  x: number; y: number;
  constructor(a: number) { ${first} ${rest} }
  ${async}
  ${logged}
}`;
  const run = async (first: string) =>
    (await check(source(first), { ext: 'ts' })).verified.filter((name) => name !== 'parse');
  expect(await run('this.y = 0; void this.start();')).toEqual([]);
  expect(await run('this.y = 0; this.x = 0; void this.start();')).toEqual(['P.get']);
});

test('refuses a field after an await if a subclass can throw first', async () => {
  const source = (value: string) => `export class B {
  y: number;
  constructor() { this.y = 0; void this.start(); }
  ${later}
  log(): void {}
}
export class P extends B {
  x: number;
  constructor(a: number) { super(); if (a > 5) throw new Error('a'); this.x = a; }
  ${logged.replace('this.x', value)}
}`;
  expect((await check(source('this.x'), { ext: 'ts' })).verified).toEqual([]);
  expect((await check(source('1'), { ext: 'ts' })).verified).toEqual(['P.get']);
});

test.each([true, false])(
  'a platform resize observer waits until after initialization (isolated %s)',
  async (isolated) => {
    const source =
      (isolated ? '' : '/// <reference lib="dom" />\n') +
      js('this.y = 0; this.watcher = new ResizeObserver(() => { this.y = this.x; }); this.x = a;');
    const run = (text: string) => check(text, { isolated });
    const result = await run(source);
    expect(result.verified, JSON.stringify(result.diagnostics)).toContain('C.read');
    const shadow = `class ResizeObserver { constructor(/** @type {()=>void} */ callback){ callback(); } }\n`;
    const wrong = await run(shadow + source);
    expect(wrong.verified).not.toContain('C.read');
    expect(wrong.diagnostics.map((d) => d.message).join()).toMatch(/read before/);
    const global = await run('globalThis.ResizeObserver = class { constructor(f){ f(); } };\n' + source);
    expect(global.verified).not.toContain('C.read');
    expect(
      (
        await run(
          source
            .replace('return this.y;', 'return 1;')
            .replace('result !== result || result <= 0 || result > 0', 'result === 0'),
        )
      ).verified,
    ).not.toContain('C.read');
  },
);

test('a timer that is cleared can be missing', async () => {
  const run = async (body: string) => {
    const { verified, diagnostics } = await check(js(`this.y = 0; ${body} this.x = a;`), { isolated: true });
    return verified.length ? 'verified' : diagnostics.map((d) => d.message).join();
  };
  expect(await run('clearTimeout(this.x);')).toBe('verified');
  expect(await run('clearInterval(this.x);')).toBe('verified');
  expect(await run('clearTimeout((this.y = this.x));')).toMatch(early);
  expect(await run('clearTimeout(0, (this.y = this.x));')).toMatch(early);
});

describe.each([false, true])('code that the check cannot follow, isolated: %s', (isolated) => {
  const fn = '/** @type {number} */ a, /** @type {(c: C) => number} */ f';
  const map = '/** @type {Map<string, any>} */\nconst fs = new Map();';
  test.each<[name: string, body: string, before?: string]>([
    ['a function parameter', 'this.y = f(this);'],
    ['a function in a map', "this.y = fs.get('a')(this);", map],
    ['a function parameter that gets a function', `${S} this.y = 0; f(/** @type {any} */ (() => { s.y = s.x; }));`],
    ['new with this.constructor', 'this.y = 0; if (a > 5) new (/** @type {any} */ (this.constructor))(this);'],
  ])('stops the class at %s before all fields are set', async (_, body, before) => {
    const at = (text: string) => js(text, '', before).replace('/** @type {number} */ a', fn);
    const bad = await check(at(`${body} this.x = a;`), { isolated });
    expect(bad.verified).not.toContain('C.read');
    expect(bad.diagnostics.map((d) => d.message).join('\n')).toMatch(possible);
    const good = await check(at(`this.x = a; this.y = 0; ${body}`), { isolated });
    expect(good.verified, JSON.stringify(good.diagnostics)).toContain('C.read');
  });

  test('binding a helper parameter only exposes the object through its uses', async () => {
    const run = (body: string) =>
      check(
        js(
          'init(this); f(a); this.x = a; this.y = a;',
          '',
          `/** @type {C} */ let saved;
       function init(/** @type {C} */ obj) { ${body} }`,
        ).replace('/** @type {number} */ a', '/** @type {number} */ a, /** @type {(n: number) => void} */ f'),
        { isolated },
      );
    const good = await run('const alias = /** @type {any} */ (obj); alias.uid || (alias.uid = String(1));');
    expect(good.verified, JSON.stringify(good.diagnostics)).toContain('C.read');
    const bad = await run('saved = obj;');
    expect(bad.verified).not.toContain('C.read');
    expect(bad.diagnostics.map((d) => d.message).join('\n')).toMatch(possible);
  });

  // None of these gives the object to code that can read it early.
  test.each<[name: string, body: string, members?: string, before?: string]>([
    ['a function parameter that gets a number', 'this.y = f(/** @type {any} */ (a)); this.x = a;'],
    ['a method that bind keeps', 'this.g = this.go.bind(this); this.x = a; this.y = 0;', 'go() { return this.x; }'],
    ['a timer', 'setTimeout(() => { this.y = this.x; }, 0); this.x = a; this.y = 0;'],
    ['a list that keeps it', 'all.push(this); this.x = a; this.y = this.x;', '', '/** @type {C[]} */ const all = [];'],
    [
      'a copy of the options under calculated keys',
      'fill(this, { y: a }); this.x = a; this.y = a;',
      '',
      `function fill(/** @type {any} */ to, /** @type {any} */ from) {
        for (const k of Object.keys(from)) {
          const value = from[k];
          if (typeof value === 'number') to[k] = value;
        }
      }`,
    ],
  ])('accepts %s', async (_, body, members = '', before = '') => {
    const source = js(body, members, before).replace('/** @type {number} */ a', fn);
    const { verified, diagnostics } = await check(source, { isolated });
    expect(verified, JSON.stringify(diagnostics)).toContain('C.read');
  });
});

test('an unchecked copy of the options under calculated keys can change a numeric field', async () => {
  const source = js(
    "this.x = a; this.y = a; fill(this, { y: 'wrong' });",
    '',
    'function fill(/** @type {any} */ to, /** @type {any} */ from) { for (const k of Object.keys(from)) if (from[k] !== undefined) to[k] = from[k]; }',
  );
  const { verified, diagnostics } = await check(source);
  expect(verified).not.toContain('C.read');
  expect(diagnostics.map((d) => d.message).join('\n')).toMatch(
    /Field y .*from\[k\] comes from a member of a value of type any/,
  );
});

test('an isolated function stops at a class with an early read', async () => {
  const source = (body: string) => `export class C {
  /** @type {number} */ x;
  /** @type {number} */ y;
  constructor(/** @type {number} */ a) { const s = this; ${body} }
}
/** @param {C} c @returns {number} @ensures result !== result || result <= 0 || result > 0 */
export function read(c) { return c.y; }`;
  const bad = await check(source('this.y = s.x; this.x = a;'), { isolated: true });
  expect(bad.verified).toEqual([]);
  expect(bad.diagnostics.map((d) => d.message).join('\n')).toMatch(early);
  expect((await check(source('this.x = a; this.y = s.x;'), { isolated: true })).verified).toEqual(['read']);
});

test('a base class without a source can run the members that the class replaces', async () => {
  const source = (member: string) => `declare class B { constructor(); init(): void; }
export class C extends B {
  x = 1;
  y = 0;
  ${member}(): void { this.y = this.x; }
  /** @ensures result === true */
  read(): boolean { return typeof this.y === 'number'; }
}`;
  const bad = await check(source('init'), { ext: 'ts' });
  expect(bad.verified).toEqual([]);
  expect(bad.diagnostics.map((d) => d.message).join('\n')).toMatch(possible);
  expect((await check(source('other'), { ext: 'ts' })).verified).toEqual(['C.read']);
});

test('trusts the fields of a class without a source, and follows a store through super', async () => {
  const contract = '/** @ensures result === true */';
  const source = (base: string, body: string) => `${base}
export class C extends B {
  y: number;
  constructor() { super(); ${body} }
}
${contract}
export function f(c: C): boolean { return typeof c.y === 'number'; }`;
  const read = 'this.y = this.x;';
  const declared = await check(source('declare class B { x: number; constructor(); }', read), { ext: 'ts' });
  expect(declared.verified, JSON.stringify(declared.diagnostics)).toEqual(['f']);
  const written = 'class B { x!: number; set v(n: number) { this.x = n; } }';
  const missing = await check(source(written, `const s = this; this.y = s.x;`), { ext: 'ts' });
  expect(missing.verified).toEqual([]);
  expect(missing.diagnostics.map((d) => d.message).join('\n')).toMatch(early);
  const stored = await check(source(written, `super.v = 1; const s = this; this.y = s.x;`), { ext: 'ts' });
  expect(stored.verified, JSON.stringify(stored.diagnostics)).toEqual(['f']);
});

const inTypeScript = (body: string) => `export class C {
  x: number;
  y: number;
  constructor(a: number) { const s = this; ${body} }
}
/** @ensures result === true */
export function f(c: C): boolean { return typeof c.y === 'number'; }
export class User {
  n = 0;
  /** @ensures result !== result || result <= 0 || result > 0 */
  read(c: C): number { return c.y; }
}
/** @ensures Object.is(result, n) */
export function other(n: number): number { return n; }`;

test('rejects a function and a class that read such an object in TypeScript', async () => {
  const bad = await check(inTypeScript('this.y = s.x; this.x = a;'), { ext: 'ts' });
  expect(bad.verified).toEqual(['other']);
  expect(bad.diagnostics[0]).toMatchObject({ message: expect.stringMatching(early), line: 4 });
  const good = await check(inTypeScript('this.x = a; this.y = s.x;'), { ext: 'ts' });
  expect(good.verified.toSorted()).toEqual(['User.read', 'f', 'other']);
});

test('an augmentation that names such a class spares other code', async () => {
  const source = (hidden: string) => `export class C {
  x: number;
  y: number;
  constructor(a: number) { const s = this; this.y = s.x; this.x = a; }
}
declare global {
  interface Registry {
    c: C;
    ${hidden}
    n: number;
  }
}
/** @ensures result === true */
export function f(r: Registry): boolean { return typeof r.c.y === 'number'; }
/** @ensures Object.is(result, n) */
export function other(n: number): number { return n; }`;
  const report = await check(source(''), { ext: 'ts' });
  expect(report.verified).toEqual(['other']);
  expect(report.diagnostics.map((d) => d.message).join('\n')).toMatch(early);
  // A hidden error there can change the types of all code.
  const hidden = await check(source('// @ts-ignore\n    m: Missing;'), { ext: 'ts' });
  expect(hidden.verified).toEqual([]);
  expect(hidden.diagnostics.map((d) => d.message).join('\n')).toMatch(/suppressions are unsupported/);
});

test.each([
  ['__proto__:null, y:1', 'this[k]=options[k]', 'verified'],
  ['__proto__:null, x:2, y:1', '{this[k]=options[k]}', 'verified'],
  ['__proto__:null, y:1', 'this[k]=options[k]', 'Postcondition failed', 'result === 2'],
  ['__proto__:null, x:1', 'this[k]=options[k]', 'can be undefined'],
  ['__proto__:null, y:1', 'if(a) this[k]=options[k]', 'can be undefined'],
  ['__proto__:null, y:1', 'this[k]=options[a]', 'can be undefined'],
  ['__proto__:null, y:undefined', 'this[k]=options[k]', 'can be undefined'],
  ['__proto__:null, get y(){return 1}', 'this[k]=options[k]', 'can be undefined'],
  ['y:1', 'this[k]=options[k]', 'can be undefined'],
] as const)('computed options {%s} copied with %s (%s)', async (fields, store, outcome, post?: string) => {
  const source = js(
    `const options={${fields}}; for(const k in options) ${store};`,
    '/** @type {number} */\n  y;\n  /** @type {number} */\n  x;',
  );
  const report = await check(post ? source.replace('result !== result || result <= 0 || result > 0', post) : source, {
    isolated: true,
  });
  if (outcome === 'verified') expect(report).toEqual({ verified: ['C.read'], diagnostics: [] });
  else expect(report.diagnostics.map((d) => d.message).join()).toContain(outcome);
});

const unset = /^y can be undefined in a new /;
const number = '@ensures result !== result || result <= 0 || result > 0';
const jsReads = (constructor: string, members = '', after = '') => `export class C {
  constructor(/** @type {number} */ a) { this.x = 1; ${constructor} }
  ${members}
  /** @returns {number}
   * ${number} */
  read() { return this.y; }
  /** @returns {number}
   * @ensures Object.is(result, this.x) */
  other() { return this.x; }
  /** @param {number} v
   * @ensures Object.is(this.x, old(this.x)) */
  put(v) { this.y = v; }
}
${after}`;

describe.each([false, true])('a field that the constructor can leave without a value, isolated: %s', (isolated) => {
  test.each([
    ['is only set in an if', jsReads('if (a > 0) this.y = a;')],
    ['is set after a return', jsReads('if (a > 0) return; this.y = a;')],
    ['is set in all but the last arm', jsReads('if (a > 0) this.y = 1; else if (a < 0) this.y = 2;')],
    ['is set in one arm, and another field in the other', jsReads('if (a > 0) this.y = 1; else this.x = 2;')],
    ['is set in a switch without a default', jsReads('switch (a) { case 1: this.y = 1; break; case 2: this.y = 2; }')],
    ['is not set in one case', jsReads('switch (a) { case 1: break; default: this.y = 2; }')],
    ['is only set by another method', jsReads('', 'init() { this.y = 1; }')],
    ['is declared without a value', jsReads('', '/** @type {number} */\n  y;')],
    [
      'is declared again in a subclass',
      jsReads('this.y = a;', '', 'export class D extends C {\n  /** @type {number} */\n  y;\n}'),
    ],
  ])('is rejected in a method that reads it if it %s', async (_, source) => {
    const { verified, diagnostics } = await check(source, { isolated });
    expect(verified).toEqual(['C.other', 'C.put']);
    expect(diagnostics.map((d) => d.message)).toContainEqual(expect.stringMatching(unset));
  });

  test.each([
    ['both branches', jsReads('if (a > 0) this.y = a; else this.y = 0;')],
    ['every arm', jsReads('if (a > 0) this.y = 1; else if (a < 0) { this.y = 2; } else this.y = 3;')],
    ['every case', jsReads('switch (a) { case 1: this.y = 1; break; case 2: default: this.y = 2; }')],
    ['a method that it calls', jsReads('this.init();', 'init() { this.y = 1; }')],
    ['every path that does not throw', jsReads("if (a > 0) this.y = a; else throw new Error('a');")],
  ])('is read if the constructor sets it in %s', async (_, source) => {
    const { verified } = await check(source, { isolated });
    expect(verified.toSorted()).toEqual(['C.other', 'C.put', 'C.read']);
    const wrong = await check(source.replace(number, '@ensures result > 5'), { isolated });
    expect(wrong.verified.toSorted()).toEqual(['C.other', 'C.put']);
    expect(wrong.diagnostics.map((d) => d.message).join('\n')).not.toMatch(/can be undefined/);
  });
});

// Node leaves `y` without a value for some argument in each of these.
test.each([
  ['a store in one arm', 'a > 0 ? (this.y = 1) : 0;'],
  ['a default of a pattern', 'const { q = (this.y = 1) } = { q: a };'],
  ['a pattern without a value', '({ q: this.y } = {});'],
  ['a store in a loop', 'for (let i = 0; i < a; i++) this.y = 1;'],
  ['a function that is not called', 'const f = () => { this.y = 1; };'],
  ['one of two functions', 'const f = a > 0 ? () => { this.y = 1; } : () => {}; f();'],
  ['an early return in a function', 'const f = () => { if (a > 0) return; this.y = 1; }; f();'],
  ['an early return in a method', 'this.init(a);', 'init(k) { if (k > 0) return; this.y = 1; }'],
  ['a function that always throws', 'const f = a > 9 ? () => { throw a; } : () => {}; f();'],
  ['another object in a variable', 'let s = this; s = { y: 0 }; s.y = 1;'],
  ['a method on another object', 'this.init.call({});', 'init() { this.y = 1; }'],
  ['a method that a field replaces', 'this.init = () => {}; this.init();', 'init() { this.y = 1; }'],
  ['a method that a subclass replaces', 'this.init();', 'init() { this.y = 1; }', 'class D extends C { init() {} }'],
  ['an async method', 'this.init();', 'async init() { await 0; this.y = 1; }'],
  ['a generator', 'this.init();', '*init() { this.y = 1; }'],
  ['a delete', "this.y = 1; Reflect.deleteProperty(this, 'y');"],
  ['a property without a value', "Object.defineProperty(this, 'y', {});"],
  ['a property that can be undefined', "Object.defineProperty(this, 'y', { value: [a].at(9) });"],
  ['a value that a property replaces', "this.y = 1; Object.defineProperty(this, 'y', { value: [a].at(9) });"],
  [
    'a delete in a method, after every field is set',
    'this.y = 1; this.wipe();',
    "wipe() { Reflect.deleteProperty(this, 'y'); }",
  ],
  [
    'a delete after an await',
    'this.y = 1; this.wipe();',
    "async wipe() { await 0; Reflect.deleteProperty(this, 'y'); }",
  ],
  // Another function runs in place of the one that throws, so the constructor goes on.
  ['a call of a function that can be another one', 'const f = a > 9 ? () => { throw a; } : () => {}; f.call(this);'],
  ['a method that throws and that a field replaces', 'this.m = () => {}; this.m();', 'm() { throw 1; }'],
  [
    'a method that throws in the base class of a parameter',
    'reg.add(this);',
    '',
    `class Reg { add(/** @type {C} */ c) { throw new Error('abstract'); } }
class Mem extends Reg { add(/** @type {C} */ c) {} }
/** @type {Reg} */
const reg = new Mem();`,
  ],
  [
    'a method that a subclass replaces, with another name for the class',
    'this.init();',
    'init() { this.y = 1; }',
    'const X = C;\nclass D extends X { init() {} }',
  ],
  [
    'a method that a subclass replaces, with the class in an object',
    'this.init();',
    'init() { this.y = 1; }',
    'const N = { C };\nclass D extends N.C { init() {} }',
  ],
])('does not count %s as a value', async (_, constructor, members = '', after = '') => {
  const source = jsReads(constructor, '/** @type {number} */\n  y;\n  ' + members, after);
  const { verified, diagnostics } = await check(source, { isolated: true });
  expect(verified).not.toContain('C.read');
  expect(diagnostics.map((d) => d.message)).toContainEqual(expect.stringMatching(unset));
});

test('a postcondition can read what the method stores', async () => {
  const source = (body: string, claim = 'Object.is(this.y, v)') => `export class C {
  /** @param {number} v
   * @ensures ${claim} */
  put(v) { ${body} }
}`;
  const verified = async (...args: [string, string?]) => (await check(source(...args), { isolated: true })).verified;
  expect(await verified('this.y = v;')).toEqual(['C.put']);
  expect(await verified('this.y = v + 1;')).toEqual([]);
  expect(await verified('if (v > 0) this.y = v;', 'v > 0 ? this.y === v : true')).toEqual([]);
  expect(await verified('if (v > 0) return; this.y = v;', 'this.y <= 0 || this.y > 0 || this.y !== this.y')).toEqual(
    [],
  );
  expect(await verified('this.y = v;', 'old(this.y) <= 0 || old(this.y) > 0 || old(this.y) !== old(this.y)')).toEqual(
    [],
  );
});

test('a method can read a field after a statement that stores it', async () => {
  const run = async (body: string, claim = 'Object.is(result, v + 1)') => {
    const source = `export class C {
  /** @param {number} v
   * @param {C} c
   * @returns {number}
   * @ensures ${claim} */
  put(v, c) { ${body} }
  get got() { return this.y; }
}`;
    const { verified, diagnostics } = await check(source, { isolated: true });
    return verified.length ? 'verified' : diagnostics.map((d) => d.message.replace(/ in a new .*/, ''));
  };
  expect(await run('this.y = v; return this.y + 1;')).toBe('verified');
  expect(await run('this.y = v; if (v > 0) { return this.y + 1; } return v + 1;')).toBe('verified');
  expect(await run('this.y = v; return this.y;')).toEqual(['Postcondition failed']);
  for (const body of [
    'const o = this.y; this.y = v; return o;',
    'if (v > 0) this.y = v; return this.y;',
    'if (v > 0) { this.y = v; return this.y; } return 1;',
    'this.y = v; return c.y;',
    'this.y = this.y + 1; return 1;',
    // The getter comes later in the file, but it runs first.
    'const o = this.got; this.y = v; return o;',
  ])
    expect([body, await run(body, number.replace('@ensures ', ''))]).toEqual([body, ['y can be undefined']]);
});

test('a field without a type that gets an optional parameter can be undefined', async () => {
  const source = (parameter: string) => `export class C {
  /** @param {number} ${parameter} */
  constructor(b) { this.y = b; }
  /** @returns {number}
   * ${number} */
  read() { return this.y; }
}`;
  expect((await check(source('b'), { isolated: true })).verified).toEqual(['C.read']);
  const { verified, diagnostics } = await check(source('[b]'), { isolated: true });
  expect(verified).toEqual([]);
  expect(diagnostics.map((d) => d.message)).toContainEqual(expect.stringMatching(unset));
});

test.each([
  ['a private field', 'this.#y = b;', '#y'],
  ['a field that the class declares', 'this.y = b;', 'y'],
  ['a logical assignment', 'this.y = 1; this.y &&= b;', 'y', ''],
  ['a logical assignment to a string key', "this.y = 1; this['y'] &&= b;", 'y', ''],
  ['one arm of a conditional', 'this.y = b > 5 ? 1 : b;', 'y', ''],
])(
  'counts an optional parameter in %s as a value that can be undefined',
  async (_, store, field, head = field + ';') => {
    const source = (parameter: string) => `export class C {
  ${head}
  /** @param {number} ${parameter} */
  constructor(b) { ${store} }
  /** @returns {number}
   * ${number} */
  read() { return this.${field}; }
}`;
    expect((await check(source('b'), { isolated: true })).verified).toEqual(['C.read']);
    expect((await check(source('[b]'), { isolated: true })).verified).toEqual([]);
  },
);

test('defineProperty with a shorthand value sets a field if the value cannot be undefined', async () => {
  const source = (value: string) =>
    jsReads(
      `const value = ${value}; Object.defineProperty(this, 'y', { value, writable: true });`,
      '/** @type {number} */\n  y;\n',
    );
  expect((await check(source('a'), { isolated: true })).verified).toContain('C.read');
  expect((await check(source('[a].at(9)'), { isolated: true })).verified).not.toContain('C.read');
});

test('a field without a type that copies a field of another object is as certain as that field', async () => {
  const source = (store: string, from: string, a: string) => `export class C {
  /**
   * @param {C | null} o
   * @param {number} v
   * @param {number} [b]
   */
  constructor(o, v, b) {
    this.a = ${a};
    ${store.replace('from', from)}
  }
  /** @returns {number}
   * ${number} */
  read() { return this.y; }
}`;
  for (const store of ['if (o) { this.y = o.from; } else { this.y = v; }', 'this.y = o ? o.from : v;']) {
    const run = async (from: string, a: string) => (await check(source(store, from, a), { isolated: true })).verified;
    expect(await run('y', 'b')).toEqual(['C.read']);
    expect(await run('a', 'v')).toEqual(['C.read']);
    expect(await run('a', 'b')).toEqual([]);
  }
});

test('a loop invariant can read a field below a statement that stores it', async () => {
  const source = (first: string, claim: string, last = '') => `export class C {
  /** @param {number} v
   * @returns {number}
   * @ensures Object.is(result, v) */
  put(v) {
    ${first}
    let i = 0;
    /** @invariant ${claim}
     * @invariant i >= 0 && i <= 2
     * @decreases 2 - i */
    while (i < 2) { i++; }
    ${last}
    return this.y;
  }
}`;
  const run = async (...args: [string, string, string?]) => {
    const { verified, diagnostics } = await check(source(...args), { isolated: true });
    return verified.length ? 'verified' : diagnostics[0]!.message;
  };
  expect(await run('this.y = v;', 'Object.is(this.y, v)')).toBe('verified');
  expect(await run('this.y = v;', 'this.y === 1')).not.toMatch(unset);
  expect(await run('this.y = v;', 'this.y === 1')).not.toBe('verified');
  expect(await run('', 'this.y <= 0 || this.y > 0 || this.y !== this.y', 'this.y = v;')).toMatch(unset);
});

test('a field that the class neither declares nor sets is an input of an isolated check', async () => {
  const source = jsReads('').replace(/ {2}\/\*\* @param \{number\} v[^]*?\n {2}put.*\n/, '');
  expect((await check(source, { isolated: true })).verified).toEqual(['C.read', 'C.other']);
});

test.each([
  ['a read of this', 'read(): number { return this.y; }'],
  ['a read of a parameter', 'read(c: C): number { return c.y; }'],
  ['a getter', 'read(): number { return this.got; }'],
  ['a method', 'read(): number { return this.get(); }'],
  ['an assignment that calculates', 'read(): number { this.y += 1; return 1; }'],
  ['a value of a field without a type', 'read(): number { return this.part.y; }'],
])('rejects %s of a field that ! declares and nothing sets', async (_, read) => {
  const source = (field: string) => `export class Part { ${field} }
export class C {
  ${field}
  part = new Part();
  get got(): number { return this.y; }
  get(): number { return this.y; }
  /** ${number} */
  ${read}
}`;
  const bad = await check(source('y!: number;'), { ext: 'ts' });
  expect(bad.verified).toEqual([]);
  expect(bad.diagnostics.map((d) => d.message)).toContainEqual(expect.stringMatching(unset));
  expect((await check(source('y: number = 1;'), { ext: 'ts' })).verified).toEqual(['C.read']);
});

test.each([
  ['@requires this.y >= 0', '@ensures result === 1', '1'],
  // Both sides of the comparison are false for undefined.
  ['@requires !(this.y <= 0 || this.y > 0) && this.y === this.y', '@ensures result === 1', '2'],
  ['@requires true', '@ensures this.y <= 0 || this.y > 0 || this.y !== this.y', '1'],
])('rejects a contract that reads such a field: %s', async (requires, ensures, value) => {
  const source = `export class C {
  y!: number;
  /** ${requires}
   * ${ensures} */
  read(): number { return ${value}; }
}`;
  const { verified, diagnostics } = await check(source, { ext: 'ts' });
  expect(verified).toEqual([]);
  expect(diagnostics.map((d) => d.message)).toContainEqual(expect.stringMatching(unset));
});

test('trusts an abstract field, and looks at the class that declares it', async () => {
  const source = (field: string) => `export abstract class C {
  abstract y: number;
  /** ${number} */
  read(): number { return this.y; }
}
export class D extends C { ${field} }`;
  expect((await check(source('y = 1;'), { ext: 'ts' })).verified).toEqual(['C.read']);
  expect((await check(source('y!: number;'), { ext: 'ts' })).verified).toEqual([]);
});

describe('a method and a class with an early read in a namespace', () => {
  const files = {
    'early.ts': `export class Early {
  width!: number;
  constructor(options: { width?: number }) { this.update(options); }
  update(options: { width?: number }) { this.width = options.width ?? this.width; }
}`,
    'mixins.d.ts': `declare global {
  namespace Mix {
    interface Other { early: import('./early.ts').Early }
    interface Point {}
    interface Chained extends Other {}
    type Alias = Other['early'];
    interface Free { free: number }
    namespace Inner { interface Deep { early: Alias } interface Clear { free: number } }
    const table: { early: import('./early.ts').Early };
    const count: number;
  }
}
export {};`,
  };
  async function run(point: string, more: Record<string, string> = {}) {
    const folder = join(directory, String(++count));
    mkdirSync(folder);
    const all: Record<string, string> = { ...files, 'point.ts': point, ...more };
    for (const [name, text] of Object.entries(all)) writeFileSync(join(folder, name), text + '\n');
    const report = await verify(Object.keys(all).map((name) => join(folder, name)));
    const messages = report.diagnostics.map((d) => d.message);
    return {
      verified: report.verified,
      messages: messages.filter((m) => !m.startsWith('Unsupported top-level class')),
    };
  }
  const point = (parameter: string, body = 'return 1;', before = '') => `${before}
export class Point {
  x = 0;
  /** @ensures result === 1 */
  one(): number { return 1; }
}
/** ${number} */
export function read(${parameter}): number { ${body} }`;

  test.each([
    [
      'an empty interface that the class extends',
      point('a: number', 'return a;', 'export interface Point extends Mix.Point {}'),
    ],
    ['a parameter', point('o: Mix.Free', 'return o.free;')],
    ['a namespace in a namespace', point('o: Mix.Inner.Clear', 'return o.free;')],
    ['an indexed access type', point("o: Mix.Free['free']", 'return o;')],
  ])('does not connect them through another interface: %s', async (_, source) => {
    const { verified, messages } = await run(source);
    expect(messages).toEqual([]);
    expect(verified).toEqual(expect.arrayContaining(['Point.one', 'read']));
  });

  const w = 'return o.early.width;';
  test.each([
    ['an interface', point('o: Mix.Other', w), {}],
    ['an interface that extends it', point('o: Mix.Chained', w), {}],
    ['an interface of the file that extends it', point('o: Own', w, 'interface Own extends Mix.Other {}'), {}],
    ['a namespace in a namespace', point('o: Mix.Inner.Deep', w), {}],
    ['an indexed access type', point("o: Mix.Other['early']", 'return o.width;'), {}],
    ['a type alias', point('o: Mix.Alias', 'return o.width;'), {}],
    ['an intersection', point('o: Mix.Point & Mix.Other', w), {}],
    ['a mapped type', point("o: Pick<Mix.Other, 'early'>", w), {}],
    ['typeof a constant', point('o: typeof Mix.table', w), {}],
    ['typeof the namespace', point('o: typeof Mix', 'return o.table.early.width;'), {}],
    ['an alias of the interface', point('o: Short', w, 'import Short = Mix.Other;'), {}],
    ['a pattern', point('{ early }: Mix.Other', 'return early.width;'), {}],
    [
      'an interface merged in the same namespace',
      point('o: Mix.Point', w),
      { 'more.d.ts': "declare global { namespace Mix { interface Point { early: Other['early'] } } }\nexport {};" },
    ],
    [
      'an interface that a file adds to another module',
      point('o: Holder', w, "import type { Holder } from './holder.ts';"),
      {
        'holder.ts': 'export interface Holder { free: number }',
        'more.d.ts': "declare module './holder.ts' { interface Holder extends Mix.Other {} }\nexport {};",
      },
    ],
    [
      'an interface merged with a namespace',
      point('o: Both.Part', w),
      {
        'more.d.ts':
          'declare interface Both { free: number }\ndeclare namespace Both { interface Part extends Mix.Other {} }',
      },
    ],
    ['an interface merged with a class', point('o: Point', w, 'export interface Point extends Mix.Other {}'), {}],
  ])('stops a function that reads the field: %s', async (_, source, more) => {
    const { verified, messages } = await run(source, more);
    expect(verified).not.toContain('read');
    expect(messages).toEqual(expect.arrayContaining([expect.stringMatching(early)]));
  });
});

describe('a value that TypeScript does not see is missing', () => {
  const claim = '/** @ensures result !== result || result <= 0 || result > 0 */\n';
  const member = claim + 'read(): number { return this.y; }\n';
  const reader = claim + 'export function get(c: C): number { return c.y; }\n';
  const cls = (code: string) => `export class C { ${code}\n${member}}\n${reader}`;
  test.each([
    ['undefined!', cls('y: number = undefined!;')],
    ['a conditional replacement', cls('y: number = undefined!; constructor(a: boolean) { if (a) this.y = 1; }')],
    ['undefined as any', cls('y: number = undefined as any;')],
    ['null!', cls('y: number = null!;')],
    ['two casts', cls('y: number = undefined as unknown as number;')],
    ['void 0', cls('y: number = void 0 as any;')],
    ['a store in the constructor', cls('y: number; constructor() { this.y = undefined!; }')],
    ['one arm', cls('y: number; constructor(a: boolean) { this.y = a ? 1 : undefined!; }')],
    ['a later store in the constructor', cls('y: number = 1; constructor() { this.y = undefined!; }')],
    ['a field that the constructor deletes', cls('y: number = 1; constructor() { delete (this as any).y; }')],
  ])('rejects %s', async (_, source) => {
    const { verified, diagnostics } = await check(source, { ext: 'ts' });
    expect(verified).toEqual([]);
    expect(diagnostics.map(({ message }) => message)).toContainEqual(
      expect.stringMatching(/hides that the value is missing|y can be undefined in a new C/),
    );
  });

  test.each([
    ['a store that follows', cls('y: number = undefined!; constructor() { this.y = 1; }')],
    ['another field', cls('y: number = 1; z: number = undefined!;')],
  ])('accepts %s', async (_, source) => {
    expect((await check(source, { ext: 'ts' })).verified.toSorted()).toEqual(['C.read', 'get']);
  });

  test('rejects a method after a store in another method, and not one that reads another field', async () => {
    const other = claim + 'other(): number { return this.z; }\n';
    const code = (value: string) => `export class C { y: number = 1; z: number = 1; stop() { this.y = ${value}; }
${member}${other}}\n`;
    expect((await check(code('undefined!'), { ext: 'ts' })).verified).toEqual(['C.other']);
    expect((await check(code('2'), { ext: 'ts' })).verified).toEqual(['C.read', 'C.other']);
    const outside = (await check(code('2') + 'class D { constructor(c: C) { c.y = null!; } }', { ext: 'ts' })).verified;
    expect(outside).toEqual(['C.other']);
  });

  const shape = 'export interface S { y: number }\n';
  const get = claim + 'export function get(s: S): number { return s.y; }\n';
  const box = 'export class Box { s: S = new C();\n' + claim + 'read(): number { return this.s.y; } }\n';
  const uses: [name: string, code: string, name: string][] = [
    ['an argument', shape + get + 'export const v = get(new C());\n', 'get'],
    ['a field of a class', shape + box, 'Box.read'],
    ['an alias of a type', 'type S = { y: number };\n' + box, 'Box.read'],
    [
      'a type without a name',
      claim + 'export function get(s: { y: number }): number { return s.y; }\nexport const v = get(new C());\n',
      'get',
    ],
    ['a result', shape + get + 'export const make = (): S => new C();\n', 'get'],
    ['an array', shape + get + 'const all: C[] = [];\nexport const v = (f: (s: S[]) => void) => f(all);\n', 'get'],
    ['a cast', shape + get + 'export const v = (c: C) => c as S;\n', 'get'],
    [
      'two steps',
      shape +
        'interface T { y: number; z: number }\nexport const t: T = new C();\n' +
        get +
        'export const v = get(t);\n',
      'get',
    ],
    [
      'an interface that extends it',
      shape + 'interface T extends S { z: number }\nexport const t: T = new C();\n' + get,
      'get',
    ],
  ];
  test.each(uses)('an object behind an interface: %s', async (_, code, name) => {
    const verdict = async (field: string) =>
      (await check(`class C { ${field}; z: number = 1 }\n${code}`, { ext: 'ts' })).verified;
    expect(await verdict('y!: number')).toEqual([]);
    expect(await verdict('y: number = 1')).toEqual([name]);
  });

  test('an interface that no such object gets', async () => {
    const code = `class C { y!: number }\nexport const c = new C();\n${shape}${get}export const v = get({ y: 1 });\n`;
    expect((await check(code, { ext: 'ts' })).verified).toEqual(['get']);
  });

  test('an imported interface', async () => {
    const verdict = async (field: string) => {
      const folder = join(directory, String(++count));
      mkdirSync(folder);
      writeFileSync(join(folder, 's.ts'), shape);
      writeFileSync(
        join(folder, 'm.ts'),
        `import type { S as T } from './s.js';\nclass C { ${field} }\n${box.replace('s: S', 's: T')}`,
      );
      return (await verify([join(folder, 'm.ts')])).verified;
    };
    expect(await verdict('y!: number')).toEqual([]);
    expect(await verdict('y: number = 1')).toEqual(['Box.read']);
  });
});

describe('a member without a contract that only tests a field', () => {
  const late = '\n /** @type {Root} */\n this.late = new Root();';
  const classes = (init: string, body: string, use = 'e.init();') => `export class Root {
  constructor() {
    /** @type {number} */
    this.n = 0; }
}
export class Early extends Root {
  constructor() { super(); ${body} }
  ${init}
}
export class Other {
  constructor() {
    /** @type {number} */
    this.q = 1; }
  /** @param {Early} e
   * @returns {void}
   * @requires e.n === 0
   * @ensures e.n === 0 */
  use(e) { ${use} }
}`;
  const testsLate = 'init() { if (this.late === undefined) this.n = 3; }';
  const call = 'new Other().use(this);';
  describe.each([false, true])('isolated: %s', (isolated) => {
    test.each([
      ['=== undefined', testsLate],
      ['== null', 'init() { if (this.late == null) this.n = 3; }'],
      ['!', 'init() { if (!this.late) this.n = 3; }'],
      ['another member', 'init() { this.more(); }\n more() { if (this.late === undefined) this.n = 3; }'],
    ])('rejects a proof that takes it in: %s', async (_, init) => {
      const { verified, diagnostics } = await check(classes(init, call + late), { isolated });
      expect(verified).toEqual([]);
      expect(diagnostics.map(({ message }) => message)).toContainEqual(expect.stringMatching(early));
      expect((await check(classes(init, late + call), { isolated })).verified).toEqual(['Other.use']);
    });

    test('accepts one that only the constructor calls', async () => {
      expect((await check(classes(testsLate, 'this.init();' + late), { isolated })).verified).toEqual(['Other.use']);
      // The first call has a contract around it, and the second does not.
      expect((await check(classes(testsLate, 'this.init();' + call + late), { isolated })).verified).toEqual([]);
    });
  });

  test('rejects one that has to keep the invariant of its class', async () => {
    const code = (body: string) => `/** @invariant this.n >= 0 */
export class A {
  constructor() {
    /** @type {number} */
    this.n = 0;
    ${body} }
  /** @returns {number}
   * @ensures result >= 0 */
  get() { return this.n; }
  init() { if (this.late === undefined) this.n = -1; }
}
export class Root { constructor() {
    /** @type {number} */
    this.z = 1; } }`;
    expect((await check(code('this.init();' + late))).verified).toEqual([]);
    expect((await check(code(late))).verified).toEqual(['A.constructor', 'A.get', 'A.init']);
  });
});

// What the walk finds only by its type can be other code, or not run at all. So a store in it does not count.
test.each([
  ['a default that takes the place of a field', `${S} const { x = (s.x = 1) } = this; this.y = s.x; this.x = a;`, ''],
  ['a test with typeof', `if (typeof (this.y && this.x) !== 'number') this.x = 1; this.y = this.x;`, ''],
  [
    'the object as a result',
    `${S} const pick = () => (a > 5 ? s : new D()); pick().x = 1; this.y = s.x; this.x = a;`,
    'class D { x = 5; }',
  ],
  [
    'a function that a function returns',
    `${S} const make = () => (a > 5 ? () => { s.x = 1; } : () => {}); make()(); this.y = s.x; this.x = a;`,
    '',
  ],
  [
    'another class',
    `${S} const make = (/** @type {new () => object} */ K) => new K(); make(class { constructor() { s.x = 1; } }); this.y = s.x; this.x = a;`,
    '',
  ],
  ['the default of a parameter', `${S} const f = (b = (s.x = 1)) => b; f(2); this.y = s.x; this.x = a;`, ''],
  [
    'a default in the pattern of a parameter',
    `${S} const f = ({ b = (s.x = 1) }) => b; f({ b: 2 }); this.y = s.x; this.x = a;`,
    '',
  ],
  [
    'a variable that a function gives a parameter',
    `/** @type {any} */ let t; const f = (/** @type {{ x: number }} */ o) => { t = o; }; const l = [f]; f(this); l[0]({ x: 1 }); t.x = a; this.y = this.x; this.x = a;`,
    '',
  ],
  [
    'a function that a parameter gives a variable',
    `/** @type {any} */ let g; const f = (/** @type {() => void} */ h, /** @type {number} */ n) => { g = h; if (n > 0) f(() => {}, n - 1); }; f(() => { this.x = 1; }, 1); g(); this.y = this.x; this.x = a;`,
    '',
  ],
  [
    'a function that is made in another call',
    `/** @type {any} */ let g; const f = (/** @type {{ x: number }} */ o, /** @type {number} */ n) => { if (n === 1) g = () => { o.x = 1; }; }; f({ x: 1 }, 1); f(this, 0); g(); this.y = this.x; this.x = a;`,
    '',
  ],
  [
    'a function with a constant of another call',
    `/** @type {any} */ let g; const f = (/** @type {{ x: number }} */ o, /** @type {number} */ n) => { const t = o; if (n === 1) g = () => { t.x = 1; }; }; f({ x: 1 }, 1); f(this, 0); g(); this.y = this.x; this.x = a;`,
    '',
  ],
])('does not count a store in %s', async (_, body, before) => {
  const report = await check(js(body, '/** @type {number} */\nx;\n/** @type {number} */\ny;', before));
  expect(report.verified).toEqual([]);
  expect(report.diagnostics.map((d) => d.message).join('\n')).toMatch(early);
});

test('an early read leaves a receiver-independent base and sibling checkable', async () => {
  const folder = join(directory, String(++count));
  mkdirSync(folder);
  const base = join(folder, 'base.js');
  const counter = join(folder, 'counter.js');
  const earlyFile = join(folder, 'early.js');
  writeFileSync(
    base,
    `export class Base {
  /** @returns {number}
   * @ensures result === 1 */
  one() { return 1; }
}
`,
  );
  const sibling = `import { Base } from './base.js';
export class Counter extends Base {
  /** @returns {number}
   * @ensures result === 2 */
  two() { return this.one() + 1; }
}
`;
  writeFileSync(counter, sibling);
  const source = `import { Base } from './base.js';
export class Google extends Base {
  constructor() {
    super();
    /** @type {string} */
    this.previous_;
    this.start_();
  }
  start_() {
    /** @type {string} */
    this.text_ = this.fetch_();
  }
  /** @returns {string} */
  fetch_() { return this.previous_; }
}
`;
  writeFileSync(earlyFile, source);
  const run = () => verify([base, counter, earlyFile]);
  const right = await run();
  expect(right.verified).toEqual(['Base.one', 'Counter.two']);
  writeFileSync(counter, sibling.replace('result === 2', 'result === 3'));
  const wrong = await run();
  expect(wrong.diagnostics.map((d) => d.message)).toContain('Postcondition failed');
  writeFileSync(counter, sibling);
  writeFileSync(earlyFile, source.replace('constructor() {', 'one() { return 0; } constructor() {'));
  const bad = await run();
  expect(bad.verified).not.toContain('Counter.two');
  expect(bad.diagnostics.map((d) => d.message).join()).toMatch(early);
});

test('takes no longer for a chain of calls', async () => {
  const report = await check(js(`const t = 'a'${'.trim()'.repeat(40)}; this.x = a; this.y = this.x;`));
  expect(report.verified).toEqual(['C.read']);
});

test.each([
  ['a variable without a first value', 'let self; self = this; self.x = a; this.y = this.x;'],
  [
    'a store in each of two functions',
    `${S} const g = a > 5 ? () => { s.x = 1; } : () => { s.x = 2; }; g(); this.y = s.x;`,
  ],
  [
    'a list that gets the object',
    'registry.push(this); this.y = a; this.x = a;',
    '/** @type {C[]} */\n const registry = [];',
  ],
])('accepts %s', async (_, body, before = '') => {
  const report = await check(js(body, '/** @type {number} */\nx;\n/** @type {number} */\ny;', before));
  expect(report.verified, JSON.stringify(report.diagnostics)).toEqual(['C.read']);
});

test('an unused inherited call does not connect an isolated setter to an early read on a sibling', async () => {
  // Use receiver state so a checked call depends on the base. A literal-only
  // base is independent even if the caller uses the return value.
  const source = `class Events {
    dispatch() { return this.copy; }
  }
  class Early extends Events {
    constructor() { super(); this.copy = this.late; this.late = 1; }
  }
  export class Group extends Events {
    constructor() {
      super();
      /** @type {string} */
      this.name = '';
    }
    dispose() { this.dispatch(); }
    /** @param {string} name
     * @returns {Group}
     * @ensures result === this
     * @ensures this.name === name */
    setName(name) { this.name = name; return this; }
  }`;
  const run = (s: string) => check(s, { isolated: true });
  const ok = await run(source);
  expect(ok.verified, JSON.stringify(ok.diagnostics)).toEqual(['Group.setName']);
  const read = await run(
    source.replace(
      'dispose() {',
      `/** @returns {string}
     * @ensures result === this.name */
    read() { return this.name; }
    dispose() {`,
    ),
  );
  expect(read.verified.toSorted()).toEqual(['Group.read', 'Group.setName']);
  const literal = await run(
    source.replace('return this.copy;', 'return 1;').replace('this.name = name;', 'this.dispatch(); this.name = name;'),
  );
  expect(literal.verified).toEqual(['Group.setName']);
  const wrong = await run(source.replace('this.name === name', 'this.name !== name'));
  expect(wrong.diagnostics.map((d) => d.message)).toContain('Postcondition failed');
  for (const bad of [
    source.replace('this.name = name;', 'this.dispatch(); this.name = name;'),
    source.replace('this.name = name;', 'const self = this; self.dispose(); this.name = name;'),
    source.replace('this.name = name;', 'super.dispatch(); this.name = name;'),
    source.replace("this.name = '';", "this.oops = this.name; this.name = '';"),
    source.replace('dispose() { this.dispatch(); }', 'dispose() { this.value = this.dispatch(); }'),
  ]) {
    const result = await run(bad);
    expect(result.verified).toEqual([]);
    expect(result.diagnostics.map((d) => d.message).join()).toMatch(early);
  }
});

test('a class that is refused because of another file has its problem there', async () => {
  const folder = join(directory, String(++count));
  mkdirSync(folder);
  const cls = (name: string) => `export class ${name} {
  constructor() { this.n = 0; }
  /** @returns {number}
   * @ensures Object.is(result, this.n) */
  get() { return this.n; }
}
`;
  const derived = `import { Root } from './root.js';
export class Early extends Root {
  constructor() {
    super();
    this.m = this.late;
    this.late = 1;
  }
}
`;
  const files = ['root.js', 'main.js'].map((name) => join(folder, name));
  writeFileSync(files[0]!, cls('Root'));
  // The rewritten main.js has fewer lines than the read has in the original.
  writeFileSync(files[1]!, `import './root.js';\n${'//\n'.repeat(20)}${derived}${cls('Other')}`);
  for (const isolated of [true, false]) {
    const { verified, diagnostics } = await verify(files, { isolated });
    expect(verified).toEqual(['Other.get']);
    expect(diagnostics.filter((d) => early.test(d.message))).toMatchObject([{ file: files[1], line: 26 }]);
  }
});

test.each<[name: string, body: string, members?: string]>([
  ['a constant for the object', 'const self = this; self.x = a; this.y = this.x;'],
  ['a variable that is null first', 'let t = null; t = this; t.x = a; this.y = this.x;'],
  [
    'a function that is written later',
    '/** @type {any} */ let f; f = () => { this.x = a; }; f(); this.y = this.x;',
    '/** @type {number} */\nx;\n/** @type {number} */\ny;',
  ],
  ['a function with a constant for the object', 'const t = this; const f = () => { t.x = a; }; f(); this.y = this.x;'],
  ['two writes of the object', 'let t; if (a > 5) t = this; else t = this; t.x = a; this.y = this.x;'],
  [
    'a method that gets two objects',
    'this.fill(this); this.fill({ x: 1 }); this.y = this.x;',
    'fill(/** @type {{ x: number }} */ o) { const t = o; t.x = 1; }',
  ],
  [
    'a function in a field',
    'this.f = () => { this.x = 1; }; this.f(); this.y = this.x;',
    'f = () => {};\n/** @type {number} */\nx;\n/** @type {number} */\ny;',
  ],
])('accepts a store through %s', async (_, body, members) => {
  const { verified, diagnostics } = await check(js(body, members), { isolated: true });
  expect(verified, JSON.stringify(diagnostics)).toContain('C.read');
});

test('counts what a tag stores only if it certainly gets the object', async () => {
  const source = (code: string) => `type D = { x: number; tag(s: TemplateStringsArray): void };
const other = (): D => ({ x: 0, tag(s) { this.x = s.length; } });
export class C {
  x: number;
  y: number;
  constructor(a: number) { let t: D = this; ${code} t.tag\`k\`; const q = this; this.y = q.x; this.x = a; }
  tag(s: TemplateStringsArray): void { this.x = s.length; }
  /** @ensures result !== result || result <= 0 || result > 0 */
  read(): number { return this.y; }
}`;
  expect((await check(source(''), { ext: 'ts' })).verified).toContain('C.read');
  const report = await check(source('const l = [() => { t = other(); }]; l[0]!();'), { ext: 'ts' });
  expect(report.diagnostics.map((d) => d.message).join('\n')).toMatch(early);
});

test('many classes with dictionaries take no factorial time', async () => {
  const cls = (_: unknown, i: number) => `export class D${i} {
  h${i}: Record<string, () => void> = {}; g${i}: Record<string, () => void> = {}; x: number = 0; y: number;
  constructor() { this.init${i}(); this.y = this.x; }
  init${i}(): void { this.x = 1; }
  on(k: string, f: () => void): void { this.h${i}[k] = f; this.g${i}[k] = f; }
}`;
  const source = Array.from({ length: 100 }, cls).join('\n');
  const last = `export class C { y!: number; constructor() { this.init(); } init(): void { this.y = 1; }
  /** @ensures result !== result || result <= 0 || result > 0 */
  read(): number { return this.y; } }`;
  expect((await check(`${source}\n${last}`, { ext: 'ts' })).verified).toContain('C.read');
}, 60_000);

test('methods that call each other with new functions take no exponential time', async () => {
  const members = Array.from(
    { length: 12 },
    (_, i) =>
      `m${i}(/** @type {() => void} */ f) { if (this.k > ${i}) { this.m${(i + 1) % 12}(() => { this.k = ${i}; f(); }); this.m${(i + 2) % 12}(f); } f(); }`,
  );
  const body = 'this.m0(() => { this.x = 1; }); this.x = a; this.y = this.x;';
  expect((await check(js(body, 'k = 0; ' + members.join('\n')))).verified).toContain('C.read');
}, 60_000);

// The walk runs the first function, which sets x, but Node runs the second one.
const setX = '(): void => { this.x = 1; }';
const nothing = '(): void => {}';
const fieldF = 'f: () => void;';
const putX = 'put(): void { this.x = 1; }';
const dict = 'Record<string, () => void>';
const inOneCall = (made: string, before = '') =>
  `let f: (() => void) | undefined; const g = (h: () => void, n: number): void => { ${before} if (n === 1) f = ${made}; }; g(${nothing}, 1); g(${setX}, 0); f!();`;
const typed = (body: string, members = '', before = '', heir = '', params = '') => `${before}
export class C${heir && ' extends B'} {
  x: number;
  y: number;
  ${members}
  constructor(a: number${params}) { ${heir && 'super();'} ${body} }
  /** @ensures result !== result || result <= 0 || result > 0 */
  read(): number { return this.y; }
}`;
test.each<[name: string, body: string, members?: string, before?: string, heir?: string]>([
  ['a store in an object', `const o = { f: ${setX} }; o.f = ${nothing}; o.f();`],
  ['a pattern', `const o = { f: ${setX} }; [o.f] = [${nothing}]; o.f();`],
  [
    'another name of an object',
    `const o = { f: ${setX} }; const l: { f: () => void }[] = [o]; l[0]!.f = ${nothing}; o.f();`,
  ],
  ['one of two objects', `const o = a > 5 ? { f: ${setX} } : { f: ${nothing} }; o.f();`],
  ['another object in a variable', `let o = { f: ${setX} }; o = { f: ${nothing} }; o.f();`],
  [
    'an element access',
    `this.f = ${setX}; const l: { f: () => void }[] = [this]; l[0]!['f'] = ${nothing}; this.f();`,
    fieldF,
  ],
  [
    'a calculated key',
    `this.f = ${setX}; for (const k of ['f'] as ('f' | 'g')[]) this[k] = ${nothing}; this.f();`,
    `${fieldF} g: () => void = () => {};`,
  ],
  [
    'Object.assign with an optional property',
    `this.f = ${setX}; const p: { f?: () => void } = { f: ${nothing} }; Object.assign(this, p); this.f();`,
    fieldF,
  ],
  [
    'Object.assign by another name',
    `this.f = ${setX}; Object.assign([this][0]!, { f: ${nothing} }); this.f();`,
    fieldF,
  ],
  ['Reflect.set', `this.f = ${setX}; Reflect.set(this, 'f', ${nothing}); this.f();`, fieldF],
  [
    'a list',
    `this.f = ${setX}; const l: (() => void)[] = [(): void => { this.f = ${nothing}; }]; l[0]!(); this.f();`,
    fieldF,
  ],
  [
    'a method of the base class',
    `this.f = ${setX}; const l: (() => void)[] = [(): void => this.reset()]; l[0]!(); this.f();`,
    '',
    'class B { f: () => void = () => {}; reset(): void { this.f = () => {}; } }',
    'B',
  ],
  [
    'a store that replaces the initializer',
    `const l: (() => void)[] = [(): void => { this.f = ${nothing}; }]; l[0]!(); this.f();`,
    `f: () => void = ${setX};`,
  ],
  ['Object.assign that replaces a method', `Object.assign([this][0]!, { put: ${nothing} }); this.put();`, putX],
  [
    'a key that replaces a method',
    `const k: string = 'put'; (this as unknown as Record<string, () => void>)[k] = ${nothing}; this.put();`,
    putX,
  ],
  ['bind with another object', 'this.put = this.put.bind({ x: 1 } as this); this.put();', putX],
  [
    'a derived class of a helper',
    'const h: H = new K(); h.set(this);',
    '',
    'class H { set(o: { x: number }): void { o.x = 1; } }\nclass K extends H { override set(): void {} }',
  ],
  ['a parameter of an earlier call', inOneCall('(): void => { h(); }')],
  ['a constant of an earlier call', inOneCall('(): void => { k(); }', 'const k = h;')],
  [
    'a parameter that a nested function passes on',
    inOneCall('(): void => { r(h); }', 'const r = (k: () => void): void => k();'),
  ],
  [
    'a parameter of a call that a list makes',
    `let f: (() => void) | undefined; const g = (h: () => void): void => { f = (): void => { h(); }; }; const l: ((h: () => void) => void)[] = [g]; g(${setX}); l[0]!(${nothing}); f!();`,
  ],
  [
    'a parameter of a call in the call',
    `let f: (() => void) | undefined; const g = (h: () => void, n: number): void => { f = (): void => { h(); }; if (n > 0) g(${nothing}, n - 1); }; g(${setX}, 1); f!();`,
  ],
  [
    'a tag of an earlier call',
    `let f: (() => void) | undefined; const g = (h: (l: TemplateStringsArray) => void, n: number): void => { if (n === 1) f = (): void => { h\`k\`; }; }; g(${nothing}, 1); g(${setX}, 0); f!();`,
  ],
  [
    'an argument that is one of two functions',
    `const s = ${setX}; const g = (h: () => void): void => h(); if (a > 5) g(s); g(a > 5 ? s : ${nothing});`,
  ],
  [
    'the default of a parameter',
    `let f: (() => void) | undefined; if (a > 100) f = ${setX}; this.run(f);`,
    `run(h: () => void = ${nothing}): void { h(); }`,
  ],
  [
    'the default of a parameter for an object',
    'let t: { x: number } | undefined; if (a > 100) t = this; const g = (o = { x: 0 }): void => { o.x = 1; }; g(t);',
  ],
  [
    'the initializer of a derived class',
    'this.init();',
    'override init: () => void = list[0]!;',
    `const list = [${nothing}];\nabstract class B { abstract x: number; init: () => void = ${setX}; }`,
    'B',
  ],
  [
    'Object.assign in a helper with type parameters',
    `extend(this as C, { put: ${nothing} }); this.put();`,
    putX,
    'const extend = <T extends object>(o: T, p: Partial<T>): T => Object.assign(o, p);',
  ],
  [
    'a store in a helper with type parameters',
    `put(this as C, 'put', ${nothing}); this.put();`,
    putX,
    'const put = <T, K extends keyof T>(o: T, k: K, value: T[K]): void => { o[k] = value; };',
  ],
  [
    'a loop in a helper with type parameters',
    `extend(this as C, { put: ${nothing} }); this.put();`,
    putX,
    'const extend = <T extends object>(o: T, p: Partial<T>): void => { for (const k in p) o[k] = p[k]!; };',
  ],
  [
    'Object.defineProperty in a helper',
    `put(this, 'put', ${nothing}); this.put();`,
    putX,
    'const put = <T>(o: object, k: string, value: T): void => { Object.defineProperty(o, k, { value }); };',
  ],
  [
    'Reflect.set in a helper',
    `put(this, 'put', ${nothing}); this.put();`,
    putX,
    'const put = <T>(o: object, k: string, value: T): void => { Reflect.set(o, k, value); };',
  ],
  [
    'Object.assign under another name',
    `set([this][0]!, { put: ${nothing} }); this.put();`,
    putX,
    'const { assign: set } = Object;',
  ],
  [
    'a pattern that gives a setter a function',
    `const l = [${setX}]; l[0] = ${nothing}; [this.run] = l;`,
    'set run(h: () => void) { h(); }',
  ],
  [
    'a store under a calculated key of the object with another type',
    `(this as unknown as Record<string, () => void>)['pu' + 't'] = ${nothing}; this.put();`,
    putX,
  ],
  [
    'a store into a dictionary that is the object',
    `this.all = this as unknown as Record<string, () => void>; this.all['pu' + 't'] = ${nothing}; this.put();`,
    `all: Record<string, () => void> = {}; ${putX}`,
  ],
  [
    'a store into a dictionary that a calculated key makes the object',
    `(this as unknown as Record<string, unknown>)['al' + 'l'] = this; this.all['pu' + 't'] = ${nothing}; this.put();`,
    `all: Record<string, () => void> = {}; ${putX}`,
  ],
  [
    'a store into a dictionary that a derived class makes the object',
    `this.on('put', ${nothing}); this.put();`,
    `override all: ${dict} = this as unknown as ${dict}; ${putX}`,
    `class B { all: ${dict} = {}; on(k: string, f: () => void): void { this.all[k] = f; } }`,
    'B',
  ],
  [
    'a store into a dictionary that a literal makes the object',
    `const h = { all: this as unknown as ${dict} }; h.all['pu' + 't'] = ${nothing}; this.put();`,
    `${putX}`,
  ],
  [
    'a store into a dictionary that Reflect.set makes the object',
    `Reflect.set(this, 'al' + 'l', this); this.all['pu' + 't'] = ${nothing}; this.put();`,
    `all: ${dict} = {}; ${putX}`,
  ],
  [
    'a store into a dictionary that another object has under the same name',
    `const r: { all: Record<string, unknown> } = { all: this as unknown as Record<string, unknown> }; r.all['al' + 'l'] = this; this.all['pu' + 't'] = ${nothing}; this.put();`,
    `all: ${dict} = {}; ${putX}`,
  ],
  [
    'a store into a dictionary of a parameter',
    `const on = (d: ${dict}, k: string): void => { d[k] = ${nothing}; }; on(this as unknown as ${dict}, 'put'); this.put();`,
    `${putX}`,
  ],
  [
    'a value of type Function',
    `put(this, 'put', ${nothing}); this.put();`,
    `${putX}`,
    `const put = (o: object, k: string, f: Function): void => { (o as Record<string, Function>)[k] = f; };`,
  ],
  [
    'a value of a type parameter that extends Function',
    `put(this, 'put', ${nothing}); this.put();`,
    `${putX}`,
    `const put = <T extends Function>(o: object, k: string, f: T): void => { (o as Record<string, T>)[k] = f; };`,
  ],
  [
    'a record of values of type Function',
    `const p: Record<string, Function> = { put: ${nothing} }; Object.assign(this, p); this.put();`,
    `${putX}`,
  ],
  [
    'Object.defineProperty with a value of type Function',
    `put(this, 'put', ${nothing}); this.put();`,
    `${putX}`,
    `const put = (o: object, k: string, value: Function): void => { Object.defineProperty(o, k, { value }); };`,
  ],
  [
    'a value of type any in a place for functions',
    `const f: any = ${nothing}; (this as unknown as ${dict})['pu' + 't'] = f; this.put();`,
    `${putX}`,
  ],
  [
    'the default of a parameter for a function that bind may not make',
    `let f: (() => void) | undefined; if (a > 100) f = ${setX}; this.run(f?.bind(this));`,
    `run(h: () => void = ${nothing}): void { h(); }`,
  ],
  ['Reflect.set with a receiver', `Reflect.set({}, 'put', ${nothing}, this); this.put();`, `${putX}`],
  [
    'Object.assign with a list of arguments',
    `const l: [C, object] = [this, { put: ${nothing} }]; Object.assign(...l); this.put();`,
    `${putX}`,
  ],
  [
    'a dictionary from a void callback that returns this',
    `const get: () => void = () => this; this.all = get(); (this.all as unknown as ${dict})['pu' + 't'] = ${nothing}; this.put();`,
    `all: void; ${putX}`,
  ],
  [
    'a spread in the conditional initializer of a variable',
    `const p: ${dict} = { put: ${nothing} }; const all = a > 100 ? { size: 2 } : { size: 1, ...p }; Object.assign(this, all); this.put();`,
    putX,
  ],
  ['another prototype', `Object.setPrototypeOf(this, { put: ${nothing} }); this.put();`, `${putX}`],
  [
    'a spread of any functions in an object literal',
    `const p: ${dict} = { put: ${nothing} }; Object.assign(this, { size: 1, ...p }); this.put();`,
    putX,
  ],
  [
    'a spread in one of two object literals',
    `const p: ${dict} = { put: ${nothing} }; Object.assign(this, a > 100 ? {} : { size: 1, ...p }); this.put();`,
    putX,
  ],
  [
    'a spread in an object of a constant',
    `const p: ${dict} = { put: ${nothing} }; const all = { size: 1, ...p }; Object.assign(this, all); this.put();`,
    putX,
  ],
  [
    'a store into a dictionary in a variable that is set again',
    `let l: ${dict} = {}; l = this as unknown as ${dict}; l['pu' + 't'] = ${nothing}; this.put();`,
    putX,
  ],
  [
    'another prototype that a class gives the same object',
    'new Second(this); this.put();',
    putX,
    'class First { constructor(o: object) { return o; } }\nclass Second extends First { put(): void {} constructor(o: object) { super(o); Object.setPrototypeOf(this, new.target.prototype); } }',
  ],
  [
    'a store in the constructor of a class that gives the same object',
    'new Second(this); this.put();',
    putX,
    'class First { constructor(o: object) { return o; } }\nclass Second extends First { put: () => void; constructor(o: object) { super(o); this.put = () => {}; } }',
  ],
])('does not count what a function stores that can be replaced by %s', async (name, body, members, before, heir) => {
  const read = 'const q = this; this.y = q.x; this.x = a;';
  const { verified, diagnostics } = await check(typed(`${body} ${read}`, members, before, heir), { ext: 'ts' });
  expect(verified).toEqual([]);
  expect(diagnostics.map((d) => d.message).join('\n')).toMatch(early);
  const twin = await check(typed(`${setFirst(name)}${body} ${read}`, members, before, heir), { ext: 'ts' });
  expect(twin.verified, JSON.stringify(twin.diagnostics)).toEqual(['C.read']);
});

test.each<[name: string, body: string, members?: string, before?: string]>([
  ['a constant', 'const f = () => { this.x = 1; }; const g = () => { f(); }; g();'],
  ['a field', 'this.f = () => { this.x = 1; }; const l = [1]; l[0] = 2; this.f();', '/** @type {() => void} */\nf;'],
  ['a method that bind keeps', 'this.put = this.put.bind(this); this.put();', 'put() { this.x = 1; }'],
  ['a method after Object.assign', 'Object.assign(this, { z: 1 }); this.put();', 'z = 0; put() { this.x = 1; }'],
  [
    'a method that gets two functions',
    'this.run(() => {}); this.run(() => { this.x = 1; });',
    'run(/** @type {() => void} */ h) { this.then(h); } then(/** @type {() => void} */ h) { h(); }',
  ],
  [
    'a method next to a dictionary of functions',
    'this.put();',
    '/** @type {Record<string, () => void>} */\nall = {}; put() { this.x = 1; } on(/** @type {string} */ k, /** @type {() => void} */ f) { this.all[k] = f; }',
  ],
  [
    'a method next to a dictionary of the module',
    'this.put();',
    'put() { this.x = 1; }',
    '/** @type {Record<string, () => void>} */\nconst all = {};\nexport function on(/** @type {string} */ k, /** @type {() => void} */ f) { all[k] = f; }',
  ],
  [
    'a field that another class has too',
    'this.f = () => { this.x = 1; }; this.f();',
    '/** @type {() => void} */\nf;',
    'export class D { constructor() { this.f = () => {}; } }',
  ],
  [
    'a method next to a store of an object literal',
    'this.put();',
    'put() { this.x = 1; }',
    'export function clear(/** @type {Record<string, object>} */ o, /** @type {string} */ k) { o[k] = {}; }',
  ],
  [
    'a method next to a dictionary that is null at the end',
    'this.put();',
    '/** @type {Record<string, () => void> | null} */\nall = {}; put() { this.x = 1; } end() { this.all = null; } on(/** @type {string} */ k, /** @type {() => void} */ f) { this.all[k] = f; }',
  ],
  [
    'a method next to a dictionary in a variable',
    'this.put();',
    'put() { this.x = 1; }',
    'export function table() { /** @type {Record<string, () => void>} */ let t = {}; for (const k of ["a"]) t[k] = () => {}; return t; }',
  ],
  [
    'a method next to an error class that sets its prototype',
    'this.put();',
    'put() { this.x = 1; }',
    'export class Wrong extends Error { constructor() { super(); Object.setPrototypeOf(this, Wrong.prototype); } }',
  ],
  [
    'a method next to a store of a class',
    'this.put();',
    'put() { this.x = 1; }',
    'export function use(/** @type {Record<string, unknown>} */ o, /** @type {string} */ k, /** @type {new () => object} */ T) { o[k] = T; }',
  ],
  [
    'an argument for a parameter with a default',
    'const f = () => { this.x = 1; }; this.run(f);',
    'run(/** @type {() => void} */ h = () => {}) { h(); }',
  ],
  ['a static method', 'H.set(this);', '', 'class H { static set(/** @type {{ x: number }} */ o) { o.x = 1; } }'],
  ['a constant object', 'H.set(this);', '', 'const H = { set(/** @type {{ x: number }} */ o) { o.x = 1; } };'],
])('counts what %s stores', async (_, body, members = '', before = '') => {
  const all = `/** @type {number} */\nx;\n/** @type {number} */\ny;\n${members}`;
  const { verified, diagnostics } = await check(js(`${body} const q = this; this.y = q.x;`, all, before));
  expect(verified, JSON.stringify(diagnostics)).toContain('C.read');
});

const takeX = 'function take(c: C): number { return c.x; }';
const getterX = 'get(): number { return this.x; }';
const asString = 'toString(): string { this.y = this.x; return ""; }';
const iteratorX = '*[Symbol.iterator]() { this.y = this.x; yield 1; }';
const setterX = 'set v(n: number) { this.y = this.x; }';
const event = 'class E { f: () => void = () => {}; on(f: () => void) { this.f = f; } fire() { this.f(); } }';
test.each<[name: string, body: string, members?: string, before?: string]>([
  [
    'another call after a variable changes',
    'let t = { x: 1 }, u = { x: 1 }; const f = () => { t = u; }; f(); u = this; f(); this.y = t.x;',
  ],
  [
    'another call after a field changes',
    'this.s = { x: 1 }; const f = () => this.s.x; f(); this.s = this; this.y = f();',
    's: { x: number };',
  ],
  [
    'recursive method',
    'this.y = 0; this.fill({ x: 1 }, 1);',
    'fill(o: { x: number }, n: number) { if (n > 0) this.fill(this, n - 1); else this.y = o.x; }',
  ],
  [
    'recursive function',
    'this.y = 0; const g = (o: { x: number }, n: number): void => { if (n > 0) g(this, n - 1); else this.y = o.x; }; g({ x: 1 }, 1);',
  ],
  [
    'recursive function taking two arguments',
    'function rec(c: C | undefined, d: C) { if (c) c.y = c.x; else rec(d, d); } this.y = 1; rec(undefined, this);',
  ],
  [
    'a parameter of two calls in a closure',
    'this.go(this); this.y = this.go(() => this.x);',
    "go(o: any): number { const f = () => typeof o === 'function' ? o() : 0; return f(); }",
  ],
  [
    'a field with two possible values',
    "this.s = () => this.x; if (a > 5) this.s = this; this.y = typeof this.s === 'function' ? this.s() : 0;",
    's: C | (() => number);',
  ],
  [
    'a conjunction in a method',
    'this.a = 0; this.h(); this.y = this.g();',
    'a: number; h() { if ((this.a && this.x) === undefined) this.x = 1; } g() { return this.x; }',
  ],
  [
    'a conjunction through a local',
    'const me = this; this.a = 0; if ((me.a && me.x) === undefined) me.x = 1; this.y = me.x;',
    'a: number;',
  ],
  ['a nested comparison', 'const me = this; if ((me.x !== undefined) === undefined) me.x = 1; this.y = me.x;'],
  ['a pattern inside a pattern', 'this.me = this; const { me: { x } } = this; this.y = x;', 'me: C;'],
  ['an instance or the class', 'const me = this; const l = [me, C]; const c = l[0]!; this.y = c.x;', 'static x = 1;'],
  ['a cast on a key', "const { ['x' as 'z']: v } = this; this.y = v;", 'z = 1;'],
  [
    'a function default on a field',
    'let f: () => number; ({ f = () => this.x } = this); this.y = f(); this.f = f;',
    'f: () => number;',
  ],
  ['an object default on a field', 'let r: C; ({ r = this } = this); this.y = r.x; this.r = r;', 'r: C;'],
  ['a bound argument', 'const g = take.bind(null, this); this.y = g();', '', takeX],
  ['apply', 'this.y = take.apply(null, [this]);', '', takeX],
  ['Reflect.apply', 'this.y = Reflect.apply(this.get, this, []);', getterX],
  ['arguments', 'this.y = take(this);', '', 'const take = function(c: C): number { return (arguments[0] as C).x; };'],
  ['thisArg', 'this.y = 1; [1].forEach(function (this: C) { this.y = this.x; }, this);'],
  ['the initial value of a reduction', 'this.y = 1; [1].reduce((c) => { c.y = c.x; return c; }, this);'],
  ['an added function', 'const o: { g?: () => number } = {}; o.g = () => this.x; this.y = o.g();'],
  ['a stored callback', 'this.y = 1; const e = new E(); e.on(() => { this.y = this.x; }); e.fire();', '', event],
  ['a method hidden by a function', 'this.get = () => this.x; this.y = this.get();', 'get(): number { return 1; }'],
  [
    'an object iterator',
    'const s = this; this.y = 1; for (const q of { *[Symbol.iterator]() { yield s.x; } }) this.y = q;',
  ],
  ['a method from a pattern', 'const { get } = this; this.y = get.call(this);', getterX],
  [
    'an optional index',
    'const s = this; const b: {m:number[]} | undefined = a > 5 ? {m:[]} : undefined; b?.m[(this.x = 1)]; this.y = s.x;',
  ],
  ['a shorthand value', 'const s = this; const y = s.x; this.y = 1; Object.assign(this, { y });'],
  ['++ on a setter', 'this.y = 1; this.v++;', 'get v() { return 0; } ' + setterX],
  ['Object.assign invoking a setter', 'this.y = 1; Object.assign(this, { v: 1 });', setterX],
  [
    'a getter in a descriptor',
    "const s = this; Object.defineProperty(this, 'v', { get: () => s.x }); this.y = this.v;",
    'v!: number;',
  ],
  ['string conversion', "this.y = 1; '' + this;", asString],
  ['relational conversion', 'this.y = 1; (this as any) > 1;', 'valueOf(): number { this.y = this.x; return 1; }'],
  ['array join', 'this.y = 1; [this].join();', asString],
])('checks reads through %s', async (name, body, members, before) => {
  const run = (first: string) => check(typed(first + body + ' this.x = a;', members, before), { ext: 'ts' });
  const bad = await run('');
  expect(bad.diagnostics.map((d) => d.message).join('\n')).toMatch(early);
  expect(bad.verified).not.toContain('C.read');
  const good = await run(setFirst(name));
  expect(good.verified, JSON.stringify(good.diagnostics)).toContain('C.read');
});

// A class with a computed member cannot carry a checked method, so check its caller.
test.each(['const [q] = this;', 'new Set(this);'])('checks the iterator that %s runs', async (body) => {
  const run = (first: string) =>
    check(
      `class C { x:number; y:number;
    constructor(a:number) { this.y = 1; ${first} ${body} this.x = a; }
    ${iteratorX} }
    /** ${number} */
    export function read(c:C):number { return c.y; }`,
      { ext: 'ts' },
    );
  expect((await run('')).diagnostics.map((d) => d.message).join('\n')).toMatch(early);
  expect((await run('this.x = a;')).verified).toContain('read');
});

test.each([
  [
    'a null initializer',
    'x: number = null!; y: number; constructor() { if (this.x === undefined) this.x = 2; this.y = this.x; this.x = 1; }',
  ],
  [
    'an assertion in a constant',
    'x: number; y: number; constructor() { const x: number = undefined!; this.y = x; this.x = 1; }',
  ],
  ['a numeric key', '0: number; y: number; constructor() { const me = this; this.y = me[0]; this[0] = 1; }'],
  ['another instance', 'x: number; y: number; constructor(c?: C) { this.y = c ? c.x : new C(this).y; this.x = 1; }'],
])('rejects %s in a constructor', async (_, body) => {
  const source = `export class C { ${body}\n /** ${number} */ read(): number {return this.y;} }`;
  const result = await check(source, { ext: 'ts' });
  expect(result.verified).toEqual([]);
  expect(result.diagnostics.map((d) => d.message).join('\n')).toMatch(/read before|hides that/);
});

test.each<[name: string, body: string, members?: string, before?: string]>([
  ['assign from any', "Object.assign(this, JSON.parse('{}'));"],
  ['assign from options', 'Object.assign(this, opts); this.put();', putX, 'interface Opts { size?: number }'],
  [
    'a class initializer',
    'new K(this); this.put();',
    putX,
    'class R { constructor(o: object) { return o; } } class K extends R { put: () => void = () => {}; constructor(o: object) { super(o); } }',
  ],
  ...['{ length: number }', '{ name?: string }', 'any', 'Object'].map((type): [string, string, string, string] => [
    type,
    `set(this, 'put', ${type.includes('name') ? '(() => {}) as { name?: string }' : nothing}); this.put();`,
    putX,
    `const set = (o: object, k: string, v: ${type}): void => { (o as Record<string, ${type}>)[k] = v; };`,
  ]),
  [
    'Object.create',
    `const self = this; const r = Object.create(B.prototype, { all: { value: self } }) as B; r.on('put', ${nothing}); this.put();`,
    putX,
    `class B { all: ${dict} = {}; on(k: string, f: () => void): void { this.all[k] = f; } }`,
  ],
  [
    'a spread of a changed object',
    `const d = {}; (d as ${dict})[k] = ${nothing}; Object.assign(this, { ...d }); this.put();`,
    putX,
  ],
  [
    'descriptor record',
    `const d: Record<string, PropertyDescriptor> = {}; d[k] = {value: ${nothing}}; Object.defineProperties(this, d); this.put();`,
    putX,
  ],
  ['descriptor of any', `const f: any = ${nothing}; Object.defineProperty(this, k, { value: f }); this.put();`, putX],
  ['element access to setPrototypeOf', `Object['setPrototypeOf'](this, { put: ${nothing} }); this.put();`, putX],
])('does not trust a method after %s', async (name, body, members, before) => {
  const run = (first: string) =>
    check(
      typed(
        first + "const k: string = 'put'; " + body + ' const q = this; this.y = q.x; this.x = a;',
        members,
        before,
        '',
        before?.includes('Opts') ? ', opts: Opts = {}' : '',
      ),
      { ext: 'ts' },
    );
  const report = await run('');
  expect(report.diagnostics.map((d) => d.message).join('\n')).toMatch(early);
  const twin = await run(setFirst(name));
  expect(twin.verified, JSON.stringify(twin.diagnostics)).toContain('C.read');
});

test('reaches a helper in another file', async () => {
  const folder = join(directory, String(++count));
  mkdirSync(folder);
  const file = join(folder, 'a.ts');
  writeFileSync(
    join(folder, 'h.ts'),
    'export function extend<T extends object>(o: T, p: Partial<T>): void { Object.assign(o, p); }',
  );
  writeFileSync(
    file,
    typed(
      `extend(this as C, { put: ${nothing} }); this.put(); const q = this; this.y = q.x; this.x = a;`,
      putX,
      "import { extend } from './h.js';",
    ),
  );
  expect((await verify([file])).verified).toEqual([]);
});
test.each([true, false])('reaches a class through an imported function, isolated: %s', async (isolated) => {
  const folder = join(directory, String(++count));
  mkdirSync(folder);
  const file = join(folder, 'a.js');
  writeFileSync(
    join(folder, 'h.js'),
    'class B { constructor(/** @type {number} */ a){ const s = this; this.y = s.x; this.x = a; } } export const mk = (/** @type {number} */ a) => new B(a).y;',
  );
  writeFileSync(file, js('this.y = mk(a); this.x = a;', '', "import { mk } from './h.js';"));
  expect((await verify([file], { isolated })).verified).toEqual([]);
});

test.each([
  ['a literal fallback', 'const { x = 5 } = me; this.y = x;'],
  ['a typeof guard', "if (typeof me.x !== 'number') this.x = 1; this.y = me.x;"],
  ['an unconditional while loop', 'while (true) { this.x = a; break; } this.y = me.x;'],
  ['an unconditional for loop', 'for (;;) { this.x = a; break; } this.y = me.x;'],
])('accepts %s that ensures the value is present', async (_, body) => {
  const result = await check(typed('const me = this; ' + body + ' this.x = a;'), { ext: 'ts' });
  expect(result.verified, JSON.stringify(result.diagnostics)).toContain('C.read');
});

test.each([
  ['a Map without type arguments', "const m = new Map(); m.set('a', this); this.y = m.get('a').x;", '', ''],
  ['a static field of type any', 'C.last = this; this.y = C.last.x;', '/** @type {any} */\n static last;', ''],
  ['a static field without a declaration', 'C.last = this; this.y = C.last.x;', '', ''],
  ['an untyped rest parameter', 'this.y = f(this);', '', 'function f(...cs){return cs[0].x;}'],
  ['an untyped shorthand', 'const s = this; this.y=f({s});', '', 'function f(o){ return o.s.x; }'],
  ['an untyped parameter', 'this.y=f({c:this});', '', 'function f(o){ return o.c.x; }'],
])('checks an early read through %s even in isolated mode', async (_, body, members, before) => {
  for (const isolated of [false, true]) {
    const run = (first: string) => check(js(first + body + 'this.x = a;', members, before), { isolated });
    const bad = await run('');
    expect(bad.verified).not.toContain('C.read');
    expect(bad.diagnostics.map((d) => d.message).join('\n')).toMatch(early);
    const twin = await run('this.x = a; ');
    expect(twin.verified, JSON.stringify(twin.diagnostics)).toContain('C.read');
  }
});

test.each(['use.apply(null,args)', 'Reflect.apply(use,null,args)', 'use(...args)'])(
  'checks a tuple passed by %s',
  async (call) => {
    const run = (first: string) =>
      check(typed(first + `const use=(z:number,v:C)=>v.x; const args:[number,C]=[1,this]; this.y=${call}; this.x=a;`), {
        ext: 'ts',
      });
    expect((await run('')).diagnostics.map((d) => d.message).join('\n')).toMatch(early);
    expect((await run('this.x = a;')).verified).toContain('C.read');
  },
);

test.each([
  [
    'a new callback',
    'this.y=0; const cb=(h:()=>void,n:number):void=>{if(n>0) cb(()=>{this.y=this.x;},n-1); else h();}; cb(()=>{},1);',
  ],
  [
    'a changed variable',
    'let f=()=>0; const g=(v:number):number=>{if(v)return f(); f=()=>this.x;return g(1);}; this.y=g(0);',
  ],
])('follows a recursive call with %s', async (_, body) => {
  const run = (first: string) => check(typed(first + body + ' this.x=a;'), { ext: 'ts' });
  expect((await run('')).diagnostics.map((d) => d.message).join('\n')).toMatch(early);
  expect((await run('this.x=a;')).verified).toContain('C.read');
});

test.each([
  ['a counted loop', 'for (let i = 0; i < 3; i++) this.x = i;'],
  ['a nonempty list', '[1, 2].forEach(i => { s.x = i; });'],
  ['an exhaustive switch', "switch (k) { case 'a': this.x = 1; break; case 'b': this.x = 2; break; }"],
])('accepts a store guaranteed by %s', async (_, body) => {
  const result = await check(
    typed('const s = this; ' + body + ' this.y = this.x; this.x = a;', '', '', '', ", k: 'a' | 'b'"),
    { ext: 'ts' },
  );
  expect(result.verified, JSON.stringify(result.diagnostics)).toContain('C.read');
});

test.each([
  'for (let i = 3; i < 3; i++) this.x = i;',
  'for (let i = 0; a < 3; i++) this.x = i;',
  '[, ,].forEach(() => { this.x = 1; });',
  '[...[]].forEach(() => { this.x = 1; });',
  '[1].forEach(i => { if (i > 1) this.x = i; });',
  "switch (k) { case 'a': this.x = 1; break; }",
  "switch (k) { case 'a': this.x = 1; break; case 'b': break; }",
])('still rejects a store that may be skipped in %s', async (body) => {
  const result = await check(typed(body + ' this.y = this.x; this.x = a;', '', '', '', ", k: 'a' | 'b'"), {
    ext: 'ts',
  });
  expect(result.diagnostics.map((d) => d.message).join('\n')).toMatch(early);
});

test.each(['if (this.x > a) this.x = 1;', 'has(this);'])('accepts an unchecked comparison in %s', async (body) => {
  const result = await check(typed(body + ' this.y = a; this.x = a;', '', 'const has = (c: C) => c.x !== undefined;'), {
    ext: 'ts',
  });
  expect(result.verified, JSON.stringify(result.diagnostics)).toContain('C.read');
});

test('an optional switch parameter can skip every case', async () => {
  const body = "switch (k) { case 'a': this.x = 1; break; case 'b': this.x = 2; break; } this.y = this.x; this.x = a;";
  const result = await check(typed(body, '', '', '', ", k?: 'a' | 'b'"), { ext: 'ts' });
  expect(result.diagnostics.map((d) => d.message).join('\n')).toMatch(early);
});

test('JSON omits unset fields but can invoke a serialization hook', async () => {
  const run = (members: string) =>
    check(typed('this.y = 1; JSON.stringify(this); this.x = a;', members), { ext: 'ts' });
  expect((await run('')).verified).toContain('C.read');
  const bad = await run('toJSON() { this.y = this.x; return {}; }');
  expect(bad.diagnostics.map((d) => d.message).join('\n')).toMatch(early);
});

test.each([false, true])(
  'an equality with another unset field is not evidence of initialization, isolated: %s',
  async (isolated) => {
    for (const guard of ['if (this.x !== this.z)', 'const z = this.z; if (this.x !== z)']) {
      const body = guard + ' this.x = a; this.y = this.x; this.z = a; this.x = a;';
      const fields = '/** @type {number} */\nx;\n/** @type {number} */\nz;';
      const good = await check(js('this.z = a; ' + body, fields), { isolated });
      expect(good.verified, JSON.stringify(good.diagnostics)).toContain('C.read');
      const bad = await check(js(body, fields), { isolated });
      expect(bad.verified, JSON.stringify(bad.diagnostics)).not.toContain('C.read');
      expect(bad.diagnostics.map((d) => d.message).join('\n')).toMatch(early);
    }
  },
);

test.each([false, true])(
  'a store on both sides of a conditional initializes the field, isolated: %s',
  async (isolated) => {
    const fields = '/** @type {number} */\ny;';
    const good = await check(js('a > 0 ? (this.y = 1) : (this.y = 2);', fields), { isolated });
    expect(good.verified, JSON.stringify(good.diagnostics)).toContain('C.read');
    const bad = await check(js('a > 0 ? (this.y = 1) : 2;', fields), { isolated });
    expect(bad.verified).not.toContain('C.read');
  },
);

test('a numeric calculation requires its field to be present', async () => {
  const source = `export class A {
  y!: number;
  /** @requires this.y !== undefined
   * @ensures Object.is(result, this.y + 1) */
  add(): number { return this.y + 1; }
  }`;
  const run = (text: string) => check(text, { ext: 'ts' });
  expect(await run(source)).toMatchObject({ verified: ['A.add'], diagnostics: [] });
  expect(
    await run(source.replace('y!: number;', 'y: number | undefined;').replace('return this.y +', 'return this.y! +')),
  ).toMatchObject({ verified: ['A.add'], diagnostics: [] });
  expect((await run(source.replace('return this.y + 1', 'return this.y + 2'))).diagnostics[0]?.message).toContain(
    'ostcondition',
  );
  for (const other of [
    source.replace('@requires this.y !== undefined', ''),
    source.replace('!==', '==='),
    source.replace('!== undefined', '!== undefined || true'),
    source.replace('return this.y', 'return ++this.y'),
  ])
    expect((await run(other)).verified).toEqual([]);
});
test('a derived field copy cannot pollute initialized data of the base', async () => {
  const source = `export class Base {
    count=1;
    /** @ensures Object.is(result,this.count) */
    read():number { return this.count; }
 }
 export class Child extends Base {
    pending!: number;
    copy!: number;
    constructor() { super(); this.copy=this.pending; this.pending=1; }
 }`;
  const run = (text: string) => check(text, { ext: 'ts' });
  const result = await run(source);
  expect(result.verified, JSON.stringify(result.diagnostics)).toContain('Base.read');
  expect((await run(source.replace('return this.count', 'return 3'))).diagnostics.map((d) => d.message)).toContain(
    'Postcondition failed',
  );
  for (const bad of [
    source.replace('this.copy=', 'this.count='),
    source.replace('pending!: number;', 'pending!: number; override read(){return this.pending;}'),
    source.replace('this.pending=1;', 'this.count=this.copy;'),
  ]) {
    const report = await run(bad);
    expect(report.verified).not.toContain('Base.read');
    expect(report.diagnostics.map((d) => d.message).join()).toMatch(early);
  }
});
test('a base constructor calls the first options helper through a module namespace', async () => {
  const run = async (before: string, extra = '', patch = '') => {
    const folder = join(directory, String(++count));
    mkdirSync(folder);
    const file = join(folder, 'counter.js');
    writeFileSync(
      join(folder, 'options.js'),
      `
   /** @param {{x?: number}} obj */
   export function init(obj) {
     if(!Object.hasOwn(obj, 'x')) obj.x=1;
     return /** @type {number} */ (obj.x);
   }
   ${patch}
  `,
    );
    writeFileSync(
      file,
      `import * as Options from './options.js';
 export class Base {
   constructor() {
     ${before}
     /** @type {number} */
     this.y=Options.init(this);
     this.x=1;
   }
   /** @returns {boolean} @ensures result */
   good(){return typeof this.y==='number'}
 }
 export class Child extends Base {
   constructor() { super(); this.z=0; }
   ${extra}
 }
 `,
    );
    return verify([file], { isolated: true });
  };
  const guard = 'if (/** @type {any} */(this).legacy) {throw new Error()}';
  const report = await run(guard);
  expect(report.verified, JSON.stringify(report.diagnostics)).toContain('Base.good');
  for (const result of [
    await run(guard, 'get legacy(){this.x=undefined;return false}'),
    await run(guard + ' /** @type {any} */ (this).x=undefined;'),
    await run('Object.defineProperty(this,"x",{writable:true});'),
    await run(guard, '', 'init = function (obj){return obj.x}'),
  ])
    expect(result.verified, JSON.stringify(result)).not.toContain('Base.good');
});

test('the first helper can initialize an absent own property', async () => {
  const source = `/** @param {{x?: number}} o @returns {number} */
 function pick(o) { if (!Object.hasOwn(o, 'x')) o.x = 1; return /** @type {number} */ (o.x); }
 export class Base {
   constructor() {
     /** @type {number} */
     this.y = pick(this);
     /** @type {number} */
     this.x = 1;
   }
   /** @returns {boolean} @ensures result === true */
   good() { return typeof this.y === 'number'; }
 }`;
  const run = (text: string) => check(text, { isolated: true });
  const result = await run(source);
  expect(result.verified, JSON.stringify(result.diagnostics)).toContain('Base.good');
  const full = await check(source);
  expect(full.diagnostics.map((d) => d.message).join()).toContain('cast to number');
  for (const before of [
    'Object.assign(this,{x:undefined});',
    "Object.defineProperty(this,'x',{writable:true});",
    "Reflect.defineProperty(this,'x',{value:undefined});",
    'Object.defineProperties(this,{x:{writable:true}});',
    '/** @type {any} */ (this).x = undefined;',
  ])
    expect((await run(source.replace('constructor() {', 'constructor() {' + before))).verified, before).not.toContain(
      'Base.good',
    );
  expect((await run(source.replace('constructor() {', 'x; constructor() {'))).verified).not.toContain('Base.good');
});

test('a default can fall back to a missing option without establishing the option', async () => {
  const source = `function getDefaultOptions(cls) { return cls.defaultOptions; }
 /** @param {{options?: object}} obj */
 function setOptions(obj) {
  if (!Object.hasOwn(obj, 'options')) {
    const defaults = getDefaultOptions(obj.constructor) ?? obj.options;
    obj.options = defaults ? Object.create(defaults) : {};
  }
  return obj.options;
 }
 export class Base {
   constructor() {
     setOptions(this);
     /** @type {object} */
     this.options = {};
   }
   /** @returns {number} @ensures result === 1 */
   good() { return 1; }
 }`;
  const run = (text: string) => check(text, { isolated: true });
  const result = await run(source);
  expect(result.verified, JSON.stringify(result.diagnostics)).toContain('Base.good');
  const child = source
    .replace('export class Base {', 'class Root {} export class Base extends Root {')
    .replace('constructor() {', 'constructor() { super();');
  expect((await run(child)).verified).toContain('Base.good');
  const bad = await run(source.replace('Object.create(defaults)', 'obj.options'));
  expect(bad.verified).not.toContain('Base.good');
  expect(bad.diagnostics.map((d) => d.message).join()).toMatch(early);
});

test('a TypeScript setter can return on equality with a required value', async () => {
  const source = `
export class B {
  private _y: number;
  constructor(v: number) { this.y = v; }
  set y(v: number) { if (this._y === v) return; this._y = v; }
  /** @ensures Object.is(result, this._y) */
  get(): number { return this._y; }
}`;
  const result = await check(source, { ext: 'ts' });
  expect(result.verified, JSON.stringify(result.diagnostics)).toContain('B.get');
  expect(result.diagnostics.map((d) => d.message)).toEqual([expect.stringContaining('TS2564')]);
  const declared = source.replace('_y: number', '_y!: number');
  expect(await check(declared, { ext: 'ts' })).toMatchObject({ verified: ['B.get'], diagnostics: [] });
  for (const bad of [
    declared.replace('this._y === v', 'v === 0'),
    declared.replace('this._y === v', 'this._y === this.other').replace('private _y', 'other!: number; private _y'),
    declared.replace('constructor(v: number) { this.y = v;', 'constructor(v?: number) { this.y = v!;'),
  ])
    expect((await check(bad, { ext: 'ts' })).verified).not.toContain('B.get');
});

test('a caller can state a postcondition about a field its callee assigns', async () => {
  const source = `export class A {
    y!: number;
    /** @param {number} v
     * @ensures Object.is(this.y, v) */
    set(v: number): void { this.y = v; }
    /** @ensures Object.is(this.y, 0) */
    reset(): void { this.set(0); }
  }`;
  expect(await check(source, { ext: 'ts' })).toMatchObject({ verified: ['A.set', 'A.reset'], diagnostics: [] });
  for (const bad of [
    source.replace('this.set(0);', 'this.set(1);'),
    source.replace('this.set(0);', 'if (false) this.set(0);'),
    source.replace('this.set(0);', 'return; this.set(0);'),
    source.replace('this.y = v;', 'if (v > 0) this.y = v;'),
    source.replace('Object.is(this.y, 0)', 'Object.is(old(this.y), 0)'),
    source + ' class Derived extends A { override set(v: number) {} }',
  ])
    expect((await check(bad, { ext: 'ts' })).verified).not.toContain('A.reset');
});

test('a contract on a constructor helper that tests an unset field spares an unrelated method', async () => {
  const source = `export class Emitter {
  /** @ensures true */
  emit() {
    if (this._names === undefined) return;
    this._names = undefined;
  }
}
export class Group extends Emitter {
  constructor() {
    super();
    /** @type {number} */
    this.count = 0;
    this.emit();
  }
  /**
   * @ensures result === 1
   * @returns {number}
   */
  one() { return 1; }
}`;
  const result = await check(source, { isolated: true });
  expect(result.verified, JSON.stringify(result.diagnostics)).toContain('Group.one');
  const wrong = await check(source.replace('return 1;', 'return 2;'), { isolated: true });
  expect(wrong.diagnostics.map((d) => d.message)).toContain('Postcondition failed');
  for (const bad of [
    source.replace('@ensures true', '@ensures this.count === 2'),
    source.replace('=== undefined) return;', '=== undefined) this.count = this._names;'),
    source.replace('=== undefined) return;', '=== undefined) return this._names;'),
  ])
    expect((await check(bad, { isolated: true })).diagnostics.map((d) => d.message).join()).toMatch(early);
});

describe('a helper that gets the unfinished object', () => {
  const doc = (param: string, result: string) => `/** @param {${param}} o @returns {${result}} */`;
  const part = doc('{ options?: { size: number } }', '{ size: number }');
  /** A class whose first statement needs a helper. Of each two claims the second one is false. */
  const base = (
    helper: string,
    { before = '', after = '', store = 'this.options = pick(this);', members = '' } = {},
  ) => `
${helper}
export class Base {
  constructor() {
    ${before}
    /** @type {{ size: number }} */
    ${store}
    /** @type {number} */
    this.count = 0;
    ${after}
  }
  ${members}
  /** @returns {boolean} @ensures result === (this.count === 0) */
  isEmpty() { return this.count === 0; }
  /** @returns {boolean} @ensures result === (this.count !== 0) */
  isFull() { return this.count === 0; }
  /** @returns {number} @ensures typeof result === 'number' */
  size() { return this.options.size; }
}`;
  const typed = (helper: string) => `interface Options { size: number }
interface Part { options?: Options }
${helper}
export class Base {
  readonly kind = 'a';
  options: Options;
  spare: Options;
  count: number;
  constructor() {
    this.options = pick(this);
    this.spare = { size: 2 };
    this.count = 0;
  }
  /** @ensures result === (this.count === 0) */
  isEmpty(): boolean { return this.count === 0; }
  /** @ensures result === (this.count !== 0) */
  isFull(): boolean { return this.count === 0; }
}`;
  const methods = async (source: string, options = {}) =>
    (await check(source, options)).verified.filter((name) => name.startsWith('Base.')).toSorted();
  const load = (source: string) => import('data:text/javascript,' + encodeURIComponent(source));

  test.each([
    ['a spread', 'function pick(o) { return { size: 1, ...o.options }; }'],
    ['a spread of a constant', 'function pick(o) { const all = o.options; return { size: 1, ...all }; }'],
    [
      'a spread after other defaults',
      'function pick(o) { return { ...defaults, ...o.options }; }\nconst defaults = { size: 1 };',
    ],
    ['an arrow function', 'const pick = (o) => ({ size: 1, ...o.options });'],
    ['a default', 'function pick(o) { return o.options ?? { size: 1 }; }'],
    ['a test', 'function pick(o) { if (o.options) return o.options; return { size: 1 }; }'],
    ['a test of a constant', 'function pick(o) { const all = o.options; if (!all) return { size: 1 }; return all; }'],
    ['an optional access', 'function pick(o) { return { size: o.options?.size ?? 1 }; }'],
  ])('can read a field that its parameter type makes optional: %s', async (_, helper) => {
    const source = base(part + '\n' + helper);
    const { Base } = await load(source);
    expect([new Base().isEmpty(), new Base().count, new Base().size()]).toEqual([true, 0, 1]);
    for (const isolated of [false, true]) {
      const { verified, diagnostics } = await check(source, { isolated });
      expect(verified, JSON.stringify(diagnostics)).toContain('Base.isEmpty');
      expect(verified).not.toContain('Base.isFull');
      expect(diagnostics.map((d) => d.message).join()).not.toMatch(early);
    }
  });

  test.each([
    'function pick(o: Part): Options { return { size: 1, ...o.options }; }',
    'const pick = (o: Part): Options => o.options ?? { size: 1 };',
    'function pick<O extends Options>(o: { options?: O }): Options { return o.options ?? { size: 1 }; }',
  ])('can do that in TypeScript: %s', async (helper) =>
    expect(await methods(typed(helper), { ext: 'ts' })).toEqual(['Base.isEmpty']),
  );

  test('can do that in the initial value of a class field', async () => {
    const source = (helper: string) =>
      typed(helper)
        .replace('options: Options;\n', 'options: Options = pick(this);\n')
        .replace('this.options = pick(this);', '');
    const helper = 'function pick(o: Part): Options { return { size: 1, ...o.options }; }';
    expect(await methods(source(helper), { ext: 'ts' })).toEqual(['Base.isEmpty']);
    const wrong = 'function pick(o: Part): Part["options"] { return { ...o.options! }; }';
    expect(await methods(source(wrong), { ext: 'ts' })).toEqual([]);
  });

  // Each of these gives a new object without a size, although the types say that there is one.
  const plain = 'function pick(o) { return { ...o.options }; }';
  test.each([
    ['a required field', doc('{ options: { size: number } }', '{ size: number }') + plain],
    ['the class', doc('Base', '{ size: number }') + plain],
    ['any', doc('any', '{ size: number }') + plain],
    ['object', doc('object', '{ size: number }') + plain],
    ['an index signature', doc('Record<string, { size: number }>', '{ size: number }') + plain],
    ['any field', doc('{ options?: any }', '{ size: number }') + plain],
    ['a generic field', '/** @template T @param {{ options: T }} o @returns {T} */' + plain],
    ['a generic object', '/** @template {{ options?: { size: number } }} T @param {T} o @returns {any} */' + plain],
    ['a generic result', '/** @template {object} T @param {{ options?: T }} o @returns {T} */' + plain],
    ['a wrong result', part + plain],
    ['a wrong result of an arrow function', part + 'const pick = (o) => ({ ...o.options });'],
    ['no declared result', '/** @param {{ options?: { size: number } }} o */' + plain],
    ['a result with an optional field', doc('{ options?: { size: number } }', '{ size?: number }') + plain],
    ['a result of any', doc('{ options?: { size: number } }', 'any') + plain],
    ['@ts-ignore', part + 'function pick(o) {\n// @ts-ignore\nreturn { ...o.options }; }'],
    ['@ts-expect-error', part + 'function pick(o) {\n// @ts-expect-error\nreturn { ...o.options }; }'],
    ['@ts-nocheck', '// @ts-nocheck\n' + part + plain],
    ['an assertion', part + 'function pick(o) { return { .../** @type {{ size: number }} */ (o.options) }; }'],
    ['a typed constant', part + 'function pick(o) { /** @type {any} */ const all = o.options; return { ...all }; }'],
    ['a constant that hides it', part + 'function pick(o) { const all = { ...o.options }; return all; }'],
    ['a variable', part + 'function pick(o) { let all = o.options; all = o.options; return { ...all }; }'],
    [
      'a call',
      part +
        'function pick(o) { return copy(o.options); }\n/** @param {any} o */ function copy(o) { return { ...o }; }',
    ],
    ['a wrong store', part + 'function pick(o) { return { size: 1 }; }', 'this.options = { ...take(this) };'],
    ['a wrong store of a result', part + 'function pick(o) { return { size: 1 }; }', 'this.options = take(this);'],
    [
      'a wrong store behind any',
      part + 'function pick(o) { return { size: 1 }; }',
      '/** @type {any} */ (this).options = take(this);\nif (Date.now() < 0) this.options = { size: 1 };',
    ],
    [
      'the type of a function',
      `/** @type {(o: { options?: { size: number } }) => { size: number }} */
const pick = (o) => ({ ...o.options });`,
    ],
    [
      'an equal field of the value',
      `${doc('{ options?: { size: number }, count: number }', '{ size: number }')}
function pick(o) { const all = o.options; return all?.size === o.count ? { ...all } : { size: 1 }; }`,
    ],
    ['a call through a list', part + 'function pick(o) { return { size: 1 }; }', 'this.options = [this].map(take)[0];'],
    [
      'a call with a receiver',
      part + 'function pick(o) { return { size: 1 }; }',
      'this.options = take.call(null, this);',
    ],
  ])('stops the class if a type hides that a value is missing: %s', async (_, helper, store?: string) => {
    const take = `${doc('{ options?: { size: number } }', '{ size?: number }')}
function take(o) { return { ...o.options }; }`;
    const source = base(helper + (store ? '\n' + take : ''), store ? { store } : {});
    const { Base } = await load(source);
    expect(new Base().size()).toBeUndefined();
    for (const isolated of [false, true]) expect(await methods(source, { isolated })).toEqual([]);
  });

  test.each([
    'function pick(o: Part): Options { return o.options!; }',
    'function pick(o: Part): Options { const all = o.options; return all!; }',
    'function pick(o: Part): Options { return o.options as Options; }',
    'function pick(o: Part): Options { return <Options>o.options; }',
    'function pick(o: Part): Options {\n// @ts-ignore\nreturn o.options; }',
    'function pick(o: Part): Options {\n// @ts-expect-error\nconst all: Options = o.options; return all; }',
    'function pick(o: Part): Options { return pick2(o.options); }\nfunction pick2(o: any): Options { return o; }',
    'function pick(o: Part & { count: number }): Options { return { size: o.count, ...o.options }; }',
    `function pick({ kind, options }: { kind: 'a'; options: Options } | { kind: 'b'; options?: Options }): Options {
  return kind === 'a' ? { ...options } : { size: 1 };
}`,
    'function pick(o: Part & { count: number }): Options { const a = o.options; return a?.size === o.count ? a : { size: 1 }; }',
    'function pick(o: Part & { spare: Options }): Options { const a = o.options; return a === o.spare ? a : { size: 1 }; }',
    'function pick(o: Part & { spare: Options }): Options { return o.options === o.spare ? { ...o.options } : { size: 1 }; }',
    'function pick(o: Part): Options;\nfunction pick(o: Part): Part;\nfunction pick(o: Part): any { return { ...o.options }; }',
  ])('stops a class of TypeScript too: %s', async (helper) =>
    expect(await methods(typed(helper), { ext: 'ts' })).toEqual([]),
  );

  // Node gives undefined for the value that each of these says is a number.
  test.each([
    [
      'an own field without a value',
      "if (!Object.hasOwn(o, 'x')) o.x = 1; return /** @type {number} */ (o.x);",
      { before: 'Object.assign(this, { x: undefined });' },
    ],
    [
      'an assertion function that does nothing',
      'const x = o.x; assert(x !== undefined); return x;',
      { helper: '/** @param {unknown} test @returns {asserts test} */ function assert(test) {}' },
    ],
    [
      'a function that returns although its type is never',
      'const x = o.x; if (x === undefined) fail(); return x;',
      { helper: '/** @returns {never} */ function fail() { return /** @type {any} */ (undefined); }' },
    ],
    ['a default of any', 'return x;', { param: '{ x = /** @type {any} */ (undefined) }' }],
  ] as [string, string, { before?: string; helper?: string; param?: string }][])(
    'stops the class for %s',
    async (_, body, { before = '', helper = '', param = 'o' }) => {
      const source = `${helper}
/** @param {{ x?: number }} o @returns {number} */
function pick(${param}) { ${body} }
export class Base {
  constructor() {
    ${before}
    /** @type {number} */
    this.y = pick(this);
    /** @type {number} */
    this.x = 1;
  }
  /** @returns {boolean} @ensures result === true */
  bad() { return typeof this.y === 'number'; }
}`;
      expect(new (await load(source)).Base().bad()).toBe(false);
      for (const isolated of [false, true]) expect(await methods(source, { isolated })).toEqual([]);
    },
  );

  test('stops the class if another spread can replace a property', async () => {
    const source = (object: string) => `/**
 * @param {{ options?: { size: number } }} o
 * @param {{ size?: number }} defaults
 * @returns {{ size: number }}
 */
function pick(o, defaults) { return ${object}; }
export class Base {
  constructor() {
    /** @type {{ size: number }} */
    this.options = pick(this, { size: undefined });
  }
  /** @returns {boolean} @ensures result === true */
  bad() { return typeof this.options.size === 'number'; }
  /** @returns {number} @ensures result === 1 */
  one() { return 1; }
}`;
    const wrong = source('{ size: 1, ...defaults, ...o.options }');
    expect(new (await load(wrong)).Base().bad()).toBe(false);
    const right = source('{ ...defaults, size: 1, ...o.options }');
    expect(new (await load(right)).Base().bad()).toBe(true);
    for (const isolated of [false, true]) {
      expect(await methods(wrong, { isolated })).toEqual([]);
      expect(await methods(right, { isolated })).toContain('Base.one');
    }
  });

  test.each([
    [
      'a calculated key',
      `const k = String('size');
/** @param {{ options?: { size: number } }} o @returns {{ size: number }} */
function pick(o) { return { size: 1, ...o.options, [k]: undefined }; }`,
      '{ size: number }',
      '',
    ],
    [
      'an optional field of the value',
      `/** @param {{ options?: { size?: number } }} o @returns {{ size: number }} */
function pick(o) { return { size: 1, ...o.options }; }`,
      '{ size?: number }',
      'if (y) this.options = { size: undefined };',
    ],
    [
      'an index signature of the value',
      `/** @param {{ options?: Record<string, number | undefined> }} o @returns {{ size: number }} */
function pick(o) { return { size: 1, ...o.options }; }`,
      'Record<string, number | undefined>',
      'if (y) this.options = { size: undefined };',
    ],
  ])('stops the class if %s can replace a property', async (_, helper, type, before) => {
    const source = `${helper}
export class Base {
  constructor(/** @type {boolean} */ y) {
    ${before}
    /** @type {{ size: number }} */
    this.all = pick(this);
    /** @type {${type}} */
    this.options = { size: 2 };
  }
  /** @returns {boolean} @ensures result === true */
  bad() { return typeof this.all.size === 'number'; }
}`;
    expect(new (await load(source)).Base(true).bad()).toBe(false);
    for (const isolated of [false, true]) expect(await methods(source, { isolated })).toEqual([]);
  });

  test('reads the types strictly in a project without strict null checks', async () => {
    const folder = join(directory, String(++count));
    mkdirSync(folder);
    writeFileSync(
      join(folder, 'tsconfig.json'),
      JSON.stringify({ compilerOptions: { strict: false, allowJs: true }, include: ['*'] }),
    );
    const sources = (value: string) =>
      [
        ['m.js', base(`${part}\nfunction pick(o) { return ${value}; }`), true],
        ['m.ts', typed(`function pick(o: Part): Options { return ${value}; }`), false],
      ] as const;
    for (const [value, names] of [
      ['{ size: 1, ...o.options }', ['Base.isEmpty']],
      ['{ ...o.options }', []],
      ['o.options', []],
    ] as const)
      for (const [name, source, isolated] of sources(value)) {
        writeFileSync(join(folder, name), source);
        const { verified } = await verify([join(folder, name)], { isolated });
        expect(
          verified.filter((of) => of === 'Base.isEmpty'),
          name + value,
        ).toEqual(names);
      }
  });

  const good = part + '\nfunction pick(o) { return { size: 1, ...o.options }; }\n';
  test.each([
    ['another field', { before: 'this.total = this.count;' }],
    [
      'a method',
      { before: 'this.total = this.first();', members: '/** @returns {number} */ first() { return this.count; }' },
    ],
    [
      'a getter',
      { before: 'this.total = this.first;', members: '/** @returns {number} */ get first() { return this.count; }' },
    ],
    [
      'the invariant of the class',
      { members: '' },
      (s: string) => s.replace('export class', '/** @invariant this.count === 0 */\nexport class'),
    ],
    [
      'a contract of the constructor',
      {},
      (s: string) => s.replace('constructor()', '/** @ensures this.count === 0 */\n  constructor()'),
    ],
    [
      'a contract of the helper',
      {},
      (s: string) =>
        s.replace('{ size: number }} */\nfunction', '{ size: number }} @requires o.options !== undefined */\nfunction'),
    ],
  ] as [string, Parameters<typeof base>[1], ((s: string) => string)?][])(
    'does not spare %s',
    async (_, parts, change = (s: string) => s) => {
      const source = change(base(good, parts));
      if (!Object.keys(parts!).length || 'members' in parts!) expect(source).not.toBe(base(good));
      for (const isolated of [false, true]) expect(await methods(source, { isolated })).toEqual([]);
    },
  );

  // These read the fields of the object behind its back, or keep it. The field is set when they run, or they are refused.
  test.each([
    ['calls a method', 'function pick(o) { o.first(); return { size: 1, ...o.options }; }'],
    ['passes it on', 'function pick(o) { other(o); return { size: 1, ...o.options }; }'],
    ['reads another field', 'function pick(o) { return { size: o.count, ...o.options }; }'],
    ['reads all fields', 'function pick(o) { return { size: Object.values(o).length, ...o.options }; }'],
    ['copies it', 'function pick(o) { return { size: 1, ...o, ...o.options }; }'],
    ['keeps it and calls', 'function pick(o) { kept = o; later(); return { size: 1, ...o.options }; }'],
    ['returns it', 'function pick(o) { return { ...o.options, ...o }; }'],
  ])('is refused if it %s', async (_, helper) => {
    const type = '{ options?: { size: number }, count: number, first(): number }';
    const others = `/** @type {any} */ let kept;
function later() { return kept.count; }
/** @param {Base} o */
function other(o) { return o.count; }`;
    const source = base(`${doc(type, '{ size: number }')}\n${helper}\n${others}`, {
      members: '/** @returns {number} */ first() { return this.count; }',
    });
    for (const isolated of [false, true]) expect(await methods(source, { isolated })).toEqual([]);
  });

  test('looks at the constructor of a subclass too', async () => {
    const child = (body: string, member = '') => `${base(good)}
export class Child extends Base {
  constructor() { super(); ${body} }
  ${member}
  /** @returns {boolean} @ensures result === (this.more === 1) */
  one() { return this.more === 1; }
  /** @returns {boolean} @ensures result === (this.more !== 1) */
  other() { return this.more === 1; }
}`;
    const field = '/** @type {number} */ this.more = 1;';
    for (const isolated of [false, true]) {
      const names = async (source: string) =>
        (await check(source, { isolated })).verified.filter((name) => name.startsWith('Child.'));
      expect(await names(child(field))).toEqual(['Child.one']);
      expect(await names(child('/** @type {number} */ this.copy = this.more; ' + field))).toEqual([]);
      // The base class runs the getter before the subclass sets its field.
      const getter =
        '/** @returns {{ size: number }} */ get options() { return { size: this.more }; } set options(v) {}';
      expect(await names(child(field, getter))).toEqual([]);
    }
  });

  test('gives no proof about the values that it takes from the missing field', async () => {
    const source = `/** @param {{ x?: number }} o @returns {number} */
function width(o) { return o.x ?? 7; }
export class Box {
  constructor() {
    /** @type {number} */
    this.w = width(this);
    /** @type {number} */
    this.x = 1;
  }
  /** @returns {boolean} @ensures result */
  same() { return this.w === this.x; }
}
/** @returns {boolean} @ensures result */
export function isOne() { return new Box().w === 1; }`;
    const { Box, isOne } = await load(source);
    expect([new Box().same(), isOne()]).toEqual([false, false]);
    for (const isolated of [false, true]) {
      const { verified } = await check(source, { isolated });
      expect(verified).not.toContain('Box.same');
      expect(verified).not.toContain('isOne');
    }
  });
});

describe('a statement that only declares a field', () => {
  const x = '/** @type {number} */\n    this.x;';
  const source = (body: string, members = '', before = '', heading = 'A') => `${before}
export class ${heading} {
  constructor(/** @type {boolean} */ y = false) {
    ${body}
  }
  ${members}
  /** @ensures result === true */
  claim() { return typeof this.x === 'number'; }
}`;
  const onPrototype = (cls: string) => `\n/** @type {number} */\n${cls}.prototype.x;\n`;
  const base = `export class B {\n  constructor() {\n    ${x}\n  }\n}`;
  // Whether each object has a number in the field, as `run` finds with Node.
  const cases: [name: string, holds: boolean, source: string][] = [
    ['never set', false, source(x)],
    ['set after it', true, source(`${x} this.x = 1;`)],
    ['set before it', true, source(`this.x = 1;\n    ${x}`)],
    ['set on one path', false, source(`${x} if (y) this.x = 1;`)],
    ['set on one path before it', false, source(`if (y) this.x = 1;\n    ${x}`)],
    ['set on both paths', true, source(`${x} if (y) this.x = 1; else this.x = 2;`)],
    ['left before the store', false, source(`${x} if (!y) return; this.x = 1;`)],
    ['set by a method that the constructor calls', true, source(`${x} this.init();`, 'init() { this.x = 1; }')],
    ['set by a method that nothing calls', false, source(x, 'init() { this.x = 1; }')],
    ['given by Object.assign', false, source(`${x} Object.assign(this, {});`)],
    ['in a method', false, source('', `init() {\n    ${x}\n  }`)],
    ['in a base class', false, source('super();', '', base, 'A extends B')],
    ['in a base class, set in the subclass', true, source('super(); this.x = 1;', '', base, 'A extends B')],
    ['with a string as key', false, source(x.replace('.x', "['x']"))],
    ['with a string as key, set after it', true, source(`${x.replace('.x', "['x']")} this.x = 1;`)],
    ['on the prototype', false, source('') + onPrototype('A')],
    ['on the prototype, with a string as key', false, source('') + onPrototype('A').replace('.x', "['x']")],
    ['on the prototype, set by the constructor', true, source('this.x = 1;') + onPrototype('A')],
    ['on the prototype, set on one path', false, source('if (y) this.x = 1;') + onPrototype('A')],
    ['on the prototype of a base class', false, source('super();', '', 'class B {}' + onPrototype('B'), 'A extends B')],
    [
      'on the prototype of a base class that sets it',
      true,
      source('super();', '', 'class B { constructor() { this.x = 1; } }' + onPrototype('B'), 'A extends B'),
    ],
    [
      'of a private field',
      false,
      source('this.#x;', '/** @type {number} */\n  #x;').replace('typeof this.x', 'typeof this.#x'),
    ],
    [
      'of a private field that is set',
      true,
      source('this.#x = 1; this.#x;', '/** @type {number} */\n  #x;').replace('typeof this.x', 'typeof this.#x'),
    ],
  ];
  const run = async (text: string) => {
    const { A } = await import(/* @vite-ignore */ 'data:text/javascript,' + encodeURIComponent(text));
    return new A().claim();
  };
  describe.each([false, true])('isolated: %s', (isolated) => {
    test.each(cases)('%s', async (_, holds, text) => {
      expect(await run(text)).toBe(holds);
      const { verified, diagnostics } = await check(text, { isolated });
      const messages = diagnostics.map((d) => d.message).join();
      // The default mode also reports every other statement at the top level.
      if (holds) expect(messages).not.toMatch(/can be undefined|is read before/);
      else expect(messages).toMatch(/x can be undefined in a new A/);
      expect(verified).toEqual(holds ? ['A.claim'] : []);
    });

    test.each(['this.x', "this['x']"])('a dropped @type on %s after the opening brace', async (field) => {
      const text = (store: string) => `export class A {
  constructor() { /** @type {number} */
    ${field}; this.y = 0; ${store} this.y = this.x;
  }
  /** @returns {boolean} @ensures result === true */
  claim() { return typeof this.y === 'number'; }
}`;
      expect(await run(text(''))).toBe(false);
      const { verified, diagnostics } = await check(text(''), { isolated });
      expect(verified).toEqual([]);
      expect(diagnostics.map((d) => d.message).join()).toMatch(early);
      expect((await check(text('this.x = 1;'), { isolated })).verified).toEqual(['A.claim']);
    });

    test('a read before the store', async () => {
      const text = source(`${x} this.y = this.claim(); this.x = 1;`);
      const { verified, diagnostics } = await check(text, { isolated });
      expect(verified).toEqual([]);
      expect(diagnostics.map((d) => d.message).join()).toMatch(early);
    });

    test('a type with undefined on a class field', async () => {
      const text = (claim: string) =>
        source('this.x;', '/** @type {number | undefined} */\n  x;')
          .replace("typeof this.x === 'number'", 'this.x === undefined')
          .replace('result === true', claim);
      expect((await check(text('result === (this.x === undefined)'), { isolated })).verified).toEqual(['A.claim']);
      expect((await check(text('result === false'), { isolated })).verified).toEqual([]);
    });
  });

  test('an instance that a function takes', async () => {
    const text = (body: string) => `export class A {
  constructor() {
    ${body}
  }
}
/**
 * @param {A} a
 * @ensures result === true
 */
export function claim(a) { return typeof a.x === 'number'; }`;
    expect((await check(text(`${x} this.x = 1;`), { isolated: true })).verified).toEqual(['claim']);
    const { verified, diagnostics } = await check(text(x), { isolated: true });
    expect(verified).toEqual([]);
    expect(diagnostics.map((d) => d.message).join()).toMatch(/x can be undefined in a new A/);
  });
});

test('helper retained by the new object', async () => {
  const source = `class Box {
  child: { draw: () => number };
  constructor(child: { draw: () => number }, axis?: string) {
    if (axis !== undefined) throw new Error('a');
    this.child = child;
  }
}
export class T {
  kids: number[] = [];
  private readonly doc: { draw: () => number };
  private readonly view: Box;
  y: number;
  constructor(n: number) {
    this.doc = { draw: () => this.kids.length };
    this.view = new Box(this.doc);
    this.y = n;
  }
  /** @ensures Object.is(result, this.y) */
  read(): number { return this.y; }
}
`;
  const testCase = (code: string) => check('const all: unknown[] = [];\n' + code, { ext: 'ts' });
  const result = await testCase(source);
  expect(result.verified, JSON.stringify(result.diagnostics)).toContain('T.read');
  for (const variant of [
    source.replace('this.child = child;', 'child.draw(); this.child = child;'),
    source.replace('this.child = child;', 'all.push(child); this.child = child;'),
    source.replace('this.child = child;', 'all.push(this); this.child = child;'),
    source.replace('new Box(this.doc)', "new Box(this.doc, 'x')"),
    source.replace('axis?: string', "axis: string = 'x'"),
    source.replace('this.child = child;', 'return {child};'),
  ]) {
    const bad = await testCase(variant);
    expect(bad.verified).not.toContain('T.read');
    expect(bad.diagnostics.map((d) => d.message).join(' ')).toContain('throw before setting `y`');
  }
});

test('returned sibling of missing field', async () => {
  const source = `
class T { y!: number; }
type Layout = { size: number, other: number };
function make(): Layout { return { size: new T().y, other: 1 }; }
export class B {
  b: Layout = make();
  /** @ensures Object.is(result, this.b.other) */
  read(): number { return this.b.other; }
  /** @ensures Object.is(result, this.b.size) */
  bad(): number { return this.b.size; }
}
`;
  for (const variant of [source, source.replace('= make();', '= { size: new T().y, other: 1 };')]) {
    const result = await check(variant, { ext: 'ts' });
    expect(result.verified, JSON.stringify(result.diagnostics)).toContain('B.read');
    expect(result.verified).not.toContain('B.bad');
    expect(result.diagnostics.map((d) => d.message).join(' ')).toMatch(/Field b .*undefined/);
    for (const change of [
      variant.replace('other: 1', 'other: new T().y'),
      variant.replace('result, this.b.other', 'result, this.b.size'),
    ]) {
      const bad = await check(change, { ext: 'ts' });
      expect(bad.verified).not.toContain('B.read');
      expect(bad.diagnostics.map((d) => d.message).join(' ')).toMatch(/Field b .*undefined/);
    }
  }
});

describe('a constructor that throws after giving away the object', () => {
  const open = 'let last: P | undefined;';
  const fail = "if (a > 5) throw new Error('a');";
  const parse = `function parse(a: number): number { ${fail} return a; }`;
  const run = async (body: string, before = '', base = '') => {
    const source = `${before}
export class P ${base} {
  x: number;
  y: number = 0;
  constructor(a: number) { ${body} }
  log(): void { this.get(); }
  /** @ensures typeof result === 'number' */
  get(): number { return this.x; }
  /** @ensures typeof result === 'number' */
  other(): number { return this.y; }
}`;
    return check(source, { ext: 'ts' });
  };

  test.each([
    ['a module variable', 'last = this;', open, '', `${fail} this.x = a;`],
    ['a promise callback', 'void Promise.resolve().then(() => this.log());', '', '', `${fail} this.x = a;`],
    ['a helper that throws', 'last = this;', open + parse, '', 'this.x = parse(a);'],
    [
      'a base constructor',
      'super();',
      `${open} class B { constructor() { last = this as P; } }`,
      'extends B',
      `${fail} this.x = a;`,
    ],
  ])('protects the missing field after an escape through %s', async (_, give, before, base, after) => {
    const bad = await run(`${give} ${after}`, before, base);
    expect(bad.verified).not.toContain('P.get');
    expect(bad.verified).toContain('P.other');
    expect(bad.diagnostics.map((d) => d.message).join()).toContain('throw before setting `x`');
    const good = await run(`${give} this.x = 1; ${after}`, before, base);
    expect(good.verified, JSON.stringify(good.diagnostics)).toContain('P.get');
  });
  test.each([
    `${fail} this.x = a; last = this;`,
    `last = this; try { ${fail} } catch {} this.x = a;`,
    'last = this; this.x = a;',
  ])('does not lose a proof for %s', async (body) => {
    expect((await run(body, open)).verified).toContain('P.get');
  });
});

describe('a guard on an omitted base constructor argument', () => {
  const run = (parameter = 'values', args = '', before = '', otherwise = '', outer = '') =>
    check(`
${outer}
class Base {
  constructor(${parameter}) {
    ${before}
    if (values !== undefined) this.inspect();
    ${otherwise}
  }
}
export class Child extends Base {
  constructor() { super(${args}); this.x = 1; }
  inspect() { this.y = this.x; }
  /** @returns {number}
   * @ensures typeof result === 'number' */
  read() { return this.x; }
}`);
  test('checks escapes only in reachable branches of the base', async () => {
    const source = (args: string) => `
class Base {
  constructor(values) {
    if (values !== undefined) values.publish(this);
  }
}
export class Child extends Base {
  constructor(callbacks) { super(${args}); this.x = 1; }
  /** @returns {number}
   * @ensures typeof result === 'number' */
  read() { return this.x; }
}`;
    const good = await check(source(''));
    expect(good.verified, JSON.stringify(good.diagnostics)).toContain('Child.read');
    const bad = await check(source('callbacks'));
    expect(bad.verified).not.toContain('Child.read');
    expect(bad.diagnostics.map((d) => d.message).join()).toMatch(possible);
  });
  test('skips the unreachable callback in the base', async () => {
    const { verified, diagnostics } = await run();
    expect(verified, JSON.stringify(diagnostics)).toContain('Child.read');
  });
  test.each([
    ['an argument', 'values', '1'],
    ['a spread', 'values', '...[1]'],
    ['a default', 'values = 1'],
    ['a rest parameter', '...values'],
    ['an assignment', 'values', '', 'values = 1;'],
    ['a destructuring assignment', 'values', '', '({values} = {values: 1});'],
    ['a shadowed undefined', 'values', '', '', '', 'const undefined = 1;'],
    ['a hoisted function', 'values', '', 'reset();', 'function reset() { values = 1; }'],
    ['another default', 'values, second = (values = 1)'],
    ['the else branch', 'values', '', '', 'else this.inspect();'],
  ])('still checks the callback with %s', async (...[, parameter, args, before, otherwise, outer]) => {
    const { verified, diagnostics } = await run(parameter, args, before, otherwise, outer);
    expect(verified).not.toContain('Child.read');
    expect(diagnostics.map((d) => d.message).join()).toMatch(early);
  });
});

test.each([
  ['const caps = { y: 1 };', 'const', true],
  ['const caps = { y: 1, x: 2 };', 'const', false],
  ['const caps = { y: 1 }; Object.assign(caps, { x: 2 });', 'const', false],
  ['export const caps = { y: 1 };', 'const', false],
  ['const caps = { y: 1, __proto__: { x: 2 } };', 'const', false],
  ['const caps = { y: 1 };', 'let', false],
])('checks a constructor read under a %s table and %s loop key', async (table, declaration, safe) => {
  const code = js(
    `this.y = 0; for (${declaration} key in caps) {
    ${declaration === 'let' ? "key = 'x';" : ''}
    this.y = /** @type {any} */ (this)[key];
  } this.x = a;`,
    '',
    table,
  );
  const result = await check(code);
  if (safe) expect(result.verified, JSON.stringify(result.diagnostics)).toContain('C.read');
  else
    expect(
      result.diagnostics.some((d) => early.test(d.message)),
      JSON.stringify(result.diagnostics),
    ).toBe(true);
});

test.each([
  ['this.start(); f();', true],
  ['const other = this.start(); f(other);', false],
  ['f(this.start());', false],
  ['this.start(); f(this.start());', false],
])('checks which method results can reach an unknown function in %s', async (body, safe) => {
  const code = js(`this.y = 0; ${body} this.x = a;`, 'start() { return this; }').replace(
    '/** @type {number} */ a',
    '/** @type {number} */ a, /** @type {(c?: C) => void} */ f',
  );
  const { verified, diagnostics } = await check(code);
  if (safe) expect(verified, JSON.stringify(diagnostics)).toContain('C.read');
  else expect(diagnostics.map((d) => d.message).join()).toMatch(possible);
});

test('a for-in table key can run a getter before its field is set', async () => {
  const result = await check(
    js(
      'this.y = 0; for (const k in caps) this.y = /** @type {any} */ (this)[k]; this.x = a;',
      'get value() { return this.x; }',
      'const caps = { value: 1 };',
    ),
  );
  expect(result.diagnostics.map((d) => d.message).join()).toMatch(early);
});

test.each<[string, boolean, string?]>([
  ["pick('x')", true],
  ["pick('y')", false],
  ["a ? pick('x') : pick('y')", false],
  ["a ? pick('x') : pick(...['y'])", false],
  ["[pick][0]('y')", false],
  ["pick('x')", false, "key = 'y';"],
])('computed constructor read via %s, safe %s', async (call, safe, change) => {
  const result = await check(
    js(`this.x = a;
    const pick = (key) => { ${change ?? ''} return this[key]; };
    this.y = ${call};`),
    { isolated: true },
  );
  if (safe) expect(result.verified, JSON.stringify(result.diagnostics)).toContain('C.read');
  else {
    expect(result.verified).not.toContain('C.read');
    expect(result.diagnostics.map((d) => d.message).join('\n')).toMatch(early);
  }
});

test.each<[string, boolean]>([
  ['if (a) { this.link = this; } else { this.link = f(); }', true],
  ['if (a) { this.link = this; } else { this.link = f(); } f();', false],
  ['this.link = a ? this : f();', true],
  ['this.link = a ? f() : this;', true],
  ['this.link = a ? this : f(); f();', false],
  ['this.link = a ? this : f(this);', false],
])('conditional self assignment %s', async (body, safe) => {
  const source = js(body + ' this.y = a;').replace(
    '/** @type {number} */ a',
    '/** @type {number} */ a, /** @type {(c?: C) => C} */ f',
  );
  const result = await check(source, { isolated: true });
  if (safe) expect(result.verified, JSON.stringify(result.diagnostics)).toContain('C.read');
  else expect(result.diagnostics.map((d) => d.message).join()).toMatch(possible);
});

test.each<[string, string, boolean]>([
  ['let last;', '', true],
  ['fn();', '', false],
  ['let last = fn();', '', false],
  ['let last;', 'wrapped();', false],
])('closure factory %s followed by %s', async (prepare, later, safe) => {
  const source = js(
    `const wrapped = make(() => { this.y = this.x; }); ${later} this.x = a; if (!a) this.y = a;`,
    'y = 0;',
    `function make(fn) { ${prepare} return function () { return fn(); }; }`,
  );
  const result = await check(source, { isolated: true });
  if (safe) expect(result.verified, JSON.stringify(result.diagnostics)).toContain('C.read');
  else {
    expect(result.verified).not.toContain('C.read');
    expect(result.diagnostics.map((d) => d.message).join()).toMatch(/read before/);
  }
});

test.each([true, false])('method lookup precedes binding the new object, later callback %s', async (later) => {
  const source = js(
    `this.g = this.go.bind(this); ${later ? 'f();' : ''} this.x = a; this.y = a;`,
    'go() { return this.x; }',
    `function change(o, key, descriptor) { Object.defineProperty(o, key, descriptor); }
     function setMethod(o, fn) { o.go = fn; }`,
  ).replace('/** @type {number} */ a', '/** @type {number} */ a, /** @type {() => void} */ f');
  const result = await check(source, { isolated: true });
  if (later) expect(result.diagnostics.map((d) => d.message).join()).toMatch(possible);
  else expect(result.verified, JSON.stringify(result.diagnostics)).toContain('C.read');
});

describe.each([false, true])('a function of the object that other code does not have, isolated: %s', (isolated) => {
  const program = (body: string, members = '', before = '') =>
    js(`${body} this.y = a;`, members, before).replace('/** @type {number} */ a', '$&, /** @type {any} */ o');
  const handler = 'h() { this.z = this.y + 1; }';
  const reg = 'const all = /** @type {any[]} */ ([]); function run() { for (const g of all) g(); }';
  const verified = async (source: string) => (await check(source, { isolated })).verified.includes('C.read');

  test.each<[name: string, safe: string, unsafe: string, members?: string, before?: string]>([
    ['an arrow function in a field', 'this.g = () => this.y; o.go();', 'this.g = () => this.y; o.go(this.g);'],
    [
      'a bound method in a field',
      'this.h = this.h.bind(this); o.go();',
      'this.h = this.h.bind(this); o.h = this.h; o.go();',
      handler,
    ],
    [
      'a constructor that throws',
      "this.g = () => this.y; if (a > 5) throw new Error('a');",
      "this.g = () => this.y; all.push(this.g); if (a > 5) throw new Error('a');",
      '',
      reg,
    ],
    [
      'a constructor that throws before a callback runs',
      "this.g = () => this.y; if (a > 5) throw new Error('a');",
      "Promise.resolve().then(() => this.y); if (a > 5) throw new Error('a');",
    ],
  ])('follows %s', async (_, safe, unsafe, members, before) => {
    expect(await verified(program(safe, members, before))).toBe(true);
    expect(await verified(program(unsafe, members, before))).toBe(false);
  });

  test.each<[name: string, body: string, members?: string]>([
    ['a variable of the module', 'g = () => this.y; runG();'],
    ['an element', 'all[0] = () => this.y; run();'],
    ['Object.assign', 'Object.assign(all, [() => this.y]); run();'],
    ['Reflect.apply', 'Reflect.apply(all.push, all, [() => this.y]); run();'],
    ['a method that returns it', 'o(this.make());', 'make() { return () => this.y; }'],
    ['a method that it calls', 'o(() => this.m()); o();', 'm() { all.push(() => this.y); }'],
    ['a method of the base class', 'o(() => super.toString());', 'toString() { return String(this.y); }'],
    ['an option', 'use({ f: () => this.y });'],
    ['code that only keeps it', 'o.on(() => this.y); o.on = 1;'],
    ['code after an undeclared console', 'all.push(() => this.y); console.warn(a);'],
    ['a conversion', 'use({ f: 1, toString: () => String(this.y) });'],
    ['a promise before a call that can throw', 'Promise.resolve().then(() => this.y); o.f();'],
    ['a promise before a helper that can throw', 'Promise.resolve().then(() => this.y); use(o);'],
  ])('refuses a function that leaves through %s', async (_, body, members) => {
    const before = `${reg} let g = /** @type {any} */ (null); function runG() { g(); }
function use(/** @type {any} */ c) { if (c.f !== 1) c.f(); return String(c); }`;
    expect(await verified(program(body, members, before))).toBe(false);
  });
});

test.each<[name: string, member: string, use: string]>([
  ['+o', 'valueOf()', 'sink = +o;'],
  ['o < 1', 'valueOf()', 'sink = o < 1;'],
  ['o == 1', 'valueOf()', 'sink = o == 1;'],
  ['a template', 'toString()', 'sink = `${o}`;'],
  ['a list in a text', 'toString()', "sink = [o] + '';"],
  ['join', 'toString()', '[o].join();'],
  ['sort', 'toString()', '[o, o].sort();'],
  ['in', 'toString()', 'sink = o in {};'],
  ['delete', 'toString()', 'const all = {}; delete all[o];'],
  ['Reflect.has', 'toString()', 'Reflect.has({}, o);'],
  ['includes of a text', 'toString()', "'a'.includes(o);"],
  ['a start index', 'valueOf()', '[1].includes(1, o);'],
  ['a typed array', 'valueOf()', 'new Uint8Array(1)[0] = o;'],
  ['for of', '*[Symbol.iterator]()', 'for (const one of o) sink = one;'],
  ['a spread', '*[Symbol.iterator]()', 'sink = [...o];'],
  ['a pattern', '*[Symbol.iterator]()', 'const [one] = o; sink = one;'],
  ['an assigned pattern', '*[Symbol.iterator]()', '[sink] = o;'],
  ['a nested pattern', '*[Symbol.iterator]()', '[[sink]] = [o];'],
  ['a pattern of a loop', '*[Symbol.iterator]()', 'for ([sink] of [o]) ;'],
  ['a getter in an assigned pattern', 'get size()', '({ size: sink } = o);'],
])('follows code that %s runs without a call', async (_, member, use) => {
  const body = `{ this.y = this.g(); ${member.startsWith('*') ? 'yield 1;' : 'return 1;'} }`;
  const run = async (first: string, last: string, inner = body) =>
    (
      await check(
        js(
          `this.g = () => this.x; ${first} use(this); ${last}`,
          `${member} ${inner}`,
          `let sink; function use(o) { ${use} }`,
        ),
        { isolated: true },
      )
    ).verified.includes('C.read');
  expect(await run('', 'this.x = a; this.y = a;')).toBe(false);
  expect(await run('this.x = a; this.y = a;', '')).toBe(true);
});

describe.each([true, false])('the receiver of a call, isolated %s', (isolated) => {
  const show = 'const got = []; /** @this {any} */ function show() { got.push(this.y); }';
  const verified = async (body: string, members = '', before = '', set = ' this.y = a;') => {
    const source = js(body + set, members, before).replace(
      '/** @type {number} */ a',
      '/** @type {number} */ a, /** @type {any} */ o',
    );
    return (await check(source, { isolated })).verified.includes('C.read');
  };

  test.each<[name: string, body: string, members?: string, before?: string]>([
    ['a method call', 'this.f = o.f; this.f();'],
    ['a literal key', "this.f = o.f; this['f']();"],
    ['a calculated key', 'this.f = o.f; this[o.k]();'],
    ['an object that holds it', 'this.a = this; this.f = o.f; this.a.f();'],
    ['another name', 'const me = this; this.f = o.f; me.f();'],
    ['a tagged template', 'this.f = o.f; this.f`x`;'],
    ['an optional call', 'this.f = o.f; this.f?.();'],
    ['a getter', 'this.o = o; this.h();', 'get h() { return this.o.f; }'],
    ['a bound function', 'this.f = o.f.bind(this); this.f();'],
    ['Reflect.apply', 'Reflect.apply(o.f, this, []);'],
    ['a replaced method', 'this.m = o.f; this.m();', 'm() {}'],
    ['Object.assign', 'Object.assign(this, o); this.f();'],
    ['Object.defineProperty', "Object.defineProperty(this, 'f', { value: o.f }); this.f();"],
    ['a getter that is not found', "Object.defineProperty(this, 'f', { get: o.f }); this.f;"],
    ['a setter that is not found', "Object.defineProperty(this, 'f', { set: o.f }); this.f = 1;"],
    ['Object.defineProperties', 'Object.defineProperties(this, { f: { get: o.f } }); this.f;'],
    ['a method', 'this.f = o.f; this.m();', 'm() { this.f(); }'],
    ['an arrow function', 'this.f = o.f; const g = () => this.f(); g();'],
    ['one of two functions', 'this.f = () => {}; if (a) this.f = o.f; this.f();'],
    ['a helper', 'this.f = o.f; go(this);', '', 'function go(c) { c.f(); }'],
    ['a conversion', "this.toString = o.f; '' + this;"],
    ['valueOf', 'o.take(this.valueOf());'],
    ['a function expression', 'this.f = function () { o.take(this.y); }; this.f();'],
    ['a declared function', 'this.f = show; this.f();', '', show],
    ['a declared function as a tag', 'this.f = show; this.f`x`;', '', show],
    ['a name that the project also has', 'o.take(this);', '', 'export class Other { take() {} }'],
    ['a callback of a built-in function', '[1].forEach(o.f, this);'],
    ['a function that a key replaces', 'this.f = () => {}; this[o.k] = o.f; this.f();'],
    ['a method that a key replaces', 'this[o.k] = o.f; this.m();', 'm() {}'],
    ['a field that held null', 'this.f ??= o.f; this.f();', 'f = null;'],
    ['a default of a parameter', 'this.f = o.f; const h = (x = this.f()) => x; h();'],
    ['a symbol', 'this[Symbol.hasInstance] = o.f; try { ({}) instanceof this; } catch {}'],
  ])('reaches unknown code through %s', async (_, body, members, before) => {
    expect(await verified(body, members, before)).toBe(false);
  });

  test.each<[name: string, body: string, members?: string, before?: string]>([
    ['its own receiver', 'this.f = o.f; o.on(() => this.f());'],
    ['a block', 'this.f = o.f; const g = () => { this.f(); }; o.on(g);'],
    ['a helper', 'b(this, o);', '', 'function b(s, o) { o.on(() => { s.f(); }); }'],
    ['the receiver of a bound method', 'o.on(this.m.bind(this));', 'm() { this.f(); }'],
    ['an argument', 'o.on(this.m.bind(this));', 'm() { table.g(this); }', 'export const table = JSON.parse("{}");'],
    ['a list', 'o.on(this.m.bind(this));', 'm() { all.push(this); }', 'export const all = [];'],
    ['its result', 'o.on(this.m.bind(this));', 'm() { return this; }'],
    ['a helper with a list', 'o.on(() => { h(this); });', '', 'export const all = []; function h(c) { all.push(c); }'],
    ['a helper that returns it', 'o.on(() => h(this));', '', 'function h(c) { return c; }'],
  ])('gives the object to unknown code later through %s', async (_, body, members, before) => {
    expect(await verified(body, members, before)).toBe(false);
  });

  test.each<[name: string, body: string, members?: string, before?: string]>([
    ['logs', 'this.n = 0; o.on(() => { console.log(1); this.n++; });'],
    ['calls a parameter', 'this.n = 0; o.on(() => { o.draw(1); this.n++; });'],
    [
      'uses another object',
      'this.n = 0; o.on(() => { k.f(); this.n++; });',
      '',
      'class K { f() {} } const k = new K();',
    ],
    ['calls its own method', 'this.n = 0; o.on(() => this.m());', 'm() { this.n++; }'],
  ])('a callback that %s keeps the object', async (_, body, members, before) => {
    expect(await verified(body, members, before)).toBe(true);
  });

  test('reaches unknown code in a class field', async () => {
    const before = '/** @type {any} */ const table = JSON.parse("{}");';
    expect(await verified('', 'f = table.f; x = this.f();', before)).toBe(false);
  });

  test('reaches unknown code in a base class', async () => {
    const base = 'class B { constructor(/** @type {any} */ o) { this.f = o.f; this.f(); } }';
    const source = (body: string) => `${base}
export class C extends B {
  constructor(/** @type {number} */ a, /** @type {any} */ o) { ${body} }
  /** @returns {number}
   * @ensures result !== result || result <= 0 || result > 0 */
  read() { return this.y; }
}`;
    const { verified: names } = await check(source('super(o); this.y = a;'), { isolated });
    expect(names).not.toContain('C.read');
  });

  test.each<[name: string, body: string, members?: string, before?: string, set?: string]>([
    ['the last field is set', 'this.f = o.f; this.y = a; this.f();', '', '', ''],
    ['a method is found', 'this.m(); o.take(1);', 'm() { this.z = 1; }'],
    ['an arrow function is found', 'this.f = () => 1; this.f(); o.take(1);'],
    ['a function does not use it', 'this.f = show; this.f(); o.take(1);', '', 'function show() {}'],
    ['a function only sets a field', 'this.f = function () { this.z = 1; }; this.f();'],
    ['the call has no receiver', 'this.f = o.f; const { f } = this; f();'],
    ['a built-in method gives a boolean', "this.b = this.hasOwnProperty('x'); o.take(1);"],
    ['a descriptor has a value', "Object.defineProperty(this, 'f', { value: 1 }); o.take(1);"],
  ])('stays with the constructor if %s', async (_, body, members, before, set) => {
    expect(await verified(body, members, before, set)).toBe(true);
  });
});

test('a shared helper stays tractable after a constructor stores this in a list', async () => {
  const each = (line: (i: number) => string) => Array.from({ length: 120 }, (_, i) => line(i)).join('\n');
  const helpers = `const open: C[] = [];
    function begin() { ${each((i) => `step${i}();`)} }
    function total() { let n=0; ${each((i) => `n += part${i}();`)} return n; }
    ${each(
      (i) => `function part${i}(){return ${i};}
      function step${i}(){const add=()=>${i}; return add()+total();}`,
    )}`;
  const body = 'open.push(this); begin(); this.y = a; this.x = a;';
  const folder = join(directory, String(++count));
  mkdirSync(folder);
  const main = join(folder, 'main.ts');
  writeFileSync(
    join(folder, 'session.ts'),
    helpers +
      `export class C {
    x: number;
    y: number;
    constructor(a:number) { ${body} }
  }`,
  );
  writeFileSync(
    main,
    `import type { C } from './session.js';
    export type Owner = {session: C};
    /** @ensures result === (n > 0) */
    export function positive(n:number):boolean {return n > 0;}`,
  );
  const ok = await verify([main]);
  expect(ok.diagnostics).toEqual([]);
  expect(ok.verified).toContain('positive');
});

test('a direct call to a local arrow still detects a read from the list', async () => {
  const before = `const open: C[] = [];
    function step() { const add = () => open[0]!.y; return add(); }`;
  const wrong = await check(typed('open.push(this); step(); this.y = a; this.x = a;', '', before), { ext: 'ts' });
  expect(wrong.verified).not.toContain('C.read');
  expect(wrong.diagnostics[0]?.message).toMatch(/read before/);
});

test('exhaustive switches on a readonly constructor discriminant assign a field', async () => {
  const source = `type Strategy = { readonly kind: 'head'; readonly max: number } | { readonly kind: 'tail'; readonly max: number };

export class Keeper {
  private readonly head: number;

  constructor(strategy: Strategy) {
    switch (strategy.kind) {
      case 'head':
        this.head = strategy.max;
        break;
      case 'tail':
        this.head = 0;
        break;
    }
  }

  /** @ensures implies(total <= 0 && this.head >= 0, result === 0) */
  shown(total: number): number {
    return Math.max(0, Math.min(total, this.head));
  }
}
`;
  const run = (s: string) => check(s, { ext: 'ts' });
  const right = await run(source);
  expect(right.diagnostics).toEqual([]);
  expect(right.verified).toContain('Keeper.shown');
  const bad = await run(source.replace('result === 0', 'result === 1'));
  expect(bad.diagnostics[0]?.message).toMatch(/Postcondition failed/);
  const missed = await run(source.replace("case 'tail':", "case 'tail': break;"));
  expect(missed.verified).not.toContain('Keeper.shown');
  const extra = await run(source.replace('type Strategy = ', "type Strategy = {readonly kind: 'other'} | "));
  expect(extra.verified).not.toContain('Keeper.shown');
  const cast = await run(source + "\nfunction make() {return new Keeper({kind:'other'} as any);}");
  expect(cast.verified).not.toContain('Keeper.shown');
});

test('Object.assign copies required fields from private numeric defaults', async () => {
  const source = `const defaults = { minScale: 0.5 };
    export class Shape {
      declare minScale: number;
      constructor() { Object.assign(this, defaults); }
      /** @ensures same: Object.is(result, this.minScale) */
      getMinScale(): number { return this.minScale; }
    }`;
  const run = (s: string) => check(s, { ext: 'ts' });
  const right = await run(source);
  expect(right.diagnostics).toEqual([]);
  expect(right.verified).toContain('Shape.getMinScale');
  const wrong = await run(source.replace('Object.is', '!Object.is'));
  expect(wrong.diagnostics[0]?.message).toMatch(/Postcondition failed/);
  for (const text of [
    source.replace('const defaults', 'export const defaults'),
    source.replace('export class', 'function clear() { Reflect.deleteProperty(defaults,"minScale"); } export class'),
  ]) {
    const bad = await run(text);
    expect(bad.verified).not.toContain('Shape.getMinScale');
    expect(bad.diagnostics[0]?.message).toMatch(
      text.includes('deleteProperty') ? /can change it or pass it on/ : /can be undefined/,
    );
  }
});

describe.each([false, true])('outside receivers, isolated: %s', (isolated) => {
  test('a caller can supply a getter after its list gets the new object', async () => {
    const source = js(
      'this.p = b; b.list.push(this); this.y = b.x; this.x = a; this.list = [];',
      '/** @type {C[]} */\nlist;\n/** @type {C} */\np;\n/** @type {number} */\nx;\n/** @type {number} */\ny;',
    ).replace('*/ a)', '*/ a, /** @type {C} */ b)');
    const result = await check(source, { isolated });
    expect(result.verified).not.toContain('C.read');
    expect(result.diagnostics.map((d) => d.message).join(' ')).toMatch(possible);
  });
  test.each([
    ['a structural method', 'Sink', 'o.take(this);'],
    ['a class method', 'Log', 'o.take(this);'],
    ['a method on an alias', 'Log', 'const other = o; other.take(this);'],
    ['a getter', '{ size: number }', 'all.push(this); const z = o.size;'],
    ['a setter', '{ size: number }', 'all.push(this); o.size = 1;'],
    ['a conversion', '{}', 'all.push(this); const z = `${o}`;'],
    ['a calculated replacement', 'string', 'const k = new Log(); k[o] = f; k.take(this);'],
  ])('checks %s while the object is incomplete', async (_, type, action) => {
    const source = (body: string) =>
      js(
        body,
        '',
        `
/** @typedef {{ take: (c: C) => void }} Sink */
/** @type {C[]} */ const all = [];
export class Log { take(/** @type {C} */ c) {} }`,
      ).replace('/** @type {number} */ a', `/** @type {number} */ a, /** @type {${type}} */ o, /** @type {any} */ f`);
    const bad = await check(source(`${action} this.y = a;`), { isolated });
    expect(bad.verified).not.toContain('C.read');
    expect(bad.diagnostics.map((d) => d.message).join('\n')).toMatch(possible);
    const good = await check(source(`this.y = a; ${action}`), { isolated });
    expect(good.verified, JSON.stringify(good.diagnostics)).toContain('C.read');
  });
});

test('repeated reads resolve a binding once per checker even when programs share a source file (#4231)', () => {
  const file = join(directory, 'shared.ts');
  const source = ts.createSourceFile(file, 'const { x } = { x: 42 }; x;', ts.ScriptTarget.Latest, true);
  const useSite = (source.statements[1] as ts.ExpressionStatement).expression;
  const options = { noLib: true, strict: true };
  const host = ts.createCompilerHost(options);
  host.getSourceFile = (path) => (path === file ? source : undefined);
  for (const noUncheckedIndexedAccess of [false, true]) {
    const checker = ts.createProgram([file], { ...options, noUncheckedIndexedAccess }, host).getTypeChecker();
    const lookups = vi.spyOn(checker, 'getSymbolAtLocation');
    for (let i = 0; i < 10; i++) expect(literalProperty(useSite, checker)?.getText()).toBe('42');
    expect(lookups.mock.calls.filter(([at]) => at === useSite)).toHaveLength(1);
    lookups.mockRestore();
  }
});

test('isolated constant methods ignore an unrelated use of a sibling base, without assuming receiver fields', async () => {
  const folder = join(directory, String(++count));
  mkdirSync(folder);
  const base = join(folder, 'base.js');
  const sibling = join(folder, 'sibling.js');
  const good = join(folder, 'good.js');
  writeFileSync(base, 'export class Base { dispatch(){ return this.copy; } }');
  writeFileSync(
    sibling,
    `import { Base } from './base.js';
    class Early extends Base {
      constructor(){ super(); this.copy = this.late; this.late = 1; }
    }
    /** @ensures result === true */
    export function marker(){ return true; }`,
  );
  const source = `import { Base } from './base.js';
    export class Good extends Base {
      unused(){ return this.dispatch(); }
      /** @ensures result === true */
      ok(){ return true; }
      /** @ensures result === 'ready' */
      get status(){return 'ready';}
    }`;
  writeFileSync(good, source);
  const run = (files: string[]) => verify(files, { isolated: true, proofLevels: true });
  const alone = await run([good]);
  expect(alone.verified.toSorted()).toEqual(['Good.get.status', 'Good.ok']);
  for (const files of [
    [good, sibling],
    [sibling, good],
  ]) {
    const report = await run(files);
    expect(report.diagnostics).toEqual([]);
    expect(report.proofLevels?.filter((p) => p.file === good)).toEqual(alone.proofLevels);
  }
  writeFileSync(good, source.replace('result === true', 'result === false'));
  expect((await run([sibling, good])).diagnostics.map((d) => d.message)).toContain('Postcondition failed');
  for (const unsafe of [
    source.replace('return true;', 'return this.dispatch();'),
    source.replace('result === true', 'result === this.copy'),
    source.replace('result === true', 'result === this.unused()'),
    source.replace('unused()', 'constructor(){ super(); this.copy=this.late; this.late=1; } unused()'),
    source.replace('export class', '/** @invariant this.copy === 1 */\nexport class'),
  ]) {
    writeFileSync(good, unsafe);
    const report = await run([good, sibling]);
    expect(report.verified).toEqual(['marker']);
    const diagnostic = report.diagnostics.find((d) => early.test(d.message));
    expect(diagnostic?.affected).toMatchObject([
      { file: good, name: 'Good.ok' },
      { file: good, name: 'Good.get.status' },
    ]);
  }
  writeFileSync(good, source);
  for (const clause of ['result === true', 'result === this.copy']) {
    writeFileSync(
      base,
      `export class Base {
      dispatch(){return this.copy;}
      /** @ensures ${clause} */
      ok(){ return true; }
    }`,
    );
    const report = await run([sibling, good]);
    if (clause === 'result === true') expect(report.verified).toContain('Good.ok');
    else expect(report.diagnostics.some((d) => early.test(d.message))).toBe(true);
  }
});
