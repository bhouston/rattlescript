import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, expect, test } from 'vitest';
import { verify } from '../packages/core/src/verify.js';

// Any assignment may state the type of a field, so every one of them counts.
const dir = mkdtempSync(join(tmpdir(), 'verifyscript-nested-field-types-'));
afterAll(() => rmSync(dir, { recursive: true, force: true }));
let index = 0;
async function check(code: string, isolated = true, ext = 'js', others: Record<string, string> = {}) {
  const folder = join(dir, String(++index));
  mkdirSync(folder);
  for (const [name, text] of Object.entries(others)) writeFileSync(join(folder, name), text);
  const path = join(folder, 'main.' + ext);
  writeFileSync(path, code);
  const { verified, diagnostics } = await verify([path], { isolated, numericMode: 'float64' });
  return { verified, messages: diagnostics.map((d) => d.message) };
}

// `new A([1, 2]).m()` is NaN, and neither the array nor its field is NaN.
const read = `
  /** @returns {float64}
   * @ensures Object.is(result, this.a) || Number.isNaN(this.a) */
  m() { return this.a * 1; }
`;
const cls = (members: string, head = 'A') => `export class ${head} {\n  ${members}\n${read}}\n`;
// The product takes the solver seconds to prove.
const quick = (code: string) => code.replace('this.a * 1', 'this.a');
const array = '\n/** @type {Array<number>} */\n';
const zero = 'constructor() { this.a = 0; }\n';
const nested = (type = 'Array<number>', name = 'a') =>
  `Field ${name} is declared as ${type} outside the top level of the constructor of its class. ` +
  'Declare the type there or on a class field';
const outside = 'Field a is declared as Array<number> outside the top level of the constructor of its class. ';
const conflict = (own: string, other: string, name = 'a') =>
  `Field ${name} is declared as ${own} and also as ${other}. Declare one type`;

const undeclared: [string, string][] = [
  ['method', cls(`${zero} set(v) {${array}this.a = v; }`)],
  ['if', cls(`constructor(a) { if (a) {${array}this.a = a; } }`)],
  ['if without a block', cls(`constructor(a) { if (a)${array}this.a = a; }`)],
  ['else', cls(`constructor(a) { if (!a) this.a = 0; else {${array}this.a = a; } }`)],
  ['loop', cls(`constructor(a) { for (const v of a) {${array}this.a = v; } }`)],
  ['try', cls(`constructor(a) { try {${array}this.a = a; } catch {} }`)],
  ['switch', cls(`constructor(a) { switch (a) { default:${array}this.a = a; } }`)],
  ['block', cls(`constructor(a) { {${array}this.a = a; } }`)],
  ['label', cls(`constructor(a) { x: {${array}this.a = a; } }`)],
  ['arrow', cls(`${zero} set(v) { const f = () => {${array}this.a = v; }; f(); }`)],
  ['function', cls(`${zero} set(v) { (function () {${array}this.a = v; }).call(this); }`)],
  ['setter', cls(`${zero} set b(v) {${array}this.a = v; }`)],
  ['quoted name', cls(`${zero} set(v) {${array}this['a'] = v; }`)],
  ['parentheses', cls(`${zero} set(v) {${array}(this.a) = v; }`)],
  ['parenthesized assignment', cls(`${zero} set(v) {${array}(this.a = v); }`)],
  ['logical assignment', cls(`${zero} set(v) {${array}this.a ||= v; }`)],
  ['chain', cls(`${zero} set(v) {${array}this.a = this.b = v; }`)],
  ['second in a chain', cls(`${zero} set(v) {${array}this.b = this.a = v; }`)],
  ['return', cls(`${zero} set(v) {${array}return this.a = v; }`)],
  ['no value, in the constructor', cls(`constructor() {${array}this.a; }`)],
  ['no value, in a method', cls(`${zero} set(v) {${array}this.a; this.a = v; }`)],
  ['alias of this', cls(`${zero} set(v) { const self = this;${array}self.a = v; }`)],
  ['Object.assign', cls(`constructor(v) { Object.assign(this, {${array}a: v }); }`)],
  ['defineProperty', cls(`constructor(v) {${array}Object.defineProperty(this, 'a', { value: v }); }`)],
  [
    'defineProperties in a method',
    cls(`${zero} set(v) { Object.defineProperties(this, {${array}a: { value: v } }); }`),
  ],
  ['static block', cls(`${zero} static { const b = new A();${array}b.a = [1]; }`)],
  ['parameter of a function', cls(zero) + `/** @param {A} b */\nexport function f(b, v) {${array}b.a = v; }\n`],
  ['untyped parameter', cls(zero) + `export function f(b, v) {${array}b.a = v; }\n`],
  ['derived class', cls(zero) + `export class B extends A { set(v) {${array}this.a = v; } }\n`],
  [
    'constructor of a derived class',
    cls(zero) + `export class B extends A { constructor(v) { super();${array}this.a = v; } }\n`,
  ],
  ['field of a derived class', cls(zero) + `export class B extends A {${array}a = K; }\n`],
  ['derived class expression', cls(zero) + `export const B = class extends A { set(v) {${array}this.a = v; } };\n`],
  [
    'base class',
    `export class B { set(v) {${array}this.a = v; } }\n` + cls('constructor() { super(); this.a = 0; }', 'A extends B'),
  ],
];

test.each(undeclared)('does not read a field as a number that is typed elsewhere: %s', async (_, code) => {
  const { verified, messages } = await check(code);
  expect(verified).toEqual([]);
  expect(messages).toEqual([expect.stringContaining(outside)]);
});

// Reading the field as a number needs its type at the top level of the constructor.
test.each([true, false])('names the place for the declaration, isolated: %s', async (isolated) => {
  // Without isolated mode, TypeScript reports the same mismatch as well.
  const { verified, messages } = await check(undeclared[0]![1], isolated);
  expect(verified).toEqual([]);
  expect(messages).toContain(nested());
});

