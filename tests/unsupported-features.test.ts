import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, describe, expect, test } from 'vitest';
import { verify } from '../packages/core/src/verify.js';

const dir = mkdtempSync(join(tmpdir(), 'verifyscript-unsupported-'));
afterAll(() => rmSync(dir, { recursive: true, force: true }));
let id = 0;
async function check(code: string, ext = 'ts', isolated = false) {
  const path = join(dir, `case${++id}.${ext}`);
  writeFileSync(path, code);
  const { verified, diagnostics } = await verify([path], { isolated });
  return { verified, messages: diagnostics.map((d) => d.message) };
}

// Each message names the feature, says that it is unsupported and says what to write.
const args = 'arguments is unsupported in checked code. Give each value a named parameter';
const holes = 'Arrays with holes are unsupported. Write a value for every element';
const array =
  'The Array constructor is unsupported, because Array(3) makes an array with holes. List the elements, as in [1, 2], or push them to an empty array';
const text = (name: string) =>
  `${name} is unsupported, because it runs text that is not checked and may replace any name. Write the code as a function`;
const withStatement =
  'with is unsupported, because any name in it may be a field of the object. Write the object before each field, as in p.x';
const enumeration = (name: string) =>
  `${name} is an enum, which is unsupported in checked code. Declare a constant for each value, or a union of the values as a type`;
const namespace = (name: string) =>
  `${name} is a namespace, which is unsupported in checked code. Declare its members at the top level of a file`;

const direct = (name: string) => `${name} is unsupported on a function. Call the function directly, as in f(x)`;
const prototypes = 'because the members of an object depend on its prototype. Declare a class';
const reflect = 'Reflect is unsupported. Read, write or call the member by its name';
const wrapper = (name: string) =>
  `new ${name} is unsupported, because it makes an object. Use the plain value, or ${name}(x) to convert one`;
const labels = 'Labels are unsupported. Move the inner loop to a function of its own, and return from it';
const forIn =
  'for...in is unsupported, because it also visits inherited fields. Name the fields, or use for...of over Object.keys or a readonly array';

