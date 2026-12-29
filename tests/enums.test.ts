import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import ts from 'typescript';
import { afterAll, describe, expect, test } from 'vitest';
import { verify } from '../packages/core/src/verify.js';

const root = mkdtempSync(join(tmpdir(), 'verifyscript-enums-'));
afterAll(() => rmSync(root, { recursive: true, force: true }));

let count = 0;
/** Check a module that calls the package `acme`, and import it in Node as `load` does. */
async function check(declarations: string, main: string, extension = 'ts', implementation = '') {
  const dir = join(root, 'p' + count++);
  const acme = join(dir, 'node_modules/acme');
  mkdirSync(acme, { recursive: true });
  writeFileSync(join(dir, 'package.json'), '{"name":"shop","type":"module"}');
  writeFileSync(join(acme, 'package.json'), '{"name":"acme","type":"module","types":"index.d.ts","main":"index.js"}');
  writeFileSync(join(acme, 'index.d.ts'), declarations);
  writeFileSync(join(acme, 'index.js'), implementation);
  const file = join(dir, 'main.' + extension);
  writeFileSync(file, main);
  const { verified, diagnostics } = await verify([file]);
  const load = () => {
    const module = join(dir, 'main.mjs');
    const compilerOptions = { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.ESNext };
    writeFileSync(module, ts.transpileModule(main, { compilerOptions }).outputText);
    return import(/* @vite-ignore */ pathToFileURL(module).href);
  };
  return { verified, messages: diagnostics.map((d) => d.message), load };
}

const level = 'export declare enum Level { Low = 0, High = 1 }\n';
const points = 'export const points = (l) => [10, 20][l] ?? -1;';
const unsupported = 'Numeric enums are unsupported, because TypeScript accepts any number for one';
const from = (param: string, tag = 'Notes', enumeration = level) => `${enumeration}
/**
 * ${tag}
 * @ensures result >= 10
 */
export declare function points(${param}): number;`;
const caller = (params: string, value: string) => `import { points } from 'acme';
/** @ensures result >= 10 */
export function a(${params}): number { return points(${value}); }`;

describe('an enum in the declaration of a package', () => {
  test('is not a promise about a number', async () => {
    const { verified, messages, load } = await check(from('l: Level'), caller('n: number', 'n'), 'ts', points);
    expect(verified).toEqual([]);
    expect(messages[0]).toContain(unsupported);
    expect((await load()).a(7)).toBe(-1);
  });
  test('can be given as a union of its values', async () => {
    const declarations = from('l: Level', '@param {0 | 1} l');
    const guarded = 'n: number): number { return n === 0 || n === 1 ? points(n) : 10; }\nexport function b(';
    const right = await check(declarations, caller(guarded, '1'), 'ts', points);
    expect(right).toMatchObject({ verified: ['a', 'b'], messages: [] });
    const { a, b } = await right.load();
    expect([a(0), a(1), a(7), b()]).toEqual([10, 20, 10, 20]);
    const wrong = await check(declarations, caller('n: number', 'n'));
    expect(wrong.verified).toEqual([]);
    expect(wrong.messages[0]).toContain("'number' is not assignable to parameter of type '0 | 1'");
    const other = await check(from('l: Level', '@param {0 | 1 | 2} l'), caller('', '1'));
    expect(other.verified).toEqual([]);
    expect(other.messages[0]).toContain("Type '2' is not assignable to type 'Level'");
  });
  test.each([
    ['const enum', from('l: Level', 'Notes', level.replace('enum', 'const enum')), 'n'],
    ['one member', from('l: Level', 'Notes', 'export declare enum Level { Low = 0 }'), 'n'],
    ['negative members', from('l: Level', 'Notes', 'export declare enum Level { Low = -1, High = 1 }'), 'n'],
    ['members without a value', from('l: Level', 'Notes', 'export declare enum Level { Low, High }'), 'n'],
    [
      'computed members',
      from('l: Level', 'Notes', 'declare const k: number;\nexport declare enum Level { Low = k, High = 1 << 1 }'),
      'n',
    ],
    ['a member', from('l: Level.Low'), 'n'],
    ['a mixed enum', from('l: Level', 'Notes', "export declare enum Level { Low = 0, High = 'high' }"), 'n'],
    ['a union', from("l: Level | 'none'"), 'n'],
    ['null', from('l: Level | null'), 'n'],
    ['an optional parameter', from('l?: Level'), 'n'],
    ['an alias', from('l: L', 'Notes', level + 'export type L = Level;'), 'n'],
    ['a pattern', from('{ l }: { readonly l: Level }'), '{ l: n }'],
    ['a field', from('p: { readonly l: Level }'), '{ l: n }'],
    ['a nested field', from('p: { readonly q: { readonly l: Level } }'), '{ q: { l: n } }'],
    ['a @param tag', from('l: number', '@param {Level} l'), 'n'],
  ])('%s', async (_, declarations, value) => {
    const { verified, messages } = await check(declarations, caller('n: number', value));
    expect(verified).toEqual([]);
    expect(messages[0]).toContain(unsupported);
  });
  test.each([
    ['readonly Level[]', 'readonly number[]'],
    ['ReadonlySet<Level>', 'ReadonlySet<number>'],
    ['ReadonlyMap<string, Level>', 'ReadonlyMap<string, number>'],
  ])('%s', async (type, given) => {
    const { verified, messages } = await check(from('ls: ' + type), caller('ns: ' + given, 'ns'));
    expect(verified).toEqual([]);
    expect(messages[0]).toContain(unsupported);
  });
  test('a string enum accepts no string', async () => {
    const strings = "export declare enum Level { Low = 'low', High = 'high' }";
    const { verified, messages } = await check(from('l: Level', 'Notes', strings), caller('s: string', 's'));
    expect(verified).toEqual([]);
    expect(messages[0]).toContain("'string' is not assignable to parameter of type 'Level'");
  });
  test('a result', async () => {
    const { verified, messages } = await check(
      `${level}/** @ensures true */\nexport declare function highest(): Level;`,
      "import { highest } from 'acme';\n/** @ensures true */\nexport function a(): number { return highest(); }",
    );
    expect(verified).toEqual([]);
    expect(messages[0]).toContain(unsupported);
  });
});