test('finds a type in the module of an imported class and in the module that imports it', async () => {
  const base = `export class Base { constructor() { this.a = 0; }\n set(v) {${array}this.a = v; } }\n`;
  const use = "import { Base } from './base.js';\n";
  const reader = `export class R {
  /** @param {Base} b
   * @returns {float64}
   * @ensures Object.is(result, b.a) || Number.isNaN(b.a) */
  f(b) { return b.a * 1; }
}
`;
  expect(await check(use + cls('', 'A extends Base'), true, 'js', { 'base.js': base })).toMatchObject({
    verified: [],
    messages: [nested()],
  });
  expect(await check(use + reader, true, 'js', { 'base.js': base })).toMatchObject({
    verified: [],
    messages: [nested()],
  });
  const plain = { 'base.js': 'export class Base { constructor() { this.a = 0; } }\n' };
  expect(await check(use + reader, true, 'js', plain)).toMatchObject({ verified: ['R.f'], messages: [] });
  expect(await check(use + reader + `export function g(b, v) {${array}b.a = v; }\n`, true, 'js', plain)).toMatchObject({
    verified: [],
    messages: [expect.stringContaining(outside)],
  });
});

const same = (field: string, returns = 'float64') =>
  `\n/** @returns {${returns}}\n * @ensures Object.is(result, this.${field}) */\nget() { return this.${field}; }\n`;
const typed = (type: string, value = '0') => `constructor() {\n/** @type {${type}} */\nthis.a = ${value}; }\n`;
const later = (type: string, value = 'v') => `set(v) {\n/** @type {${type}} */\nthis.a = ${value}; }\n`;
const plain = (members: string) => `export class A {\n${members}\n}\n`;

test.each([
  ['number', 'Array<number>'],
  ['uint8', 'number'],
  ['float64', 'string'],
  ['number', 'number|null'],
  ['boolean', 'number'],
  ['Array<number>', 'Array<string>'],
  ['string', 'number'],
])('rejects a field declared as %s and as %s', async (own, other) => {
  for (const [first, second] of [
    [typed(own), later(other)],
    [`\n/** @type {${own}} */\na = K;\n`, later(other)],
    [`constructor(v) {\n/** @type {${own}} */\nthis.a = 0;\n/** @type {${other}} */\nthis.a = v; }\n`, ''],
  ] as const) {
    const { verified, messages } = await check(plain(first + second + same('a')));
    expect(verified).toEqual([]);
    expect(messages[0]).toMatch(
      /^(?:Conflicting field types for a|Field a is declared as .* (?:and also as|but holds) .*)$/,
    );
  }
});

test('does not fall back to a string field whose types disagree', async () => {
  const members = typed('string', "''") + later('number');
  const claim =
    '/** @returns {boolean}\n * @ensures result === true */\n' +
    'm() { return this.eq(); }\n eq(\n/** @type {string} */\ns = this.a) { return s === s; }\n';
  expect((await check(plain(members + claim))).verified).toEqual([]);
  // Another method of the class does not depend on the field.
  const other = 'b = 1;\n/** @returns {float64}\n * @ensures Object.is(result, this.b) */\nm() { return this.b; }\n';
  expect(await check(plain(members + other))).toMatchObject({ verified: ['A.m'], messages: [] });
});

test.each([
  ['number', '0', 'number'],
  ['float64', '0', 'float64'],
  ['boolean', 'true', 'boolean'],
])('accepts a nested type that agrees with the constructor: %s', async (type, value) => {
  for (const place of [
    later(type),
    `constructor2() {}\nset(v) { if (v) {\n/** @type {${type}} */\nthis.a = v; } }\n`,
    `set(v) { const self = this;\n/** @type {${type}} */\nself.a = v; }\n`,
  ]) {
    const returns = type === 'boolean' ? 'boolean' : 'float64';
    const claim = `\n/** @returns {${returns}}\n * @ensures result === this.a || !(this.a === this.a) */\nget() { return this.a; }\n`;
    expect(await check(plain(typed(type, value) + place + claim))).toMatchObject({ verified: ['A.get'], messages: [] });
  }
});

test.each([
  [
    'a plain number without a type in the constructor',
    plain('constructor() { this.a = 0; }\n' + later('number') + same('a')),
  ],
  ['a type that the declared one covers', plain(typed('number|null') + later('null', 'null') + read)],
  ['another spelling', plain(typed('?number') + later('number | null') + read)],
  ['a static field', plain(`constructor() { this.a = 0; }\nstatic set(v) {${array}this.a = v; }\n` + same('a'))],
  ['a static block', plain(`constructor() { this.a = 0; }\nstatic {${array}this.a = K; }\n` + same('a'))],
  ['another class', plain(typed('number') + same('a')) + `class B { constructor(v) {${array}this.a = v; } }\n`],
  [
    'a class with a base class from elsewhere',
    "import { E } from 'events';\n" +
      plain(typed('number') + same('a')) +
      `class B extends E { constructor(v) { super();${array}this.a = v; } }\n` +
      `class D extends E.Emitter { constructor(v) { super();${array}this.a = v; } }\n` +
      `class C extends EventTarget { constructor(v) { super();${array}this.a = v; } }\n`,
  ],
  ['a different field', plain(`constructor(v) { this.a = 0; if (v) {${array}this.b = v; } }\n` + same('a'))],
])('accepts %s', async (_, code) => {
  const { verified, messages } = await check(
    code
      .replaceAll('this.a * 1', 'this.a === null ? 1 : 1')
      .replaceAll('Object.is(result, this.a) || Number.isNaN(this.a)', 'result === 1'),
  );
  expect({ verified: verified.length, messages }).toEqual({ verified: 1, messages: [] });
});

test('rejects a class whose base may be this class', async () => {
  const mixin = `export const mix = (Base) => class extends Base { set(v) {${array}this.a = v; } };\n`;
  expect(await check(cls(zero) + mixin)).toMatchObject({ verified: [], messages: [nested()] });
});