const tags = '/** @param {number} x\n * @returns {number}\n * @ensures true */\n';
const other = '/** @returns {number}\n * @ensures true */\nexport function other() { return 1; }\n';
const forms: [name: string, ext: string, isolated: boolean, code: (before: string, body: string) => string][] = [
  ['.ts', 'ts', false, (d, b) => `${d}/** @ensures true */\nexport function f(x: number): number { ${b} }`],
  ['.js', 'js', false, (d, b) => `${d}${tags}export function f(x) { ${b} }`],
  ['.vts', 'vts', false, (d, b) => `${d}export function f(x: number): number\n  ensures true;\n{ ${b} }`],
  ['--isolated', 'js', true, (d, b) => `${d}${tags}export function f(x) { ${b} }`],
  ['.ts method', 'ts', false, (d, b) => `${d}export class C {\n/** @ensures true */\nf(x: number): number { ${b} }\n}`],
  ['.js method', 'js', false, (d, b) => `${d}export class C {\n${tags}f(x) { ${b} }\n}`],
  ['--isolated method', 'js', true, (d, b) => `${d}export class C {\n${tags}f(x) { ${b} }\n}`],
];
describe.each(forms)('checked code in %s', (_, ext, isolated, code) => {
  test.each([
    ['arguments', 'return arguments[0];', args],
    ['arguments.length', 'return arguments.length;', args],
    ['with', 'with (Math) { return x; }', withStatement],
    ['eval', "return eval('x');", text('eval')],
    ['Function', "return new Function('return 1')();", text('Function')],
    ['a hole', 'const xs = [1, , 2]; return x;', holes],
    ['new Array', 'const xs = new Array(3); return x;', array],
    ['new Array with elements', 'return new Array(1, 2).length;', array],
    ['Array', 'const xs = Array(3); return x;', array],
    ['a label', 'a: for (let i = 0; i < 2; i++) { break a; } return x;', labels],
    ['for...in', 'const xs = [1]; for (const k in xs) {} return x;', forIn],
    [
      'the comma operator',
      'let y = 1; let z = 1; (y = 2), (z = 3); return x;',
      'The comma operator is unsupported. Write a statement for each expression',
    ],
    [
      'delete',
      'const xs = [1]; delete xs[0]; return x;',
      'delete is unsupported. Make a new object without the field, or use a Map',
    ],
    ['call', 'return Math.min.call(Math, x, x);', direct('call')],
    ['apply', 'return Math.min.apply(null, [x, x]);', direct('apply')],
    ['bind', 'return Math.min.bind(null, x)();', 'bind is unsupported on a function. Write an arrow function'],
    [
      'Proxy',
      'const p = new Proxy({}, {}); return x;',
      'Proxy is unsupported, because every use of the object can run other code',
    ],
    ['Reflect', 'return Reflect.ownKeys(Math).length;', reflect],
    ['Object.create', 'const o = Object.create(null); return x;', `Object.create is unsupported, ${prototypes}`],
    [
      'Object.setPrototypeOf',
      'const xs = [1]; Object.setPrototypeOf(xs, null); return x;',
      `Object.setPrototypeOf is unsupported, ${prototypes}`,
    ],
    ['__proto__', 'const o = { __proto__: null }; return x;', `__proto__ is unsupported, ${prototypes}`],
    ['new Number', 'return new Number(x).valueOf();', wrapper('Number')],
    ['new String', "const s = new String('a'); return x;", wrapper('String')],
    ['new Boolean', 'const b = new Boolean(true); return x;', wrapper('Boolean')],
  ])('%s', async (_, body, message) => {
    const { verified, messages } = await check(code('', body), ext, isolated);
    expect(verified).toEqual([]);
    expect(messages).toContain(message);
  });
  test.skipIf(ext === 'js').each([
    ['an enum', 'enum E { A, B }\n', 'return E.A;', enumeration('E')],
    ['a const enum', 'const enum E { A, B }\n', 'return E.A;', enumeration('E')],
    ['a string enum', "enum E { A = 'a' }\n", 'const e = E.A; return x;', enumeration('E')],
    ['a cast to an enum', 'enum E { A, B }\n', 'const e = x as E; return x;', enumeration('E')],
    ['a local enum', '', 'enum E { A, B } return x;', enumeration('E')],
    ['a namespace', 'namespace N { export const a = 1; }\n', 'return N.a;', namespace('N')],
  ])('%s', async (_, before, body, message) => {
    const { verified, messages } = await check(code(before, body), ext);
    expect(verified).toEqual([]);
    expect(messages).toContain(message);
  });
});

test('reports a generic arrow in a TypeScript method before parsing the class as JavaScript', async () => {
  const { verified, messages } = await check(`export class Table {
    /** @ensures Object.is(result, flag ? a : b) */
    pick(flag: boolean, a: number, b: number): number {
      const choose = <T>(x: T, y: T): T => flag ? x : y;
      return choose(a, b);
    }
  }`);
  expect(verified).toEqual([]);
  expect(messages).toEqual(['A function inside a function cannot have type parameters']);
});

test.each([
  ['constructor(private a: number) {}', 'Parameter properties are unsupported in checked classes'],
  ['constructor(readonly a?: number) {}', 'Parameter properties are unsupported in checked classes'],
  ['a? = 1;', 'Declare the type of this optional member'],
])('a class with %s', async (constructor, message) => {
  const { verified, messages } = await check(
    `export class C { ${constructor}\n/** @ensures true */\nm(): number { return 1; } }`,
  );
  expect(verified).toEqual([]);
  expect(messages).toEqual([expect.stringContaining(message)]);
});