describe('a type that a checked function cannot rely on', () => {
  const exact = `${level}export interface Row { readonly level: Level; readonly size: number }
/** @ensures result >= 10 */
export declare function points(l: 0 | 1): number;`;
  test.each([
    ['a field of an enum', 'export function a(p: Row): number { return points(p.level); }'],
    ['an indexed type', "export function a(l: Row['level']): number { return points(l); }"],
    ['a local', "export function a(n: number): number { const l: Row['level'] = n; return points(l); }"],
    ['a result', "export function a(n: number): Row['level'] { return n; }"],
  ])('%s', async (_, code) => {
    const { verified, messages } = await check(
      exact,
      `import { points, type Row } from 'acme';\n/** @ensures result >= 10 */\n${code}`,
    );
    expect(verified).toEqual([]);
    expect(messages[0]).toContain(unsupported);
  });
  test('an enum in a field that no function reads', async () => {
    const report = await check(
      exact,
      `import type { Row } from 'acme';
/** @ensures Object.is(result, p.size) */
export function size(p: Row): number { return p.size; }
/** @ensures Object.is(result, p.size) */
export function a(p: Row): number { return size(p); }`,
    );
    expect(report).toMatchObject({ verified: ['size', 'a'], messages: [] });
  });

  const unproved = 'The checker cannot prove that the value has this type';
  test('a type predicate', async () => {
    const main = (type: string, test: string) => `import { points } from 'acme';
/** @ensures result === (${test}) */
export function known(n: number)${type} { return ${test}; }
/** @ensures result >= 10 */
export function a(n: number): number { return known(n) ? points(n) : 10; }`;
    const wrong = await check(exact, main(': n is 0 | 1', 'true'), 'ts', points);
    expect(wrong.verified).toEqual([]);
    expect(wrong.messages[0]).toContain(unproved);
    expect((await wrong.load()).a(7)).toBe(-1);
    // TypeScript infers this predicate from the body.
    expect(await check(exact, main('', 'n === 0 || n === 1'))).toMatchObject({
      verified: ['known', 'a'],
      messages: [],
    });
    const strings = await check(
      "/** @ensures true */\nexport declare function f(s: 'a' | 'b'): number;",
      `import { f } from 'acme';
/** @ensures result === true */
function known(s: string): s is 'a' { return true; }
/** @ensures true */
export function a(s: string): number { return known(s) ? f(s) : 0; }`,
    );
    expect(strings.verified).toEqual([]);
    expect(strings.messages[0]).toBe('Return type invariant failed: s is "a"');
  });
  test.each([
    ['find', 'const n = xs.find((x): x is 0 | 1 => x > 5); return n === undefined ? 10 : points(n);'],
    ['every', 'return xs.length > 0 && xs.every((x): x is 0 | 1 => x > 5) ? points(xs[0]) : 10;'],
  ])('a type predicate of a callback of %s', async (_, body) => {
    const main = `import { points } from 'acme';
/** @ensures result >= 10 */
export function a(xs: readonly number[]): number { ${body} }`;
    const { verified, messages, load } = await check(exact, main, 'ts', points);
    expect(verified).toEqual([]);
    expect(messages[0]).toContain(unproved);
    expect((await load()).a([7])).toBe(-1);
  });
  test('a type predicate in a JSDoc comment', async () => {
    const { verified, messages } = await check(
      exact,
      `import { points } from 'acme';
/** @param {number} n
 * @returns {n is 0 | 1}
 * @ensures result === true */
function known(n) { return true; }
/** @param {number} n
 * @returns {number}
 * @ensures result >= 10 */
export function a(n) { return known(n) ? points(n) : 10; }`,
      'js',
    );
    expect(verified).toEqual([]);
    expect(messages[0]).toContain(unproved);
  });
  test('a type predicate on an object', async () => {
    const { verified, messages } = await check(
      '/** @ensures result >= 10 */\nexport declare function points(p: { readonly l: 0 | 1 }): number;',
      `import { points } from 'acme';
/** @ensures result === (p.l >= 0) */
function known(p: { readonly l: number }): p is { readonly l: 0 | 1 } { return p.l >= 0; }
/** @ensures result >= 10 */
export function a(p: { readonly l: number }): number { return known(p) ? points(p) : 10; }`,
    );
    expect(verified).toEqual([]);
    expect(messages[0]).toContain(unproved);
  });
  test.each([
    ['0 | 1', 'n', false],
    ['any', 'n', false],
    ['0 | 1', '/** @type {any} */ (n)', false],
    ['0 | 1', '/** @type {number} */ (n)', false],
    ['number', '1', undefined],
    ['0 | 1', '1', true],
    ['const', '1', true],
  ])('a cast to %s of %s', async (type, value, accepted) => {
    const { verified, messages, load } = await check(
      exact,
      `import { points } from 'acme';
/**
 * @param {number} n
 * @returns {number}
 * @ensures result >= 10
 */
export function a(n) { return points(/** @type {${type}} */ (${value})); }`,
      'js',
      points,
    );
    expect(verified).toEqual(accepted ? ['a'] : []);
    if (accepted === false) {
      expect(messages[0]).toContain(unproved);
      expect((await load()).a(7)).toBe(-1);
    }
    if (accepted === undefined) expect(messages[0]).toContain("'number' is not assignable");
  });
});

test.each([
  ['{ A = 1, B = 2 }', 'E', '1 | 2'],
  ['{ A = -1, B, C = 1.5 }', 'E | null', '-1 | 0 | 1.5'],
  ["{ A = 1, B = 'b' }", 'E', '1 | "b"'],
  ['{ A = 1, B = 2 }', 'E.B', '2'],
  ['{ A, B, C, D, E, F, G, H, I }', 'E', '0 | 1 | 2 | 3 | 4 | 5 | 6 | 7 | ...'],
  // The values that TypeScript does not know.
  ["{ A = 7, B = 'x'.length }", 'E', '0 | 1'],
  ['{ A = 7, B = 0 / 0 }', 'E', '0 | 1'],
])('the message for enum E %s names the values', async (body, type, values) => {
  const declaration = `enum E ${body}\n`;
  const { verified, messages } = await check('', `${declaration}export function f(e: ${type}): number { return 0; }`);
  expect(verified).toEqual([]);
  expect(messages).toEqual([`${unsupported}. Declare a union of the values, such as ${values}`]);
});