test('checks a TypeScript class', async () => {
  const code = (type: string) =>
    `export class A {\n  a: number = 0;\n  set(v: number) {\n/** @type {${type}} */\nthis.a = v; }\n` +
    '  /** @ensures Object.is(result, this.a) */\n  get(): number { return this.a; }\n}\n';
  expect(await check(code('Array<number>'), false, 'ts')).toMatchObject({
    verified: [],
    messages: [conflict('number', 'Array<number>')],
  });
  expect(await check(code('number'), false, 'ts')).toMatchObject({ verified: ['A.get'], messages: [] });
});

test('asks for a nested comment on its own line', async () => {
  const code = cls(`${zero} set(v) { /** @type {Array<number>} */ this.a = v; }`);
  const message = 'Put the @type comment of this.a on its own line';
  expect(await check(code)).toMatchObject({ verified: [], messages: [message] });
  const inner = cls(`${zero} set(v) { if (v && (/** @type {Array<number>} */ this.a = v)) return; }`);
  expect(await check(inner)).toMatchObject({ verified: [], messages: [message] });
});

const other = `class B { constructor() {${array}this.a = []; } }\n`;
const readA = 'constructor() { this.a = 0; this.b = new B(); }\n';
test.each([
  [
    'a name of a function expression',
    cls(`${zero} name(v) { const b = new B(); (function b() { return b; })();${array}b.a = v; }`) + other,
  ],
  ['a field that holds a new object', cls(`${readA} name(v) {${array}this.b.a = v; }`) + other],
  [
    'a declared field',
    cls(`constructor(b) { this.a = 0;\n/** @type {B} */\nthis.b = b; }\n name(v) {${array}this.b.a = v; }`) + other,
  ],
  [
    'a nullable field',
    cls(`constructor() { this.a = 0;\n/** @type {?B} */\nthis.b = null; }\n name(v) {${array}this.b.a = v; }`) + other,
  ],
  ['a parameter', cls(`${zero}\n/** @param {B} b */\nname(b, v) {${array}b.a = v; }`) + other],
  ['a new local', cls(`${zero} name(v) { const b = new B();${array}b.a = v; }`) + other],
  ['a declared local', cls(`${zero} name(v) {\n/** @type {B} */\nconst b = v.b;${array}b.a = v; }`) + other],
  [
    'a local that reads a field',
    cls(`${readA} name(v) { const { a } = v; const b = this.b;${array}b.a = v; }`) + other,
  ],
  [
    'a local that shadows',
    cls(`${zero}\n/** @param {A} b */\nname(b, v) { { const b = new B();${array}b.a = v; } }`) + other,
  ],
  ['a cast', cls(`${zero} name(v) {${array}(/** @type {B} */ (v)).a = v; }`) + other],
  ['an element', cls(`${zero}\n/** @param {Array<B>} b */\nname(b, v) {${array}b[0].a = v; }`) + other],
  [
    'a result',
    cls(`${zero}\n/** @returns {B} */\nmake() { return new B(); }\n name(v) {${array}this.make().a = v; }`) + other,
  ],
  ['a plain object', cls(`${zero} name(v) { const o = {};${array}o.a = v; }`)],
  ['a class', cls(zero) + `class C {}${array}C.a = [];\n`],
  ['another function', cls(zero) + `/** @param {B} b */\nexport function f(b, v) {${array}b.a = v; }\n` + other],
])('ignores the type of a field of another class: %s', async (_, code) => {
  expect(await check(quick(code))).toMatchObject({ verified: ['A.m'], messages: [] });
});

test('names an unknown `this`', async () => {
  const { messages } = await check(cls(`${zero} set(v) { (function () {${array}this.a = v; }).call(this); }`));
  expect(messages).toEqual([
    expect.stringMatching(/because the class of this is unknown\. Use an arrow function here$/),
  ]);
});

const unknown = (line: number, target: string, object: string) =>
  `Field a is declared as Array<number> outside the top level of the constructor of its class. ` +
  `The assignment to ${target} in line ${line} may reach this field, because the class of ${object} is unknown. ` +
  `Declare the type of ${object} with a class that can be found`;
test.each([
  ['untyped parameter', `${zero} name(b, v) {${array}b.a = v; }`, unknown(5, 'b.a', 'b')],
  [
    'untyped field',
    `constructor(b) { this.a = 0; this.b = b; }\n name(v) {${array}this.b.a = v; }`,
    unknown(5, 'this.b.a', 'this.b'),
  ],
  ['reassigned local', `${zero} name(v) { let b = new B(); b = v;${array}b.a = v; }`, unknown(5, 'b.a', 'b')],
  ['object type', `${zero}\n/** @param {Object} b */\nname(b, v) {${array}b.a = v; }`, unknown(7, 'b.a', 'b')],
  ['any', `${zero}\n/** @param {any} b */\nname(b, v) {${array}b.a = v; }`, unknown(7, 'b.a', 'b')],
  [
    'class that cannot be found',
    `${zero}\n/** @param {Q} b */\nname(b, v) {${array}b.a = v; }`,
    unknown(7, 'b.a', 'b'),
  ],
  [
    'field with two types',
    `constructor() { this.a = 0;\n/** @type {B} */\nthis.b = new B(); }\n name(v) {\n/** @type {A} */\nthis.b = v;${array}this.b.a = v; }`,
    unknown(9, 'this.b.a', 'this.b'),
  ],
  [
    'field with another store',
    `${readA} name(v) { this.b = v;${array}this.b.a = v; }`,
    unknown(5, 'this.b.a', 'this.b'),
  ],
  ['constructor that returns', `${zero} name(v) { const b = new C(v);${array}b.a = v; }`, unknown(5, 'b.a', 'b')],
])('asks for the type of an unknown receiver: %s', async (_, members, message) => {
  const more = other + 'class C { constructor(v) { return v; } }\n';
  expect(await check(cls(members) + more)).toMatchObject({ verified: [], messages: [message] });
});