describe('== between different types', () => {
  test.each([
    ['a: number, b: string', 'a == b', 'If the types differ, convert one value first and use === or !=='],
    ['a: bigint, b: number', 'a != b', 'If the types differ, convert one value first and use === or !=='],
    [
      'a: number | null, b: bigint | null',
      'a == b',
      '== between number and bigint is unsupported, because it converts a value. Convert it yourself, and use ===',
    ],
    ['a: unknown, b: number', 'a == b', '== is unsupported on a value of type unknown or any'],
    ['a: any, b: any', 'a != b', '!= is unsupported on a value of type unknown or any'],
  ])('(%s) => %s', async (params, value, message) => {
    const { verified, messages } = await check(`export function f(${params}): boolean { return ${value}; }`);
    expect(verified).toEqual([]);
    expect(messages).toEqual([expect.stringContaining(message)]);
  });
  // Nobody reports the types that differ here.
  test.each([
    ['number', 'string', '== between number and string is unsupported'],
    ['boolean', 'number', '== between boolean and number is unsupported'],
    ['bigint', 'int', '== between bigint and number is unsupported'],
    ['string', 'C', '== between string and object is unsupported'],
  ])('in an isolated method, %s == %s', async (a, b, message) => {
    const code = `export class C {\n/** @param {${a}} a\n * @param {${b}} b\n * @returns {boolean}\n * @ensures true */\nm(a, b) { return a == b; }\n}`;
    const { verified, messages } = await check(code, 'js', true);
    expect(verified).toEqual([]);
    expect(messages).toEqual([expect.stringContaining(message)]);
  });
  test.each([
    ['x: number | null', 'x == null', 'x === null'],
    ['x: number | null | undefined', 'x != null', 'x !== null && x !== undefined'],
    ['x: unknown', 'x == null', 'x === null || x === undefined'],
    ['x: number, y: number', 'x == y', 'x === y'],
    ['x: string, y: string | undefined', 'x != y', 'x !== y'],
    ['x: number | null, y: number | null', 'x == y', 'x === y'],
  ])('(%s) => %s stays supported', async (params, value, meaning) => {
    const code = `/** @ensures result === (${meaning}) */\nexport function f(${params}): boolean { return ${value}; }`;
    expect(await check(code)).toEqual({ verified: ['f'], messages: [] });
  });
});

describe('code that is not checked', () => {
  const f = '/** @ensures result === 1 */\nexport function f(): number { return 1; }\n';
  test.each([
    ['an enum', 'export enum E { A, B }\nexport const first = E.A;\n'],
    ['a parameter of a string enum', "enum E { A = 'a' }\nexport const g = (e: E): number => 1;\n"],
    ['a declared namespace', 'declare namespace N { const a: number }\n'],
    ['an array with holes', 'export const xs = [1, , 2];\nexport const ys = new Array(3);\n'],
    ['Function in a module', "export const g = new Function('return 1');\n"],
    ['==', 'declare const a: any;\nexport const same = a == 1;\n'],
  ])('%s', async (_, code) => {
    const { verified, messages } = await check(code + f);
    expect(messages).toEqual([]);
    expect(verified).toContain('f');
  });
  test('an enum in a class', async () => {
    const code = `enum E { A, B }
export class C {
  kind: E = E.A;
  v: number = 0;
  isA(): boolean { return this.kind === E.A; }
  /** @ensures Object.is(this.v, o.v) */
  copy(o: C): void { this.v = o.v; this.kind = o.kind; }
}
`;
    expect(await check(code)).toEqual({ verified: ['C.copy'], messages: [] });
  });
  test('arguments and holes in a file with --isolated', async () => {
    const code = `function g() { return arguments.length + [1, , 2].length + new Array(3).length; }\n${other}`;
    expect(await check(code, 'js', true)).toEqual({ verified: ['other'], messages: [] });
  });
  // The text can replace a function of a script, as in `one = () => 2`, but not one of a module.
  test('Function in a script rejects the file', async () => {
    const code = "const g = new Function('other = () => 2');\n" + other.replace('export ', '');
    expect(await check(code, 'js')).toEqual({ verified: [], messages: [text('Function')] });
  });
  test('with rejects the file', async () => {
    const { verified, messages } = await check(`const g = () => { with (Math) { max; } };\n${other}`, 'js');
    expect(verified).toEqual([]);
    expect(messages).toContain(withStatement);
  });
});

