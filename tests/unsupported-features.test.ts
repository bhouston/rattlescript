import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, describe, expect, test } from 'vitest';
import { verify } from '../packages/core/src/verify.js';

const dir = mkdtempSync(join(tmpdir(), 'rattlescript-unsupported-'));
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

const tags = '/** @param {number} x\n * @returns {number}\n * @ensures true */\n';
const other = '/** @returns {number}\n * @ensures true */\nexport function other() { return 1; }\n';
const forms: [name: string, ext: string, isolated: boolean, code: (before: string, body: string) => string][] = [
  ['.ts', 'ts', false, (d, b) => `${d}/** @ensures true */\nexport function f(x: number): number { ${b} }`],
  ['.js', 'js', false, (d, b) => `${d}${tags}export function f(x) { ${b} }`],
  ['.rts', 'rts', false, (d, b) => `${d}export function f(x: number): number\n  ensures true;\n{ ${b} }`],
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

test.each([
  ['constructor(private a: number) {}', 'Parameter properties are unsupported in checked classes'],
  ['constructor(readonly a?: number) {}', 'Parameter properties are unsupported in checked classes'],
  ['a?: number;', 'Optional members are unsupported in checked classes'],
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