test.each([
  ['the class', 'A'],
  ['a union with the class', 'B|A'],
  ['a derived class', 'D'],
])('counts a receiver of a related class: %s', async (_, type) => {
  const code =
    cls(`${zero}\n/** @param {${type}} b */\nname(b, v) {${array}b.a = v; }`) + other + 'class D extends A {}\n';
  expect(await check(code)).toMatchObject({ verified: [], messages: [nested()] });
});

const typedArray = '/** @type {Array<number>} */';
const holds = (value: string, declared: boolean) =>
  declared
    ? `Field a is declared as number but holds ${value}, which has another type. Declare one type`
    : `Field a holds ${value}, which is not a number. Declare its type`;
test.each([
  ['cast', `set(v) { this.a = ${typedArray} (v); }`, '(v)'],
  ['local', `set(v) {${array}const w = v; this.a = w; }`, 'w'],
  ['let', `set(v) {${array}let w = v; w = v; this.a = w; }`, 'w'],
  ['untyped local', `set(v) { const w = ${typedArray} (v); this.a = w; }`, 'w'],
  ['late local', `set(v) { let w; w = ${typedArray} (v); this.a = w; }`, 'w'],
  ['literal local', 'set() { const w = [1, 2]; this.a = w; }', 'w'],
  ['parameter', '\n/** @param {Array<number>} v */\nset(v) { this.a = v; }', 'v'],
  ['readonly array', '\n/** @param {ReadonlyArray<number>} v */\nset(v) { this.a = v; }', 'v'],
  ['typed array', '\n/** @param {Float32Array} v */\nset(v) { this.a = v; }', 'v'],
  ['outer parameter', '\n/** @param {string} v */\nset(v) { const f = () => { this.a = v; }; f(); }', 'v'],
  ['default', 'set(v = [1, 2]) { this.a = v; }', 'v'],
  [
    'method',
    '\n/** @returns {Array<number>} */\nlist() { return [1]; }\n set() { this.a = this.list(); }',
    'this.list()',
  ],
  ['function', 'set() { this.a = list(); }', 'list()'],
  [
    'getter',
    '\n/** @returns {Array<number>} */\nget list() { return [1]; }\n set() { this.a = this.list; }',
    'this.list',
  ],
  [
    'field',
    `constructor2(v) {${array}this.c = v; }\n set() { this.a = this.c; }`.replace('constructor2', 'constructor'),
    'this.c',
  ],
  ['field of another object', '\n/** @param {B} b */\nset(b) { this.a = b.a; }', 'b.a'],
  ['conditional', `set(v) { this.a = v ? 1 : ${typedArray} (v); }`, `v ? 1 : ${typedArray} (v)`],
  ['nullish', '\n/** @param {?Array<number>} v */\nset(v) { this.a = v ?? 0; }', 'v ?? 0'],
  ['new', 'set() { this.a = new B(); }', 'new B()'],
  ['new local', 'set() { const w = new B(); this.a = w; }', 'w'],
  ['alias of this', `set(v) { const self = this; self.a = ${typedArray} (v); }`, '(v)'],
  ['parameter of the class', `\n/** @param {A} b */\nset(b, v) { b.a = ${typedArray} (v); }`, '(v)'],
  ['addition', '\n/** @param {string} v */\nset(v) { this.a += v; }', 'v'],
  ['Object.assign', '\n/** @param {string} v */\nset(v) { Object.assign(this, { a: v }); }', 'v'],
])('does not store a value of another type in a number: %s', async (_, members, value) => {
  const start = members.startsWith('constructor') ? 'a = 0;\n' : zero;
  const more =
    other +
    '/** @returns {Array<number>} */\nfunction list() { return [1]; }\n/** @typedef {{x: number}} P */\nconst last = 0;\n';
  for (const type of ['', '\n/** @type {number} */\na = 0;\n']) {
    const code = cls((type || start) + (type && start === zero ? 'constructor() {}\n' : '') + members) + more;
    expect(await check(code)).toMatchObject({ verified: [], messages: [holds(value, !!type)] });
  }
});

test.each([
  ['object', '\n/** @param {Object} v */\nset(v) { this.a = v; }'],
  ['alias', '\n/** @param {P} v */\nset(v) { this.a = v; }'],
  ['async function', 'set() { this.a = later(); }'],
])('takes the type error of TypeScript for a value: %s', async (_, members) => {
  const more = '/** @typedef {{x: number}} P */\nasync function later() { return 1; }\n';
  const code = cls('\n/** @type {number} */\na = 0;\n' + members) + more;
  const message = expect.stringContaining('Field a is given a value of another type');
  expect(await check(code)).toMatchObject({ verified: [], messages: [message] });
});

test.each([
  ['untyped', 'set(v) { this.a = v; }'],
  ['any', 'set(v) { this.a = /** @type {any} */ (v); }'],
  ['number cast', 'set(v) { this.a = /** @type {number} */ (v); }'],
  ['nullish default', '\n/** @param {?number} v */\nset(v) { this.a = v ?? 0; }'],
  [
    'length',
    '\n/** @param {Array<number>} v */\nset(v) { this.a = v && v.length; this.a = v.length; }'.replace(
      'v && v.length; this.a = ',
      '',
    ),
  ],
  ['optional with a default', '\n/** @param {number=} v */\nset(v = 1) { this.a = v; }'],
  ['constant union', '\n/** @param {(Once|Repeat)} v */\nset(v) { this.a = v; }'],
  ['numeric alias', '\n/** @param {N} v */\nset(v) { this.a = v; }'],
  ['reused local', 'set(v) { let w = null; w = v; this.a = w; }'],
  ['shadowed', '\n/** @param {string} v */\nset(v) { { const v = 1; this.a = v; } }'],
  ['a name reused elsewhere', `set(v) { this.a = v; }\n f() { let v; v = ${typedArray} (this.c); return v; }`],
  ['another object', '\n/** @param {B} b\n * @param {Array<number>} v */\nset(b, v) { b.a = v; }'],
  // A plain object that is filled for export looks the same.
  ['a store through an unknown object', '\n/** @param {string} v */\nset(b, v) { b.a = v; }'],
  ['a cycle', 'set() { this.a = this.a; let w = this.a; w = w; this.a = w; }'],
])('accepts a stored value: %s', async (_, members) => {
  const more = other + '/** @typedef {number} N */\nconst Once = 1;\nconst Repeat = 2;\n';
  expect(await check(quick(cls(zero + members) + more))).toMatchObject({ verified: ['A.m'], messages: [] });
});