const self = 'this is unsupported outside a class. Declare a class, or take the object as a parameter';
const old = 'Methods that are added to a prototype are unsupported. Declare a class';
test.each([
  [
    'this in a function',
    'ts',
    '/** @ensures true */\nexport function f(this: { x: number }): number { return this.x; }',
    self,
  ],
  [
    'this in a top-level arrow function',
    'ts',
    '/** @ensures result */\nexport const f = (): boolean => this === undefined;',
    self,
  ],
  [
    'this with a comment',
    'js',
    '/** @this {{x: number}}\n * @returns {number}\n * @ensures true */\nexport function f() { return this.x; }',
    self,
  ],
  [
    'a constructor function',
    'js',
    '/** @constructor\n * @param {number} x\n * @ensures true */\nexport function P(x) { this.x = x; }',
    self,
  ],
  [
    'a contract on a prototype method',
    'js',
    'export function P() {}\n/** @returns {number}\n * @ensures true */\nP.prototype.get = function () { return 1; };',
    old,
  ],
  [
    'module.exports',
    'js',
    `${tags}function f(x) { return x; }\nmodule.exports = { f };`,
    'CommonJS require and module.exports are unsupported. Use import and export',
  ],
])('%s', async (_, ext, code, message) => {
  const { verified, messages } = await check(code, ext);
  expect(verified).toEqual([]);
  expect(messages).toContain(message);
});

describe('a function that is assigned to a static field', () => {
  const assigned =
    'A function that is assigned to a field is not checked, because another assignment can replace it. Write a static method in the class, as in static f(x) { ... }, or a function declaration';
  const claim = (value: string) =>
    `/** @param {number} n\n * @returns {number}\n * @ensures Object.is(result, ${value}) */\n`;
  const method = `${claim('n + n')}static twice(n) { return n + n; }`;
  const caller = `${claim('n + n')}static again(n) { return Counter.twice(n); }`;
  test.each([
    ['ts', false, 'function (n: number): number { return n + n; }', 'static twice: (n: number) => number;'],
    ['js', false, 'function (n) { return n + n; }', ''],
    ['js', false, '(n) => n + n', ''],
    ['js', true, 'function (n) { return n + n; }', ''],
    ['js', true, '(n) => n + n', ''],
  ])('names the static method to write (%s, isolated %s, %s)', async (ext, isolated, fn, member) => {
    const code = `export class Counter { ${member} }\n${claim('n + n')}Counter.twice = ${fn};\n`;
    const { verified, messages } = await check(code, ext, isolated);
    expect(verified).toEqual([]);
    expect(new Set(messages)).toEqual(new Set([assigned]));
  });
  test('the static method verifies, and a false claim fails', async () => {
    const code = `export class Counter {\n${method}\n${caller}\n}`;
    expect(await check(code, 'js')).toEqual({ verified: ['Counter.twice', 'Counter.again'], messages: [] });
    const wrong = await check(code.replace('n + n)', 'n + 1)'), 'js');
    expect(wrong.verified).not.toContain('Counter.twice');
    expect(wrong.messages).toContain('Postcondition failed');
  });
  test.each([false, true])('an assignment that replaces a static method rejects it (isolated %s)', async (isolated) => {
    const code = `export class Counter {\n${method}\n${caller}\n}\nCounter.twice = (n) => 7;`;
    const { verified, messages } = await check(code, 'js', isolated);
    expect(verified).toEqual([]);
    expect(messages.join('\n')).toContain('Counter.twice may be replaced');
  });
});

test('a class can have methods with these names', async () => {
  const { verified, messages } = await check(
    `export class C {\n/** @ensures Object.is(result, x) */\ncall(x: number): number { return x; }\n/** @ensures result === 1 */\nm(): number { return this.call(1); }\n}`,
  );
  expect({ verified, messages }).toEqual({ verified: ['C.call', 'C.m'], messages: [] });
});

test('code that is not checked can use them', async () => {
  const unchecked = `
export function Old() { this.x = 1; }
Old.prototype.get = function () { return this.x; };
export const view = (o) => new Proxy(o, {});
export function loose(o) {
  a: for (const k in o) { delete o[k]; break a; }
  return loose.call(Object.create(null), new Number(1));
}
`;
  const { verified } = await check(
    unchecked + tags.replace('true', 'Object.is(result, x)') + 'export function f(x) { return x; }',
    'js',
    true,
  );
  expect(verified).toEqual(['f']);
});

test('a local String.raw is not the built-in template tag', async () => {
  const source =
    "const String = {raw: (_parts: TemplateStringsArray) => 'other'};\n/** @ensures result === 'text' */\nexport function subject(): string { return String.raw`text`; }";
  expect(await check(source)).toEqual({
    verified: [],
    messages: [expect.stringContaining('String is a module constant')],
  });
});