test.each([
  ['string', "''", 'number'],
  ['boolean', 'false', 'string'],
  ['Array<number>', '[]', 'Array<string>'],
  ['Array<number>', '[]', 'string'],
  ['B', 'new B()', 'C'],
  ['number|null', 'null', 'string'],
])('rejects a stored value outside the declared type %s', async (type, value, stored) => {
  const code = (param: string) =>
    plain(
      `${typed(type, value)}\n/** @param {${param}} v */\nset(v) { this.a = v; }\n` +
        '/** @returns {boolean}\n * @ensures result === (this.a === this.a) */\nget() { return this.a === this.a; }',
    ) + 'class B { constructor() { this.x = 0; } }\nclass C { constructor() { this.x = 0; } }\nclass D extends B {}\n';
  expect((await check(code(stored))).messages[0]).toBe(
    `Field a is declared as ${type} but holds v, which has another type. Declare one type`,
  );
  expect((await check(code(type))).messages.join()).not.toContain('which has another type');
  if (type === 'B') expect((await check(code('D'))).messages.join()).not.toContain('which has another type');
});

const strings = '\n/** @param {string} v */\n';
test.each([
  ['descriptor', `${strings}set(v) { Object.defineProperty(this, 'a', { value: v, writable: true }); }`, 'v'],
  [
    'short descriptor',
    '\n/** @param {string} value */\nset(value) { Object.defineProperty(this, "a", { value }); }',
    'value',
  ],
  ['descriptor list', `${strings}set(v) { Object.defineProperties(this, { a: { value: v } }); }`, 'v'],
  ['short property', '\n/** @param {string} a */\nset(a) { Object.assign(this, { a }); }', 'a'],
  ['comma', `${strings}set(v) { this.a = (v, v); }`, '(v, v)'],
  ['nullable operand', '\n/** @param {?B} v */\nset(v) { this.a = v && 1; }', 'v && 1'],
  ['null operand', 'set() { this.a = null && 1; }', 'null && 1'],
  ['right operand', `${strings}set(v) { this.a = 0 || v; }`, '0 || v'],
  ['object in a local', 'set() { const w = new B(); this.a = w || 1; }', 'w || 1'],
  ['built-in object in a local', 'set() { const w = new Map(); this.a = w ?? 1; }', 'w ?? 1'],
  ['comparison in a local', 'set(v) { const w = v > 1; this.a = w || 1; }', 'w || 1'],
  ['field behind another', `set(v) { this.c = ${typedArray} (v); this.b = this.c; this.a = this.b; }`, 'this.b'],
  ['new of an unknown class', 'set() { this.a = new Q(); }', 'new Q()'],
  ['new of a member', 'set(lib) { this.a = new lib.Q(); }', 'new lib.Q()'],
  ['a cast string', "set() { this.a = /** @type {number} */ ('b'); }", "('b')"],
  ['object operand', 'set() { this.a = new B() || 1; }', 'new B() || 1'],
  ['literal operand', 'set() { this.a = [1] && 1; }', '[1] && 1'],
  ['loop counter', `${strings}set(v) { for (let i = v; ; ) this.a = i; }`, 'i'],
  ['nested function', `${strings}set(v) { return function () { this.a = v; }; }`, 'v'],
  ['typeof', 'set(v) { const w = typeof v; this.a = w; }', 'w'],
  ['negation', 'set(v) { const w = !v; this.a = w || 1; }', 'w || 1'],
  ['comparison', 'set(v) { this.a = v > 1 || 1; }', 'v > 1 || 1'],
  ['class', 'set() { this.a = B; }', 'B'],
  ['instance', 'set() { this.a = this; }', 'this'],
  ['built-in object', 'set() { this.a = new Map() ?? 1; }', 'new Map() ?? 1'],
  ['wrapper type', '\n/** @param {String} v */\nset(v) { this.a = v; }', 'v'],
  ['optional', '\n/** @param {number=} v */\nset(v) { this.a = v; }', 'v'],
  ['undefined', '\n/** @param {number|undefined} v */\nset(v) { this.a = v; }', 'v'],
  ['callback', '\n/** @param {F} v */\nset(v) { this.a = v; }', 'v'],
  ['union alias', '\n/** @param {U} v */\nset(v) { this.a = v; }', 'v'],
  ['arrow function', 'set() { this.a = arrow(); }', 'arrow()'],
  ['imported function', 'set() { this.a = named(); }', 'named()'],
  ['default import', 'set() { this.a = main(); }', 'main()'],
  ['element', '\n/** @param {Array<string>} v */\nset(v) { this.a = v[0]; }', 'v[0]'],
  ['quoted field', '\n/** @param {B} v */\nset(v) { this.a = v["a"]; }', 'v["a"]'],
  ['inherited getter', '\n/** @param {D} v */\nset(v) { this.a = v.name; }', 'v.name'],
])('follows a stored value to its type: %s', async (_, members, value) => {
  const more =
    other +
    'class G {\n/** @returns {string} */\nget name() { return ""; } }\nclass D extends G {}\n' +
    '/** @returns {string} */\nconst arrow = () => "";\n' +
    '/** @callback F\n * @param {number} x */\n/** @typedef {number|string} U */\nconst last = 0;\n';
  const lib = {
    'lib.js':
      '/** @returns {string} */\nexport function named() { return ""; }\n/** @returns {string} */\nexport default function main() { return ""; }\n',
  };
  const code = "import main, { named } from './lib.js';\n" + cls(zero + members) + more;
  expect(await check(code, true, 'js', lib)).toMatchObject({
    verified: [],
    messages: expect.arrayContaining([holds(value, false)]),
  });
});

test.each([
  ['array operand', '\n/** @param {Array<number>} v */\nset(v) { this.a = v && v.length; }'],
  ['nullable or', '\n/** @param {number|undefined} v */\nset(v) { this.a = v || 1; }'],
  ['object operand', 'set() { const w = new B(); this.a = w && 1; }'],
  ['literal in a local', 'set() { const w = [1]; this.a = w && 1; }'],
  ['undefined in a local', 'set() { const w = undefined; this.a = w ?? 1; }'],
  ['an unknown global', 'set() { this.a = Q; }'],
  ['a call of a class field', 'f = K; set() { this.a = this.f(); }'],
  ['a field without a value', '\n/** @param {E} v */\nset(v) { this.a = v.x; }'],
  ['a field of a class expression', 'set() { const self = new L(); this.a = self.x; }'],
  ['a call of a parameter', 'set(f) { this.a = f(); }'],
  ['a call of a result', 'set(f) { this.a = f()(); }'],
  ['a call of a field', 'set(f) { this.f = f; this.a = this.f(); }'],
  ['a cast to any', 'set(v) {\n/** @type {any} */\nconst w = v; this.a = w; }'],
  ['a loop counter', 'set(v) { for (let i = v; i < 2; i++) this.a = i; }'],
  [
    'an array type with four arguments',
    '\n/** @param {Array<number,number,number,?string>} v */\nset(v) { this.a = v[0]; }',
  ],
  ['a difference', 'set(v) { this.a -= v; }'],
  ['a mention', 'set() { this.a; }'],
  ['wrapper type', '\n/** @param {Number} v */\nset(v) { this.a = v; }'],
  ['function without a type', 'set() { this.a = bare(); }'],
  ['missing import', 'set() { this.a = gone(); }'],
  ['missing method', 'set() { this.a = this.gone(); }'],
  ['missing field', '\n/** @param {B} v */\nset(v) { this.a = v.gone; }'],
  ['untyped element', 'set(v) { this.a = v[0]; }'],
  ['computed element', '\n/** @param {B} v */\nset(v, k) { this.a = v[k]; }'],
  ['destructured', 'set({ v }) { this.a = v; }'],
  ['declared twice', 'set() { var v = 1; var v = 2; this.a = v; }'],
  ['class made elsewhere', 'set(Q) { const w = new Q(); this.a = w.x; }'],
  ['class in a block', 'set() { { class Q {} const w = new Q(); this.a = w.x; } }'],
  ['field of a nested class', 'set() { this.a = 0; { class Q { f() { return this.x; } } } }'],
  ['descriptor without a value', `set() { Object.defineProperties(this, { a: { writable: true } }); }`],
])('accepts a stored value that fits or is unknown: %s', async (_, members) => {
  const more = other + 'function bare() { return 1; }\nclass E { x; }\nconst L = class { x = 1; };\n';
  const code = "import { gone } from './gone.js';\n" + quick(cls(zero + members)) + more;
  expect(await check(code)).toMatchObject({ verified: ['A.m'], messages: [] });
});

test('asks for the lost type of a stored value', async () => {
  const lost = (members: string, more = '') => check(cls(zero + members) + more);
  const line = (tag: string, name: string) => ({
    verified: [],
    messages: [`Put the @${tag} comment of ${name} on its own line`],
  });
  expect(await lost(`set(v) { ${typedArray} const w = v; this.a = w; }`)).toMatchObject(line('type', 'w'));
  const list = 'const x = 1; /** @returns {Array<number>} */ function list() { return [1]; }\n';
  expect(await lost('set() { this.a = list(); }', list)).toMatchObject(line('returns', 'list'));
});

test('an interface may stand for any class', async () => {
  const code = `interface I { a: number }
export class A {
  a: number = 0;
  set(b: I) {${array}b.a = 1; }
  /** @ensures Object.is(result, this.a) */
  get(): number { return this.a; }
}
`;
  const { verified, messages } = await check(code, false, 'ts');
  expect(verified).toEqual([]);
  expect(messages).toContainEqual(expect.stringContaining('because the class of b is unknown'));
});

test('does not follow the fields of a nested class', async () => {
  const code = cls(`${zero} set(v) { const Q = class { f() {${array}this.b.a = v; } }; return Q; }`);
  expect(await check(code)).toMatchObject({
    verified: [],
    messages: [expect.stringContaining('because the class of this.b is unknown')],
  });
});

test.each(['{ value() {} }', 'd'])('does not check a field that a descriptor hides: %s', async (descriptor) => {
  const code = cls(`${zero}\n/** @param {G} v */\nset(v) { this.a = v.x; }`);
  const more = `const d = {};\nclass G { constructor() { Object.defineProperty(this, 'x', ${descriptor}); } }\n`;
  expect(await check(quick(code) + more)).toMatchObject({ verified: ['A.m'], messages: [] });
});

const literal = '{ v: 1, get() { return 3; } }';
const holder = (value: string, members = '', more = '') => `export class One {
  constructor() { /** @type {number} */ this.v = 1; }
  get() { return 1; }
  get w() { return this.v; }
}
export class Two extends One {}
export class Other {
  constructor() { /** @type {number} */ this.v = 1; }
  get() { return 3; }
}
export class H {
  constructor(v) {
    this.o = ${literal};
    /** @type {One} */
    this.one = ${value};
  }
  ${members}
  /** @returns {number}
   * @ensures result === 1 */
  read() { return this.one.get(); }
}
${more}
`;
const typedH = '/** @param {H} h */\n';

test.each([
  ['literal', holder(literal), literal],
  ['data where the class has a getter', holder('{ v: 1, w: 3 }'), '{ v: 1, w: 3 }'],
  ['other class of the same shape', holder('new Other()'), 'new Other()'],
  ['conditional classes of the same shape', holder('v ? new One() : new Other()'), 'v ? new One() : new Other()'],
  ['a cast to any around a different class', holder('/** @type {any} */ (new Other())'), '(new Other())'],
  [
    'a local assigned another class',
    holder('new One()', 'set() { let o = new One(); o = new Other(); this.one = o; }'),
    'o',
  ],
  ['built-in object', holder('new Map()'), 'new Map()'],
  ['string', holder("'a'"), "'a'"],
  ['cast to any', holder(`/** @type {any} */ (${literal})`), `(${literal})`],
  ['one arm', holder(`v ? new One() : ${literal}`), `v ? new One() : ${literal}`],
  ['local', holder('o', '', `const o = ${literal};`), 'o'],
  [
    'local declared again',
    holder('new One()', 'set(v) { if (v) { var o = new One(); } else { var o = new Other(); } this.one = o; }'),
    'o',
  ],
  [
    'local declared again and assigned',
    holder('new One()', 'set() { var o = new One(); var o = new One(); o = new Other(); this.one = o; }'),
    'o',
  ],
  ['another method', holder('new One()', `set() { this.one = ${literal}; }`), literal],
  ['a function', holder('new One()', '', `${typedH}export function f(h) { h.one = ${literal}; }`), literal],
  [
    'Object.assign',
    holder('new One()', '', `${typedH}export function f(h) { Object.assign(h, { one: ${literal} }); }`),
    literal,
  ],
])('rejects an object that is no instance of the declared class: %s', async (_, code, value) => {
  expect(await check(code)).toEqual({
    verified: [],
    messages: expect.arrayContaining([
      `Field one is declared as One but holds ${value}, which is not an instance of that class. Store one made with new. If plain objects are meant, declare an interface`,
    ]),
  });
});

test.each([
  ['instance', holder('new One()')],
  ['instance of a derived class', holder('new Two()')],
  ['declared parameter', holder('new One()', '\n/** @param {One} o */\nset(o) { this.one = o; }')],
  ['untyped parameter', holder('v')],
  [
    'local declared again',
    holder(
      'new One()',
      'set(v) { var o = null; if (v) { var o = new One(); } else { var o = new Two(); } this.one = o; }',
    ),
  ],
  ['literal in another object', holder('new One()', `copy() { const data = {}; data.one = ${literal}; return data; }`)],
  [
    'array for export',
    holder(
      'new One()',
      'copy(data) { data.one = this.list(); }\n/** @returns {Array<number>} */\nlist() { return [1]; }',
    ),
  ],
])('accepts an object that may be an instance of the declared class: %s', async (_, code) => {
  expect(await check(code)).toEqual({ verified: ['H.read'], messages: [] });
});

const notModeled = (key: string, type: string) =>
  `Field ${key} has the type ${type}, which is not modeled as a number. ` +
  'If it lists numeric constants, import their names with `import` or `@import`';

// A number is comparable with zero or NaN. A string or an object can be neither.
test.each([
  ["type E = 'x' | 'y'; type F = 'z';", false],
  ["type E = F; type F = 'z';", false],
  ["type E = 1; type F = 'z';", false],
  ['type E = number; type F = boolean;', false],
  ["enum E { A = 'a' } enum F { B }", false],
  ["import type { E } from './other.js'; type F = 1;", false],
  ['type E = 1 | 2; type F = 3;', true],
  ['enum E { A } enum F { B = 2, C }', true],
])('takes a union of names for a number only if each can be one: %s', async (types, valid) => {
  const contract = '@ensures result <= 0 || result > 0 || Number.isNaN(result)';
  const code = `${types}
export class A {
  e: E | F;
  constructor(e: E | F) { this.e = e; }
  /** ${contract} */
  m() { return this.e; }
}`;
  const { verified, messages } = await check(code, false, 'ts', { 'other.ts': "export type E = 'x' | 'y';" });
  expect(verified).toEqual(valid ? ['A.m'] : []);
  if (!valid) expect(messages).toContain(notModeled('e', 'E | F'));
});

// The name of a type hides that its values can be null, undefined or a number.
const named = 'Cannot compare a value whose type may name a number, null or undefined by identity';
test.each([
  ['V|null', '', false],
  ['?V', '', false],
  ['V|undefined', '', false],
  ['any', '', false],
  ['*', '', false],
  ['unknown', '', false],
  ['null', '', false],
  ['U', '/** @typedef {V|null} U */', false],
  ['V|U', '/** @typedef {?W} U */', false],
  ['U', '/** @typedef U */', false],
  ['U', '/** @typedef {T} U */', false],
  ['string|null', '', false],
  ['Array<number>|null', '', false],
  ['U<V>', '/** @template X\n * @typedef {X|null} U */', false],
  ['any & null', '', false],
  ['number & {unit: string}', '', false],
  ['V', '', true],
  ['V|W', '', true],
  ['Object', '', true],
  ['{x: number, y: ?V}', '', true],
  ['function(number): number', '', true],
  ['U', '/** @typedef {V} U */', true],
  ['U', '/** @typedef {Object} U\n * @property {?V} v */', true],
])('compares a typedef of %s with null only if it names objects', async (type, other, valid) => {
  const code = `class V { constructor() { this.x = 0; } }
class W { constructor() { this.x = 0; } }
${other}
/** @typedef {${type}} T */
export class A {
  constructor() { this.x = 0; }
  /** @param {T} t
   * @returns {boolean}
   * @ensures result */
  m(t) { return t !== null; }
}`;
  for (const isolated of [true, false]) {
    const { verified, messages } = await check(code, isolated, 'js');
    expect(verified).toEqual(valid ? ['A.m'] : []);
    if (!valid) expect(messages.join('\n')).toContain(named);
  }
});

test.each([
  ['a field', '/** @type {T} */\n  t = new V();', '@ensures result', 'm() { return this.t !== null; }'],
  [
    'a result',
    '/** @param {T} a\n   * @returns {T} */\n  t(a) { return a; }',
    '@param {T} a\n * @ensures result',
    'm(a) { return this.t(a) !== null; }',
  ],
  ['two values', '', '@param {T} a\n * @param {T} b\n * @ensures result === (a === b)', 'm(a, b) { return a === b; }'],
  ['a contract', '', '@param {T} a\n * @ensures a !== null', 'm(a) { return true; }'],
])('compares no typedef that can be null in %s', async (_, member, contract, method) => {
  const code = (type: string) => `class V { constructor() { this.x = 0; } }
/** @typedef {${type}} T */
export class A {
  ${member}
  /** ${contract} */
  ${method}
}`;
  const { verified, messages } = await check(code('V|null'), true, 'js');
  expect(verified).toEqual([]);
  expect(messages.join('\n')).toContain(named);
});

test('does not compare an alias that can be a number by identity', async () => {
  const code = `class V { x: number = 0; }
type E = V | number;
export class A {
  e: E = 0 as any;
  /** @ensures result === false */
  m(): boolean { return this.e !== this.e; }
}`;
  const { verified, messages } = await check(code, false, 'ts');
  expect(verified).toEqual([]);
  expect(messages).toContain(
    'Cannot compare a value whose type may name a number, null or undefined by identity. The verifier cannot establish that E is an object type',
  );
});

test.each([
  ['string', 'E', false],
  ['F', 'string', false],
  ['E', 'F', false],
  ['number', 'E', true],
])('follows an alias of an alias to its type: %s, %s', async (first, second, valid) => {
  const code = `/** @typedef {${first}} E */
/** @typedef {${second}} F */
export class A {
  constructor(e) {
    /** @type {(E|F)} */
    this.e = e;
  }
  /** @returns {number}
   * @ensures result <= 0 || result > 0 || Number.isNaN(result) */
  m() { return this.e; }
}`;
  const { verified, messages } = await check(code);
  expect(verified).toEqual(valid ? ['A.m'] : []);
  // A name that leads back to itself says nothing.
  expect(messages).toEqual(valid ? [] : [second === 'F' ? notModeled('e', '(E|F)') : 'Expected float64, got object']);
});

const inlinePoint = (store: string) => `export class C {
  constructor() {
    /** @type {{x: number, y: number}} */
    this.p = { x: 1, y: 2 };
  }
  bad() { ${store} }
  /** @returns {number}
   * @ensures result <= 0 || result > 0 || Number.isNaN(result) */
  f() { return this.p.x; }
}`;

test.each([true, false])('checks stores into an inline record field, isolated: %s', async (isolated) => {
  for (const store of ['this.p.x = "a";', 'const q = this.p; q.x = "a";', 'const { p } = this; p.x = "a";']) {
    const { verified, messages } = await check(inlinePoint(store), isolated);
    expect(verified).not.toContain('C.f');
    expect(messages).toContainEqual(expect.stringContaining('Field p.x is given a value of another type'));
    expect(await check(inlinePoint(store.replace('"a"', '3')), isolated)).toEqual({ verified: ['C.f'], messages: [] });
  }
});

test('an unrelated store does not invalidate a read from an inline record field', async () => {
  expect(await check(inlinePoint('const q = this.p; q.y = "a";'))).toEqual({ verified: ['C.f'], messages: [] });
});

test.each([true, false])('keeps float64 on inline record fields, isolated: %s', async (isolated) => {
  const code = (store: string) => inlinePoint(store).replace('x: number', 'x: float64');
  expect(await check(code('this.p.x = 0.5;'), isolated)).toEqual({ verified: ['C.f'], messages: [] });
  const bad = await check(code('const q = this.p; q.x = "bad";'), isolated);
  expect(bad.verified).not.toContain('C.f');
  expect(bad.messages.join()).toContain('Field p.x is given a value of another type');
  const wrong = code('').replace('result <= 0 || result > 0 || Number.isNaN(result)', 'result === 1');
  expect((await check(wrong, isolated)).messages).toContain('Postcondition failed');
});

test.each([
  ['{ v: number; kids: Tree[] }', '{ v: 1, kids: [] }', 'this.t.kids[0]!'],
  ['{ v: number; next?: Tree }', '{ v: 1 }', 'this.t.next!'],
  ['{ v: number; b: B };\ntype B = { a?: Tree }', '{ v: 1, b: { a: undefined } }', 'this.t.b.a!'],
  ['{ v: number; json: Json };\ntype Json = string | Json[]', "{ v: 1, json: '' }", 'this.t'],
  ['{ v: number; d?: Deep<number> };\ntype Deep<T> = { x?: T; next?: Deep<T[]> }', '{ v: 1, d: undefined }', 'this.t'],
])('follows the recursive type %s', async (shape, value, object) => {
  const code = (store: string) => `type Tree = ${shape};
export class C {
  t: Tree = ${value};
  store(): void { ${store} }
  /** @ensures result === true */
  f(): boolean { return typeof this.t.v === 'number'; }
}`;
  expect(await check(code(''), false, 'ts')).toEqual({ verified: ['C.f'], messages: [] });
  const { verified, messages } = await check(code(`(${object} as any).v = 'a';`), false, 'ts');
  expect(verified).toEqual([]);
  expect(messages.join()).toMatch(/Field t\S*\.v is given a value of another type/);
});

test('a derived constructor initializes an array declared without a value by the base', async () => {
  const base = `export default class Shape {
  constructor() {
    /** @type {Array<number>} */
    this.values;
  }
}
`;
  const source = `import Shape from './shape.js';

export class Segment extends Shape {
  /** @param {number} a Value. */
  constructor(a) {
    super();
    this.setValues(a);
  }

  /** @param {number} a Value. */
  setValues(a) {
    this.values = [a];
  }

  /**
   * @return {number} The number of values.
   * @ensures result === this.values.length
   */
  size() {
    return this.values.length;
  }
}
`;
  const run = (code: string) => check(code, true, 'js', { 'shape.js': base });
  expect(await run(source)).toEqual({ verified: ['Segment.size'], messages: [] });
  const wrong = await run(source.replace('result ===', 'result !=='));
  expect(wrong.messages).toEqual(['Postcondition failed']);
  const missing = await run(source.replace('this.setValues(a);', ''));
  expect(missing.verified).not.toContain('Segment.size');
  const bad = await run(source.replace('= [a];', '= a;'));
  expect(bad.verified).not.toContain('Segment.size');
});
