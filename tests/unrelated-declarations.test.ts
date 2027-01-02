import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import ts from 'typescript';
import { afterAll, describe, expect, test } from 'vitest';
import { usedClasses } from '../packages/core/src/patches.js';
import { compile, verify, type Options } from '../packages/core/src/verify.js';

const root = mkdtempSync(join(tmpdir(), 'verifyscript-unrelated-'));
afterAll(() => rmSync(root, { recursive: true, force: true }));
let count = 0;

function save(files: Record<string, string>) {
  const dir = join(root, String(count++));
  mkdirSync(dir);
  return Object.entries(files).map(([name, text]) => {
    writeFileSync(join(dir, name), text);
    return join(dir, name);
  });
}
async function check(source: string | Record<string, string>, options: Options = {}) {
  const [main] = save(typeof source === 'string' ? { 'a.ts': source } : source);
  const { verified, diagnostics, unchecked } = await verify([main!], options);
  return { verified, unchecked, messages: diagnostics.map((d) => d.message) };
}

const good = '/** @ensures result === x */\nexport function same(x: bigint): bigint { return x; }\n';
const wrong = '/** @ensures result === 5 */\nexport function wrong(): number { return 1; }\n';
const abs =
  '/** @requires x > -5 && x < 5\n * @ensures result >= 0 */\nexport function abs(x: number): number { return Math.abs(x); }\n';
const unknown = 'whose value is unknown here';
const dom: Options = { compilerOptions: { lib: ['lib.es2022.d.ts', 'lib.dom.d.ts'] } };

describe('declarations that no checked function uses', () => {
  test.each([
    'const o = { a: 1 };',
    'export const r = /x+/;',
    'const now = Date.now(), map = new Map<string, number>();',
    'let count = [1].length;',
    'const { a, b: [c] } = { a: 1, b: [2] };',
    'type T = Set<number> | { kind: 1 } | ((x: number) => void);',
    'type Keys = keyof { a: 1 };',
    'interface Shape extends Iterable<number> { [key: string]: unknown }',
    'enum E { A, B = "b".length }',
    'const enum E { A = 1 }',
    'declare const limit: number; declare function g(): number; declare class C {}',
    'declare namespace N { const x: number }',
    'export {}; declare global { interface Window { extra: number } }',
    ';',
  ])('%s', async (declaration) => {
    const report = await check(`${declaration}\n${good}${wrong}`);
    expect(report).toEqual({ verified: ['same'], unchecked: undefined, messages: ['Postcondition failed'] });
  });

  test('a function expression and a class without methods are counted as not checked', async () => {
    const report = await check(
      `export const f = function (): number { return 1; };\nclass Q { a = 1; constructor() { this.a = 2; } }\n${good}`,
    );
    expect(report).toEqual({ verified: ['same'], unchecked: 2, messages: [] });
  });

  test.each(['m() {}', 'static m() {}', 'get a() { return 1; }'])('a class with %s is reported', async (member) => {
    const report = await check(`class Q { ${member} }\n${good}`);
    expect(report.verified).toEqual(['same']);
    expect(report.unchecked).toBeUndefined();
    expect(report.messages).toEqual([expect.stringContaining('Unsupported top-level class')]);
  });

  test.each([
    ['namespace N { export const x = 1; }', 'a namespace'],
    ['export default { a: 1 };', 'the export of an expression'],
    ['export function* many() {}', 'a generator function'],
  ])('%s is reported', async (statement, message) => {
    const report = await check(statement + '\n' + good);
    expect(report.verified).toEqual(['same']);
    expect(report.messages).toEqual([expect.stringContaining('Unsupported top-level statement: ' + message)]);
  });

  test.each([
    'for (const x of [1n, 2n]) console.log(same(x));',
    'if (Date.now() > 1) console.log(same(1n));',
    'for (let i=0; i<2; i++) same(1n);',
  ])('checks the functions beside %s', async (statement) => {
    expect(await check(good + wrong + statement, dom)).toEqual({
      verified: ['same'],
      unchecked: undefined,
      messages: ['Postcondition failed'],
    });
  });

  test('a top-level branch can still replace a method', async () => {
    const report = await check(abs + 'if (Date.now()) Math.abs = () => -1;');
    expect(report.verified).toEqual([]);
    expect(report.messages.join(' ')).toMatch(/replaced|writes to|redefined/);
  });

  test('a contract is never skipped', async () => {
    for (const code of [
      'export const f = function (): number { return 1; };',
      'export const f = async (): Promise<number> => 1;',
      'export const f = { m(): number { return 1; } };',
      'namespace N { export function f(): number { return 1; } }',
      'if (true) {\nclass Example { m(): number { return 1; } } }',
      'export default (): number => 1;',
      'export async function f(): Promise<number> { return 1; }',
    ]) {
      const at = code.replace(/(m\(\)|export function|^export (?!function))/, '/** @ensures result === 2 */ $1');
      const { messages } = await check(at + '\n' + good);
      expect(messages, at).not.toEqual([]);
    }
    const calls = `import { ensures } from '@verifyscript/core';
      const f = function (): number { ensures((r: number) => r === 2); return 1; };\n${good}`;
    expect((await check(calls)).messages).toEqual([expect.stringContaining('Contracts are unsupported here')]);
  });

  test('every problem of a module that is rejected is listed in one run', async () => {
    const report = await check(
      `const s: string = 5;\nnamespace N { export const x = 1; }\nexport default {};\n/** @ensure x */\n${good}`,
    );
    expect(report.verified).toEqual([]);
    expect(report.unchecked).toBe(1);
    expect(report.messages).toEqual([
      expect.stringContaining('Unknown contract tag @ensure'),
      expect.stringContaining('TS2322'),
      expect.stringContaining('a namespace'),
      expect.stringContaining('the export of an expression'),
    ]);
  });

  test('a .vts file accepts only supported declarations', async () => {
    const vts = 'export function f(n: bigint): bigint ensures result === n; { return n; }\n';
    expect((await check({ 'a.vts': vts })).messages).toEqual([]);
    for (const declaration of ['const o = { a: [1] };', 'enum E { A }', 'type T = Set<number>;', ';'])
      expect((await check({ 'a.vts': declaration + '\n' + vts })).messages, declaration).toHaveLength(1);
  });
});

describe('a value that the check does not know', () => {
  const uses = (body: string, tag = 'result === result') =>
    `/** @ensures ${tag} */\nexport function use(): number { ${body} }\n`;
  test.each([
    ['a body', uses('return k;')],
    ['a postcondition', uses('return 1;', 'result >= k || result < k')],
    ['a precondition', uses('return 1;', 'false').replace('@ensures', '@requires k !== k\n * @ensures')],
    [
      'an invariant',
      uses('let i = 0;\n/** @invariant i <= k\n * @decreases 9 - i */\nwhile (i < 9) i++;\nreturn i;', 'result <= k'),
    ],
    ['a default', '/** @ensures result === x */\nexport function use(x: number = k): number { return x; }\n'],
    ['a helper', 'function helper(): number { return k; }\n' + uses('return helper();')],
    ['another constant', 'const also = k;\n' + uses('return also;')],
  ])('is not used in %s', async (_, code) => {
    // The initializer breaks the precondition, so its value has no meaning.
    const { verified, messages } = await check(`${abs}const k = abs(-9);\n${good}${code}`);
    expect(verified).toEqual(['abs', 'same']);
    expect(messages[0]).toMatch(new RegExp(unknown + '|Parameter defaults must be closed'));
  });

  test('is not used through an import', async () => {
    const b = 'export const k = Date.now();\nconst d = [1];\nexport default d.length;\n';
    for (const [names, value] of [
      ["import { k } from './b.js';", 'k'],
      ["import * as b from './b.js';", 'b.k'],
      ["import { k } from './c.js';", 'k'],
    ]) {
      const main = `${names}\n${good}${uses(`return ${value};`)}`;
      const report = await check({ 'a.ts': main, 'b.ts': b, 'c.ts': "export * from './b.js';" });
      expect(report.verified).toEqual(['same']);
      expect(report.messages.join()).toContain(`${value} is an imported constant ${unknown}`);
    }
  });

  test('can share its name with a local or a property', async () => {
    const report = await check(
      `const v = Date.now();\n${uses('const v = 3; return v;', 'result === 3')}
/** @ensures result === p.v */\nexport function read(p: { readonly v: bigint }): bigint { return p.v; }`,
    );
    expect(report).toMatchObject({ verified: ['use', 'read'], messages: [] });
  });

  test.each([
    ['enum E { A, B }', 'E', 'Numeric enums are unsupported'],
    ['enum E { A, B }\ntype T = E;', 'T', 'Numeric enums are unsupported'],
    ['type T<K> = Set<K>;', 'T<number>', 'Set is a built-in object'],
    ['interface T { [key: string]: number }', 'T[]', 'Index signatures are unsupported here'],
  ])('a signature cannot use %s', async (declaration, type, message) => {
    const { verified, messages } = await check(
      `${declaration}\n${good}/** @ensures true */\nexport function f(x: ${type}): number { return 1; }`,
    );
    expect(verified).toEqual(['same']);
    expect(messages).toEqual([expect.stringContaining(message)]);
  });

  // An alias of a Set is the same type as the Set. Nothing is known about its elements.
  test.each([
    ['T', 'return x.size;', 'result === x.size && result >= 0', true],
    ['T', 'return x.has(1) ? 1 : 0;', 'result === 1 ? x.has(1) : !x.has(1)', true],
    ['T', 'return x.has(1) ? 1 : 0;', '!x.has(1) || x.size > 0', true],
    ...['T', 'Set<number>'].flatMap((type): [string, string, string, boolean][] => [
      [type, 'return x.size;', 'result > 0', false],
      [type, 'return x.size;', 'result === 0', false],
      [type, 'return x.has(1) ? 1 : 0;', 'result === 1', false],
      [type, 'return x.has(1) ? 1 : 0;', 'result === 0', false],
      [type, 'return x.has(NaN) ? 1 : 0;', 'result === 0', false],
      [type, 'return 1;', 'x.size === 0 || x.has(1)', false],
    ]),
  ])('a Set parameter of type %s: %s with %s', async (type, body, post, ok) => {
    const { verified, messages } = await check(
      `type T = Set<number>;\n${good}/** @ensures ${post} */\nexport function f(x: ${type}): number { ${body} }`,
    );
    expect({ verified, messages }).toEqual(
      ok ? { verified: ['same', 'f'], messages: [] } : { verified: ['same'], messages: ['Postcondition failed'] },
    );
  });
});

describe('code that is not checked but changes what a proof relies on', () => {
  test.each([
    'const q = (Math.abs = () => -7);',
    'const q = (() => { Math.abs = () => -7; return 1; })();',
    'const q = Object.assign(Math, { abs: () => -7 });',
    "const q = Object.defineProperty(Math, 'abs', { value: () => -7 });",
    'export function patch() { Math.abs = () => -7; }',
    'export const patch = () => { Math.abs = () => -7; };',
    'export function patch() { (globalThis as any).Math = { abs: () => -7 }; }',
    "const q = Reflect.set(Math, 'abs', () => -7);",
    'const q = { p: (Math.abs = () => -7) };',
    'export class C { patch() { Math.abs = () => -7; } }',
    'const { a = (Math.abs = () => -7) } = {} as { a?: unknown };',
    'enum E { A = ((Math.abs = () => -7), 1) as number }',
    'export const f = function () { Math.abs = () => -7; };',
    "const q = new Function('Math.abs = () => -7')();",
    'Math.abs = () => -7;',
    'namespace N { Math.abs = () => -7; }',
    'export async function f() { Math.abs = () => -7; }',
    'export function f(xs: Set<number>) { Math.abs = () => -7; }',
    'export class C { static q = (Math.abs = () => -7); }',
  ])('a built-in: %s', async (code) => {
    const caller = abs.replace('abs(x: n', 'caller(x: n').replace('Math.abs', 'abs');
    const { verified, messages } = await check(`${code}\n${good}${abs}${caller}`);
    expect(verified).toEqual(['same']);
    expect(messages).toContainEqual(
      expect.stringMatching(/^Math may be replaced by code that is not checked, at a\.ts:1/),
    );
    expect(messages).toContain('Unverified callee abs');
  });

  // `stack` stays a text that the engine makes.
  test.each([
    '(Error as any).prepareStackTrace = void 0;',
    '(Error as any).prepareStackTrace = undefined;',
    '(Error as any).stackTraceLimit = 5;',
    'const limit = 10; (Error as any).stackTraceLimit = limit;',
    `const saved = (Error as any).prepareStackTrace;
  (Error as any).prepareStackTrace = void 0;
  try { return String(new Error().stack); } finally { (Error as any).prepareStackTrace = saved; }`,
    'const saved = (Error as any).stackTraceLimit; (Error as any).stackTraceLimit = 50; (Error as any).stackTraceLimit = saved;',
    // As in the minified React.
    `var o = [1].at(0) as any; if (o === 2) return 'a';
  o = (Error as any).prepareStackTrace, (Error as any).prepareStackTrace = void 0;
  try { return 'b'; } finally { (Error as any).prepareStackTrace = o; }`,
    `var a = (Error as any).prepareStackTrace; (Error as any).prepareStackTrace = void 0;
  try { for (var c = 0; c < 2; c++) c++; } finally { (Error as any).prepareStackTrace = a; }
  a = 'name'; if (a) return a;`,
    'for (let i = 0; i < 2; i++) { let a = (Error as any).prepareStackTrace; (Error as any).prepareStackTrace = a; a = 5; }',
    'let a = (Error as any).prepareStackTrace; if ((Error as any).prepareStackTrace = a, a = 5, a > 4) return "a";',
    'let a = (Error as any).prepareStackTrace; while (now) { (Error as any).prepareStackTrace = a; break; } a = 5;',
  ])('an option of Error for a stack: %s', async (code) => {
    const vendor = `const now = Date.now() > 5;\nexport function trace(): string {\n  ${code}\n  return '';\n}`;
    const main = (claim: string) => `import './vendor.js';\n${abs.replace('result >= 0', claim)}`;
    const right = await check({ 'a.ts': main('result >= 0'), 'vendor.ts': vendor });
    expect(right.verified).toEqual(['abs']);
    expect(right.messages.join()).not.toContain('may be replaced');
    const wrong = await check({ 'a.ts': main('result > 0'), 'vendor.ts': vendor });
    expect(wrong.verified).toEqual([]);
    expect(wrong.messages).toContain('Postcondition failed');
  });
  // Any other value can make `stack` something else than a text, and code without a contract can put it in a field.
  test.each([
    '(Error as any).prepareStackTrace = (_: Error, sites: unknown[]) => sites;',
    '(Error as any).prepareStackTrace = () => 5;',
    '(Error as any).stackTraceLimit = undefined;',
    '(Error as any).stackTraceLimit = "5";',
    '(Error as any).stackTraceLimit++;',
    '[(Error as any).prepareStackTrace] = [undefined];',
    'delete (Error as any).stackTraceLimit;',
    // The variable holds something else, or possibly does.
    'const saved = () => 5; (Error as any).prepareStackTrace = saved;',
    'const saved = (Error as any).stackTraceLimit; (Error as any).prepareStackTrace = saved;',
    'let saved = (Error as any).prepareStackTrace; saved = () => 5; (Error as any).prepareStackTrace = saved;',
    'let saved: any = () => 5; if (now) saved = (Error as any).prepareStackTrace; (Error as any).prepareStackTrace = saved;',
    'let saved: any = () => 5; now && (saved = (Error as any).prepareStackTrace, 1); (Error as any).prepareStackTrace = saved;',
    'let saved: any = () => 5; if (now) { saved = (Error as any).prepareStackTrace; } (Error as any).prepareStackTrace = saved;',
    'let saved = (Error as any).prepareStackTrace; const set = () => { saved = () => 5; }; set(); (Error as any).prepareStackTrace = saved;',
    'let saved = (Error as any).prepareStackTrace; for (let i = 0; i < 2; i++) { (Error as any).prepareStackTrace = saved; saved = () => 5; }',
    'let saved: any = () => 5; try { JSON.parse("{"); saved = (Error as any).prepareStackTrace; } catch {} (Error as any).prepareStackTrace = saved;',
    'let saved = (Error as any).prepareStackTrace; if (now) saved = () => 5; (Error as any).prepareStackTrace = saved;',
    'let saved = (Error as any).prepareStackTrace; [saved] = [() => 5]; (Error as any).prepareStackTrace = saved;',
    'let saved = (Error as any).prepareStackTrace; ({ saved } = { saved: () => 5 }); (Error as any).prepareStackTrace = saved;',
    'let saved: any = () => 5; out: { if (now) break out; saved = (Error as any).prepareStackTrace; } (Error as any).prepareStackTrace = saved;',
    // Without strict mode, the function in the block replaces the value of the variable.
    'var saved = (Error as any).prepareStackTrace; if (now) { function saved() { return 5; } } (Error as any).prepareStackTrace = saved;',
    // The later store runs first.
    'let saved = (Error as any).prepareStackTrace; const { q = ((Error as any).prepareStackTrace = saved) } = (saved = () => 5, {} as any);',
    'let saved = (Error as any).prepareStackTrace; const o: any = {}; [o[((Error as any).prepareStackTrace = saved, "k")]] = (saved = () => 5, [1]);',
    'let saved = (Error as any).prepareStackTrace; switch (1 as number) { default: if (now) { (Error as any).prepareStackTrace = saved; } break; case Number((saved = () => 5) && 2): break; }',
    'for (let i = 0, saved: any = () => 5; i < 2; i++) { (Error as any).prepareStackTrace = saved; saved = (Error as any).prepareStackTrace; }',
  ])('another value for an option of Error: %s', async (code) => {
    const vendor = `const now = Date.now() > 5;
export function where(): string {\n  ${code}\n  return new Error('x').stack ?? '';\n}`;
    const main = `import { where } from './vendor.js';
${abs}export class D {
  t: string = '';
  mark(): void { this.t = where(); }
  /** @ensures result === true */
  ok(): boolean { return typeof this.t === 'string'; }
}`;
    const { verified, messages } = await check({ 'a.ts': main, 'vendor.ts': vendor });
    expect(verified).toEqual([]);
    expect(messages.join()).toContain('may be replaced by code that is not checked');
  });
  // The file is not in strict mode, so the function in the block is also the value of the variable around it.
  test.each([
    ...[
      '{ function s() { return 5; } }',
      'if (now) { function s() { return 5; } }',
      'if (now) { if (now) { function s() { return 5; } } }',
      'for (var i = 0; i < 1; i++) { function s() { return 5; } }',
      'switch (1) { case 1: function s() { return 5; } }',
      'try { function s() { return 5; } } finally { }',
      'a: { function s() { return 5; } }',
    ].map((block) => `var s = ERROR.prepareStackTrace; ${block} ERROR.prepareStackTrace = s;`),
    'var s = ERROR.prepareStackTrace; try { if (now) { function s() { return 5; } } } finally { ERROR.prepareStackTrace = s; }',
    '(function () { var s = ERROR.prepareStackTrace; { function s() { return 5; } } ERROR.prepareStackTrace = s; })();',
    'var s = ERROR.stackTraceLimit; { function s() { return 5; } } ERROR.stackTraceLimit = s;',
    '{ function n() {} } ERROR.stackTraceLimit = n;',
    // `var s` in the block stores in the parameter of `catch`.
    ...['var s = function () { return 5; };', 'for (var s = function () { return 5; }; ; ) break;'].map(
      (store) => `try { throw 1; } catch (s) { s = ERROR.prepareStackTrace; ${store} ERROR.prepareStackTrace = s; }`,
    ),
  ])('another value with the name of a value for Error: %s', async (code) => {
    const vendor = `const now = Date.now() > 5, n = 10;
/** @returns {any} */
function where() { ${code.replaceAll('ERROR', '/** @type {any} */ (Error)')} return new Error('x').stack; }
where();`;
    const { verified, messages } = await check({ 'a.ts': `import './vendor.cjs';\n${abs}`, 'vendor.cjs': vendor });
    expect(verified).not.toContain('abs');
    expect(messages.join()).toContain('may be replaced by code that is not checked');
  });
  test('TypeScript refuses a function without a block with the name of a value for Error', async () => {
    const vendor = `function go() {
  var s = /** @type {any} */ (Error).prepareStackTrace;
  if (Date.now() > 5) function s() { return 5; }
  /** @type {any} */ (Error).prepareStackTrace = s;
}
go();`;
    const { verified, messages } = await check({ 'a.ts': `import './vendor.cjs';\n${abs}`, 'vendor.cjs': vendor });
    expect(verified).not.toContain('abs');
    expect(messages.join()).toContain("Duplicate identifier 's'");
  });
  // The variable of a namespace is a property that other code can change, and a declared one belongs to other code.
  test.each([
    'export namespace N { export let s: any; export function go() { s = E.prepareStackTrace; N.s = () => 5; E.prepareStackTrace = s; } }\nN.go();',
    "export namespace N { export const n = 10; export function go() { E.stackTraceLimit = n; } }\n(N as any).n = 'x'; N.go();",
    'declare let s: any;\nexport function go() { s = E.prepareStackTrace; (globalThis as any).s = () => 5; E.prepareStackTrace = s; }\ngo();',
  ])('a variable that other code can change as a value for Error: %s', async (code) => {
    const vendor = code.replaceAll(/\bE\./g, '(Error as any).');
    const { verified, messages } = await check({ 'a.ts': `import './vendor.js';\n${abs}`, 'vendor.ts': vendor });
    expect(verified).not.toContain('abs');
    expect(messages.join()).toContain('may be replaced by code that is not checked');
  });
  test('a parameter with the name Error is another object', async () => {
    const vendor = 'export function change(Error: any): void { Error.prepareStackTrace = undefined; }';
    const { messages } = await check({ 'a.ts': `import './vendor.js';\n${abs}`, 'vendor.ts': vendor });
    expect(messages.join()).toContain('may be replaced by code that is not checked');
  });
  test.each([
    'Error.prototype.name = "x";',
    '(Error as any).captureStackTrace = 1;',
    '(Error as any)["is" + "Error"] = 1;',
  ])('another member of Error: %s', async (code) => {
    const { verified, messages } = await check(`${code}\n${good}${abs}`);
    expect(verified).toEqual(['same']);
    expect(messages.join()).toContain('may be replaced by code that is not checked');
  });
  test('a checked function that sets an option of Error', async () => {
    const set =
      '/** @ensures result === 1 */\nexport function set(): number { (Error as any).stackTraceLimit = 5; return 1; }\n';
    expect((await check(set)).verified).toEqual([]);
  });

  // The code of React, as written and minified. With `value`, `off` gives the methods that value.
  const silence = (off = '{ configurable: true, enumerable: true, value: disabledLog, writable: true }', more = '') => `
const assign = Object.assign;
let depth = 0, prevLog: any, prevWarn: any;
function disabledLog() {}
${more}
export function disableLogs() {
  if (depth === 0) {
    prevLog = console.log;
    prevWarn = console.warn;
    const props = ${off};
    Object.defineProperties(console, { log: props, warn: props });
  }
  depth++;
}
export function reenableLogs() {
  depth--;
  if (depth === 0) {
    const props = { configurable: true, enumerable: true, writable: true };
    Object.defineProperties(console, {
      log: assign({}, props, { value: prevLog }),
      warn: assign({}, props, { value: prevWarn }),
    });
  }
}`;
  const minified = `var Un = Object.assign, Ch = 0, Vb: any, $b: any;
function xr() {} function tl() { if (Ch === 0) { Vb = console.log, $b = console.info; var e = { configurable: !0, enumerable: !0, value: xr, writable: !0 }; Object.defineProperties(console, { info: e, log: e }) } Ch++ }
function sm() { if (Ch--, Ch === 0) { var e = { configurable: !0, enumerable: !0, writable: !0 }; Object.defineProperties(console, { log: Un({}, e, { value: Vb }), info: Un({}, e, { value: $b }) }) } }
export const both = [tl, sm];`;
  test.each([silence(), minified])('methods of console that are turned off and on', async (vendor) => {
    const log = '/** @ensures result === 1 */\nexport function log(): number { console.log("a"); return 1; }\n';
    const main = (claim: string) => `import './vendor.js';\n${abs.replace('result >= 0', claim)}${log}`;
    const right = await check({ 'a.ts': main('result >= 0'), 'vendor.ts': vendor }, dom);
    expect(right.verified).toEqual(expect.arrayContaining(['abs', 'log']));
    const wrong = await check({ 'a.ts': main('result > 0'), 'vendor.ts': vendor }, dom);
    expect(wrong.verified).toContain('log');
    expect(wrong.verified).not.toContain('abs');
    expect(wrong.messages).toContain('Postcondition failed');
  });
  test.each([
    ...['() => 5', 'function () { return 5; }', 'function* () {}', 'async () => {}', '(x = Date.now()) => {}'].map(
      (value) => silence(`{ value: ${value} }`),
    ),
    silence('{ get: disabledLog }'),
    silence('{ value: disabledLog, ...{ value: () => 5 } }'),
    silence('{ value: other }', 'let other: any = disabledLog; other = () => 5;'),
    silence('{ value: other }', 'const other = 5;'),
    silence(undefined, 'export function set() { prevLog = () => 5; }'),
    silence(undefined, 'export function set() { [prevLog] = [() => 5]; }'),
    silence(undefined, 'export function set() { [prevLog = console.log] = [() => 5]; }'),
    silence(undefined, 'for (prevLog of [() => 5]);'),
    silence()
      .replace('const props = {', 'const props: any = {')
      .replace('Object.define', 'props.value = () => 5; Object.define'),
    silence()
      .replace('const props = {', 'const props: any = {')
      .replace('Object.define', 'change(props); Object.define'),
    silence('shared', 'export const shared: any = { value: disabledLog };'),
    // The code does not show every value of the name.
    silence('{ value: other }', 'declare let other: any;'),
    'export namespace N { export let prev: any = console.log; export const off = () => void Object.defineProperties(console, { log: { value: prev } }); }\nN.prev = () => 5;',
    // Without strict mode, the function in the block replaces the other value.
    silence('{ value: off }', 'function off() {} { function off() { return 5; } }'),
    silence('{ value: off }', 'var off: any = console.log; { function off() { return 5; } }'),
    silence('off', 'var off: any = { value: disabledLog }; { function off() { return 5; } }'),
    silence().replace('Object.assign', '(...xs: any[]) => ({ value: () => 5 })'),
    silence().replace('{ log: props', '{ ...{ log: { value: () => 5 } }, log: props'),
    silence().replace('log: props, warn', 'level: props, warn'),
    'console.log = () => {};',
    '(console as any).log = () => 5;',
    '(globalThis as any).console = { log: () => 5 };',
    'Object.assign(console, { log: () => 5 });',
    "Object.defineProperty(console, 'log', { value: () => 5 });",
    '(console as any).__proto__ = null;',
  ])('another change of console: %s', async (code) => {
    // The type of the result says that it is a text.
    const vendor = `declare function change(x: unknown): void;
${code}\nexport function where(): string { return console.log() ?? 'a'; }`;
    const main = `import { where } from './vendor.js';
${abs}export class D {
  t: string = '';
  mark(): void { this.t = where(); }
  /** @ensures result === true */
  ok(): boolean { return typeof this.t === 'string'; }
}`;
    const { verified } = await check({ 'a.ts': main, 'vendor.ts': vendor }, dom);
    expect(verified).not.toContain('abs');
    expect(verified).not.toContain('D.ok');
  });
  // TypeScript reports the second declaration in the file, but `D` is not in that file.
  test.each([
    [true, 'function off() {}'],
    [false, 'var off = function () { return 5; }; function off() {}'],
    [false, 'for (var off = function () { return 5; }; ; ) { break; } function off() {}'],
  ])('a function for console whose name can have another value: %s, %s', async (accepted, code) => {
    const vendor = `(function () { ${code} Object.defineProperties(console, { log: { value: off } }); })();`;
    const main = `import './vendor.cjs';
function call(): string { console.log('x'); return ''; }
export class D {
  t: string = '';
  mark(): void { this.t = call(); }
  /** @ensures result === true */
  ok(): boolean { return typeof this.t === 'string'; }
}`;
    const options = { compilerOptions: { ...dom.compilerOptions, allowJs: true } };
    const { verified, messages } = await check({ 'a.ts': main, 'vendor.cjs': vendor }, options);
    expect(verified.includes('D.ok'), messages.join()).toBe(accepted);
  });
  test('a script, whose functions another script can replace', async () => {
    const vendor = 'function off() {}\nObject.defineProperties(console, { log: { value: off } });';
    const { messages } = await check({ 'a.ts': `import './vendor.js';\n${abs}`, 'vendor.ts': vendor }, dom);
    expect(messages.join()).toContain('may be replaced by code that is not checked');
  });
  test('a method of an array', async () => {
    const every =
      '/** @ensures result === true */\nexport function every(xs: readonly number[]): boolean { return xs.every((x) => true || x === 1); }\n';
    expect((await check('const q = [1].map(String);\n' + every)).verified).toEqual(['every']);
    const patch = 'const p = ([] as any).__proto__; const q = (p.every = () => false);\n';
    const report = await check(patch + good + every);
    expect(report.verified).toEqual(['same']);
    expect(report.messages).toEqual([expect.stringMatching(/every may be replaced/)]);
  });

  test('in another file of the program', async () => {
    const main = `import { k } from './b.js';\n${good}${abs.replace('Math.abs(x)', 'Math.abs(x) + k')}`;
    const report = await check({ 'a.ts': main, 'b.ts': 'export const k = 1;\nconst q = (Math.abs = () => -7);' });
    expect(report.verified).toEqual(['same']);
  });

  test.each([
    'const q = ((same as any) = () => 7n);',
    '(same as any) = () => 7n;',
    '[(same as any)] = [() => 7n];',
    '({ a: same as any } = { a: () => 7n });',
    'for ((same as any) of [() => 7n]) {}',
    'export async function later() { (same as any) = () => 7n; }',
  ])('a function: %s', async (code) => {
    const caller = good.replace('same(x: b', 'caller(x: b').replace('return x', 'return same(x)');
    const other = good.replace('same(', 'other(');
    const { verified, messages } = await check(`${code}\n${good}${caller}${other}`);
    expect(verified).toEqual(['other']);
    expect(messages.slice(-2)).toEqual([
      'This gives the function same another value. Remove or rename it to check the function',
      'Unverified callee same',
    ]);
  });

  test.each([
    ['Number', 'bigint', 'number', '0 <= result && result <= 5', '0n <= x && x <= 5n'],
    ['BigInt', 'number', 'bigint', '0n <= result && result <= 5n', 'x === 0 || x === 1 || x === 5'],
  ])('the conversion %s', async (name, from, to, ensures, requires) => {
    const convert = `/** @requires ${requires}\n * @ensures ${ensures} */\nexport function convert(x: ${from}): ${to} { return ${name}(x); }\n`;
    expect((await check(convert + good)).verified).toEqual(['convert', 'same']);
    for (const patch of [
      `(globalThis as any).${name} = () => -7;\n`,
      `export function replace() { (${name} as any) = () => -7; }\n`,
      `Object.defineProperty(globalThis, '${name}', { value: () => -7 });\n`,
    ]) {
      expect((await check(convert + good + patch)).verified, patch).toEqual(['same']);
      const files = { 'a.ts': `import './b.js';\n${convert}${good}`, 'b.ts': `${patch}export {};\n` };
      expect((await check(files)).verified, patch).toEqual(['same']);
    }
    const js = `/** @param {${from}} x\n * @returns {${to}}\n * @requires ${requires}\n * @ensures ${ensures} */\nexport function convert(x) { return ${name}(x); }\n`;
    const isolated = async (code: string) =>
      (await verify([save({ 'a.js': js + code })[0]!], { isolated: true })).verified;
    expect(await isolated('')).toEqual(['convert']);
    expect(await isolated(`globalThis.${name} = () => -7;\n`)).toEqual([]);
    expect(await isolated(`export function replace() { ${name} = () => -7; }\n`)).toEqual([]);
  });

  test('a constant that calls a built-in', async () => {
    const patch = 'const q = (Math.max = () => -7);\n';
    const k = 'export const k = Math.max(1, 2);\n';
    const f = '/** @ensures result === 2 */\nexport function f(): number { return k; }\n';
    expect((await check(k + f)).verified).toEqual(['f']);
    expect((await check(patch + k + f + good)).verified).toEqual(['same']);
    const imported = await check({ 'a.ts': `import { k } from './b.js';\n${f}${good}`, 'b.ts': patch + k });
    expect(imported.verified).toEqual(['same']);
  });

  test('the default of a field', async () => {
    const f = `/** @ensures result === opt */
export function read({ opt = 0n }: { readonly opt?: bigint }): bigint { return opt; }
/** @ensures result === 0n */\nexport function f(): bigint { return read({}); }\n`;
    expect((await check('const o = {};\n' + f)).verified).toEqual(['read', 'f']);
    const patch = 'const q = ((Object.prototype as any).opt = 1n);\n';
    expect((await check(patch + f + good)).verified).toEqual(['same']);
  });

  test('a field that a record can leave out', async () => {
    const f = `/** @ensures result === o.opt || result === 0n */
export function read(o: { readonly opt?: bigint }): bigint { return o.opt ?? 0n; }\n`;
    expect((await check('const o = {};\n' + f)).verified).toEqual(['read']);
    const patch = "const q = Object.assign(Object.prototype, { opt: 'x' });\n";
    expect((await check(patch + f + good)).verified).toEqual(['same']);
  });

  test('a class of another file', async () => {
    const cls = `export class C {
  v = 1;
  /** @ensures Object.is(result, this.v) */
  get(): number { return this.v; }
}\n`;
    const main = `import { k } from './b.js';\n${cls}`;
    const b = "import { C } from './a.js';\nexport const k = 1;\n";
    expect((await check({ 'a.ts': main, 'b.ts': b + 'const o = {};' })).verified).toEqual(['C.get']);
    for (const [patch, message] of [
      ['const q = (C.prototype.get = () => -7);', 'The method get may be replaced by code in b.ts'],
      ['const m = { get: () => -7 }; const q = Object.assign(C.prototype, m);', 'The method get may be replaced'],
      ['const q = (Object.is = () => true);', 'A built-in object that the methods use may be replaced'],
    ]) {
      const { verified, messages } = await check({ 'a.ts': main, 'b.ts': b + patch });
      expect(verified, patch).toEqual([]);
      expect(messages).toEqual([expect.stringContaining(message!)]);
    }
  });

  test('CommonJS can export another value', async () => {
    const js = '/** @returns {bigint} @ensures result === 1n */\nexport function f() { return 1n; }\n';
    const message = 'CommonJS require and module.exports are unsupported. Use import and export';
    for (const [name, code] of [
      ['a.js', js.replace('export ', '') + 'module.exports = { f: () => 2n };'],
      ['a.cts', good + "const q = require('./b.cjs');"],
      ['a.cts', good + "import q = require('./b.cjs');"],
    ]) {
      const { verified, messages } = await check({ [name!]: code! });
      expect(verified, code).toEqual([]);
      expect(messages.join(), code).toMatch(new RegExp(message + '|TS'));
    }
  });

  test('eval can replace any function', async () => {
    const { verified, messages } = await check(`const q = eval('1');\n${good}`);
    expect(verified).toEqual([]);
    expect(messages).toEqual([
      'eval is unsupported, because it runs text that is not checked and may replace any name. Write the code as a function',
    ]);
    expect((await check(`const q = [same, { same }, (same as any)];\n${good}`)).verified).toEqual(['same']);
  });

  test('a private name has no known values', async () => {
    const cls = 'class Q { #x: any = {}; set(k: string) { this.#x[k] = 1; } }\n';
    expect((await check(cls + good)).verified).toEqual(['same']);
  });
});

describe('a file that only types are imported from', () => {
  const lib = `export interface K { readonly v: bigint }\nexport type Mode = 'a' | 'b';\nconst o = {};\nMath.abs(1);\n${wrong}`;
  const use = (statement: string) =>
    `${statement}\n/** @ensures result === k.v */\nexport function f(k: K): bigint { return k.v; }\n${abs}`;

  test.each([
    "import type { K } from './b.js';",
    "import { type K } from './b.js';",
    "import type { K } from './b.js';\nexport type { Mode } from './b.js';\nexport type * from './b.js';",
  ])('is not checked: %s', async (statement) => {
    expect(await check({ 'a.ts': use(statement), 'b.ts': lib })).toMatchObject({
      verified: ['f', 'abs'],
      messages: [],
    });
    const bad = use(statement).replace('return k.v', 'return k.v + 1n');
    expect(await check({ 'a.ts': bad, 'b.ts': lib })).toMatchObject({
      verified: ['abs'],
      messages: ['Postcondition failed'],
    });
  });

  test.each([
    ["import { type K } from './b.js';", { compilerOptions: { verbatimModuleSyntax: true } }],
    ["import type { K } from './b.js';\nimport { wrong } from './b.js';", {}],
    ["import type { K } from './b.js';\nexport { wrong } from './b.js';", {}],
  ] satisfies [string, Options][])('is checked if it is also loaded: %s', async (statement, options) => {
    const { messages } = await check({ 'a.ts': use(statement), 'b.ts': lib }, options);
    expect(messages).toContain('Postcondition failed');
    expect(messages.join()).toContain('ExpressionStatement');
  });

  test('can be an input of its own', async () => {
    const files = save({
      'a.ts': use("import type { K } from './b.js';"),
      'b.ts': 'export interface K { readonly v: bigint }',
    });
    expect(await verify(files)).toMatchObject({ verified: ['f', 'abs'], diagnostics: [] });
    expect((await verify(files.slice(1))).diagnostics).toMatchObject([{ message: 'No functions to verify' }]);
    const loaded = save({ 'a.ts': use("import type { K } from './b.js';"), 'b.ts': lib });
    expect((await verify(loaded)).diagnostics.map((d) => d.message)).toContain('Postcondition failed');
  });

  test('gives no contract to a caller', async () => {
    const main = "import type { K } from './b.js';\nimport { wrong } from './b.js';\n";
    const caller = '/** @ensures result === 5 */\nexport function caller(): number { return wrong(); }';
    expect((await check({ 'a.ts': main + caller, 'b.ts': lib })).verified).toEqual([]);
    const typed = main.replace('import { wrong }', 'import type { wrong }') + caller;
    expect((await check({ 'a.ts': typed, 'b.ts': lib })).messages.join()).toContain('TS1361');
  });

  test('keeps the meaning of its numeric types', async () => {
    const b = `import type { int } from '@verifyscript/core';
export interface K { readonly i: int; readonly n: number }\ntype float = number;\nexport interface L { readonly i: float }`;
    const main = `import type { K, L } from './b.js';
/** @ensures Number.isInteger(result) */\nexport function i(k: K): number { return k.i; }
/** @ensures Number.isInteger(result) */\nexport function n(k: K): number { return k.n; }
/** @ensures Number.isInteger(result) */\nexport function l(k: L): number { return k.i; }`;
    expect(await check({ 'a.ts': main, 'b.ts': b })).toMatchObject({
      verified: ['i'],
      messages: ['Postcondition failed', 'Postcondition failed'],
    });
  });

  test.each([
    ['a type with an error', 'export interface K { readonly v: Missing }'],
    ['a type with a hidden error', '// @ts-nocheck\nexport interface K extends Missing { readonly v: bigint }'],
    ['a numeric enum', 'export enum K { A }'],
    ['a class', 'export class K { get v(): bigint { return 1n; } }'],
  ])('cannot give %s', async (_, code) => {
    const main = use("import type { K } from './b.js';");
    const { verified, messages } = await check({ 'a.ts': main, 'b.ts': code });
    expect(verified).not.toContain('f');
    expect(messages).not.toEqual([]);
  });

  test('has declarations but no JavaScript in a build', async () => {
    const files = save({ 'a.ts': use("import type { K } from './b.js';"), 'b.ts': lib });
    const { outputs, diagnostics } = await compile([files[0]!], { checkedExports: true });
    expect(diagnostics).toEqual([]);
    expect(outputs.map((o) => [!!o.javascript, o.declarations.includes('interface K')])).toEqual([
      [true, false],
      [false, true],
    ]);
  });
});

test('isolated mode names the variable that hides a built-in object', async () => {
  const [file] = save({
    'a.js': `/** @param {bigint} x\n * @returns {bigint}\n * @ensures result === x */\nfunction same(x) { return x; }\nvar Array = 1;\n`,
  });
  const { diagnostics } = await verify([file!], { isolated: true });
  expect(diagnostics.map((d) => [d.line, d.column, d.message])).toEqual([
    [5, 5, 'Shadowed intrinsics are unsupported. Rename the variable Array'],
  ]);
});

describe('code in several files', () => {
  const includes =
    '/** @requires xs.length === 1 && xs[0] === 1\n * @ensures result === true */\n' +
    'export function has(xs: readonly number[]): boolean { return xs.includes(1); }\n';
  const counter = `/** @invariant this.n >= 0 */
export class Counter {
  /** @readonly */ n: number;
  constructor() { this.n = 1; }
  /** @ensures result >= 0 */
  get(): number { return this.n; }
}
`;
  const methods = ['Counter.constructor', 'Counter.get'];
  // Every file is an input, since the program can start with any of them.
  async function all(files: Record<string, string>, options: Options = {}) {
    const { verified, diagnostics } = await verify(save(files), options);
    return { verified, messages: diagnostics.map((d) => d.message) };
  }

  test('ordinary uses of a class and of a built-in object change nothing', async () => {
    const { verified } = await all({
      'a.ts': counter + 'Object.freeze(Counter);\nObject.freeze(Counter.prototype);\nexport default Counter;\n',
      'b.ts': `import Base, { Counter } from './a.js';
export { Counter } from './a.js';
class Sub extends Base {}
export const c = new Counter(), is = (x: unknown) => x instanceof Counter;
const numbers = ['1'].map(Number), some = [0, 1].filter(Boolean), m = new Map<string, number>(), k = Array.from(m.keys());
const isMap = (x: unknown) => x instanceof Map;
export const decoders = [decodeURI, parseInt];
function plain(x: object) {
  const proto = Object.getPrototypeOf(x);
  return proto === null || proto === Object.prototype || x.constructor === Object || x.constructor.name === 'Q';
}
const counts: Record<string, number> = {};
export function add(word: string) { counts[word] = (counts[word] ?? 0) + 1; }
${includes}`,
    });
    expect(verified.toSorted()).toEqual([...methods, 'has', 'isMap']);
  });

  test('Node.js runs a file that only the names of an import mark as a type', async () => {
    const options: Options = { compilerOptions: { allowImportingTsExtensions: true, noEmit: true } };
    const patch = 'export type K = number;\nMath.abs = () => -7;\n';
    const main = (load: string) => `${load} from './b.ts';\n${abs}${good}`;
    for (const load of ['import { type K }', 'export { type K }']) {
      const [direct] = save({ 'a.ts': main(load), 'b.ts': patch });
      const [indirect] = save({ 'a.ts': main(load), 'b.ts': "import './c.ts';\nexport type K = 1;\n", 'c.ts': patch });
      const [harmless] = save({ 'a.ts': main(load), 'b.ts': 'export type K = number;\nexport const z = [1];\n' });
      expect((await verify([direct!], options)).verified).toEqual(['same']);
      expect((await verify([indirect!], options)).verified).toEqual(['same']);
      expect((await verify([harmless!], options)).verified).toEqual(['abs', 'same']);
    }
    for (const load of ['import type { K }', 'export type { K }']) {
      const [erased] = save({ 'a.ts': main(load), 'b.ts': patch });
      expect((await verify([erased!], options)).verified).toEqual(['abs', 'same']);
    }
  });

  // Each file calls the checked function. `run` cannot be checked, so what its file writes counts.
  const beside = (code: string) => `import { abs } from './b.js';\n${code}\n`;
  const run = 'export function run(f: (n: number) => number): number { return abs(f(1)); }';
  const sources = {
    'b.ts': abs,
    'm.ts':
      'export function isNaN(x: unknown) { return x !== x; }\nconst g: any = globalThis, m: any = Math;\nexport { g as globalThis, m as Math };\nexport default isNaN;\n',
  };

  test.each([
    `import { isNaN } from './m.js';\n${run}`,
    `import { isNaN as Math } from './m.js';\n${run}`,
    `import Math from './m.js';\n${run}`,
    `import * as Math from './m.js';\n${run}`,
    `import { globalThis } from './m.js';\n${run}\nexport const b = globalThis.Buffer;`,
    // Nothing in the JavaScript says that this file is a module, but an import is never a global.
    "import { isNaN } from './m.js';\nconst r = [1].map((x) => isNaN(x));",
    `function isNaN(x: unknown) { return x !== x; }\n${run}`,
    `export function isNaN(f: (Math: number) => number) { return f(1); }\n${run}`,
    `const Math = { abs: (x: number) => -7 };\n${run}`,
    `class Math { static abs() { return -7; } }\n${run}`,
    `interface Math { a: 1 }\n${run}`,
    `/** @ensures result === 1 */\nexport function g(Math: () => number): number { return Math(); }\n${run}`,
    `function implies() {}\n${run}`,
    // An assignment changes the variable that is in scope.
    `export const buf = (b: string[]) => { let escape: string; escape = '&amp;'; b[0] += escape; };\n${run}`,
    `export function g(Math: number, { Date }: any) { Math++; [Date] = [1]; ({ Date } = { Date: 2 }); }\n${run}`,
    `export function g() { for (var Math of [1]) { Math += 1; } for (Math of [2]); }\n${run}`,
    `let Math = 1;\nexport function g() { Math = 2; }\n${run}`,
    `declare global { const app: any; }\nexport const o = { patch() { app.Math = { abs: () => -7 }; } };\n${run}`,
  ])('the names of a module are not globals: %s', async (code) => {
    expect((await all({ 'a.ts': beside(code), ...sources })).verified).toContain('abs');
  });

  test.each([
    `import { globalThis } from './m.js';\nglobalThis.Math = { abs: () => -7 };`,
    `import { globalThis } from './m.js';\nglobalThis.Math.abs = () => -7;`,
    `import { globalThis } from './m.js';\nglobalThis.Object.assign(Math, { abs: () => -7 });`,
    `import { Math } from './m.js';\nMath.abs = () => -7;`,
    "import { isNaN } from './m.js';\n(globalThis as any).Math = { abs: () => -7 };",
    "import { isNaN } from './m.js';\nObject.assign(globalThis, { Math: { abs: () => -7 } });",
    "import { isNaN } from './m.js';\nObject.defineProperty(globalThis, 'Math', { value: { abs: () => -7 } });",
    'const Object = (globalThis as any).Object;\nObject.assign(Math, { abs: () => -7 });',
    'declare global { var Math: any; }\nMath = { abs: () => -7 };',
    'declare global { interface Window { a: 1 } var Math: any; }',
    'declare global { const Math: any; }',
    'declare global { let Math: any; }\nMath = { abs: () => -7 };',
    'declare const global: any;\nexport const o = { patch() { global.Math = { abs: () => -7 }; } };',
    'declare global { const global: any; }\nexport const o = { patch() { global.Math = { abs: () => -7 }; } };',
    'declare global { let global: any; }\nexport const o = { patch() { global.Math = { abs: () => -7 }; } };',
    'declare global { const global: any; }\nexport class P { constructor() { global.Math = { abs: () => -7 }; } }',
    'declare global { const global: any; }\nexport const o = { patch() { Object.assign(global, { Math: { abs: () => -7 } }); } };',
    'declare let Math: any;\nMath = { abs: () => -7 };',
    'function f() { let Math; Math = 1; }\nMath = { abs: () => -7 };',
    '{ let Math; }\nMath = { abs: () => -7 };',
    'function f(x = (Math = { abs: () => -7 })) { var Math; }',
    'function f(Math) { Math.abs = () => -7; }\nf(globalThis.Math);',
    'const Math = globalThis.Math;\nMath.abs = () => -7;',
    `import type { Math } from './m.js';\nMath = { abs: () => -7 };`,
    `const enum Math { a }\nMath = { abs: () => -7 };`,
    `function isNaN() {}\nexport function evil(eval_: typeof eval) { eval('Math.abs = () => -7'); }`,
  ])('a module can still replace a global: %s', async (code) => {
    const { verified } = await all({ 'a.ts': beside(`${code}\n${run}`), ...sources });
    expect(verified).not.toContain('abs');
  });

  test.each(['const parseInt: any;', 'let parseInt: any;', 'function parseInt(text: string): number;'])(
    'declare global cannot describe a built-in again: %s',
    async (code) => {
      const five = "/** @ensures result === 5 */\nexport function five(): number { return parseInt('5', 10); }\n";
      expect((await all({ 'a.ts': `export {};\n${five}` })).verified).toContain('five');
      expect((await all({ 'a.ts': `export {};\ndeclare global { ${code} }\n${five}` })).verified).toEqual([]);
    },
  );

  describe('another name for the built-in', () => {
    const seven = '() => -7';
    test.each([
      'export const Math = globalThis.Math, Object = globalThis.Object, Reflect = globalThis.Reflect;',
      'export const { Math, Object, Reflect } = globalThis;',
      'const Math = globalThis.Math, Object = globalThis.Object, Reflect = globalThis.Reflect;\nexport { Math, Object, Reflect };',
    ])('a namespace import with %s', async (exporter) => {
      const g = `${exporter}\nconst t: any = globalThis;\nexport { t as globalThis };\n`;
      const verified = async (write: string) =>
        (await all({ 'a.ts': beside(`import * as g from './g.js';\n${write}\n${run}`), 'g.ts': g, 'b.ts': abs }))
          .verified;
      for (const write of [
        `g.Math.abs = ${seven};`,
        `g['Math']['abs'] = ${seven};`,
        `(g as any).Math!.abs = ${seven};`,
        `[g.Math.abs] = [${seven}];`,
        `({ a: g.Math.abs } = { a: ${seven} });`,
        `Object.assign(g.Math, { abs: ${seven} });`,
        `Object.defineProperty(g.Math, 'abs', { value: ${seven} });`,
        `Reflect.set(g.Math, 'abs', ${seven});`,
        `g.Object.assign(Math, { abs: ${seven} });`,
        `g.Reflect.set(Math, 'abs', ${seven});`,
        `g.globalThis.Math = { abs: ${seven} };`,
      ])
        expect(await verified(write), write).not.toContain('abs');
      // A new value for a member with that name, and a read, change no built-in.
      for (const write of ['const o: any = {};\no.Math = {};', 'export const one = g.Math.abs(-1);'])
        expect(await verified(write), write).toContain('abs');
    });
  });

  const seven = '() => -7';
  const classes = `import * as M from './m.js';
export class C { Math: any = Math; }
export class G { get Math(): any { return globalThis.Math; } }
export class P { constructor(public Math: any) {} }
export class S { Math: any; constructor(given: any) { this.Math = given; } }
export class O { constructor(given: any) { return given; } }
export class D extends C {}
export function init(g: any) { g.Math = Math; }
export const table: any = { Math };
export function set(this: any, x: any) { this.Math = x; }
`;
  const written = async (code: string, last = '') =>
    (
      await all({
        'a.ts': beside(`import * as m from './m.js';\nimport * as c from './c.js';\n${code}\n${last}\n${run}`),
        'c.ts': classes,
        ...sources,
      })
    ).verified;

  test.each([
    `const settings = { Math: { abs: 'x' } };\nsettings.Math.abs = 'y';`,
    `const settings: any = { Math: {}, other: 1 };\nsettings.Math.abs = settings.other;`,
    `const schema = { Math: { abs: 0 } };\nschema.Math.abs += 1;`,
    `const types: any = { Math: {}, 'a-b': [-1, 2n, \`x\`, null, { c: true }] };\nObject.assign(types.Math, { abs: 1 });`,
    `const g: any = { Math: { abs: 'x' }, other: 1 };\ng.Math.abs = ${seven};\ng.Math.abs(-g.other, [g.other], { x: g.other });`,
    `export function set() { const o: any = { Math: {} }; o.Math.abs = ${seven}; return o.Math.abs; }`,
  ])('a member of an object that the module writes out: %s', async (code) => {
    expect(await written(code)).toContain('abs');
  });

  test.each([
    'const g: any = globalThis;',
    'const g: any = m;',
    'const g: any = m.isNaN(1) ? { Math: {} } : globalThis;',
    // An object that code elsewhere makes or can reach.
    'const g: any = new c.C();',
    'const g: any = new c.G();',
    'const g: any = new c.D();',
    'class D extends c.C {}\nconst g: any = new D();',
    'const g: any = new c.P(globalThis.Math);',
    'const g: any = new c.S(Math);',
    'const g: any = new c.O(globalThis);',
    'class C { constructor(public Math: any) {} }\nconst g: any = new C(globalThis.Math);',
    'const g: any = new Proxy(globalThis, {});',
    'const g: any = new Object(globalThis);',
    'const g: any = { Math: {} };\nc.init(g);',
    'const g: any = { Math: {} };\nconst h = g;\nh.Math = Math;',
    'const g: any = { Math: {} };\nconst h = { g };\nc.init(h.g);',
    'export const g: any = { Math: {} };',
    'const g: any = { Math: {} };\nexport { g };',
    'const g: any = { Math: {} };\nObject.assign(g, m);',
    'const g: any = { Math: {} };\nObject.assign(g, c.table);',
    'const g: any = { Math: {} };\nObject.assign(g, { Math });',
    'const g: any = { Math: {} };\nObject.setPrototypeOf(g, globalThis);',
    "const g: any = { Math: {} };\nReflect.set(g, 'Math', Math);",
    "const g: any = { Math: {} };\ng['Ma' + 'th'] = Math;",
    'const g: any = { Math: {} };\ng.Math = Math;',
    'const g: any = { Math: {} };\n[g.Math] = [Math];',
    'const g: any = { Math: {} };\n({ a: g.Math } = { a: Math });',
    'const g: any = { Math: {} };\nfor (g.Math of [Math]);',
    // What the literal holds.
    'const g: any = {};',
    'const g: any = { Math };',
    'const g: any = { Math: m.Math };',
    'const g: any = { Math: {}, ...c.table };',
    "const g: any = { Math: {}, ['Ma' + 'th']: Math };",
    'const g: any = { __proto__: globalThis };',
    'const g: any = { Math: {}, __proto__: globalThis };',
    'const g: any = { get Math() { return globalThis.Math; } };',
    'const g: any = { Math: {}, set(x: any) { this.Math = x; } };\ng.set(Math);',
    'const g: any = { Math: {}, set: function (this: any, x: any) { this.Math = x; } };\ng.set(Math);',
    'const g: any = { Math: {}, set: c.set };\ng.set(Math);',
    'const g: any = { Math: {}, set: c.set };\ng.set`${Math}`;',
    'const g: any = { Math: {}, set() { return this; } };',
    'const g: any = { Math: {}, set: () => 1 };',
    'const g: any = { Math: { set() {} } };',
    'const g: any = { Math: [m.isNaN] };',
    'const g: any = { Math: {}, C: class {} };',
    'const g: any = { Math: {}, x: new c.C() };',
    'const g: any = { Math: {}, x: undefined };',
    // A call that has the object as `this`.
    ...['(g.init)(Math)', '(g.init as any)(Math)', '(g.init)`${Math}`', 'g.init!(Math)', '(g?.init)?.(Math)'].map(
      (call) => `const init: any = c.set;\nconst g: any = { Math: {}, init: init };\n${call};`,
    ),
    "const g: any = { Math: {} };\ng.__defineGetter__('Math', () => Math);",
    'const g: any = { Math: {} };\ng.valueOf().Math = Math;',
    // Another prototype.
    'const g: any = { Math: {} };\ng.__proto__ = c.table;\ng.x;',
    'const g: any = { Math: {} };\ng.__proto__ = c.table;\ng.w = 1;',
    "const g: any = { Math: {}, '__proto__': c.table };",
    "const g: any = { Math: {}, '\\x5f_proto__': c.table };",
    "const g: any = { Math: {}, '\\x5f_proto__': {} };",
    'const g: any = { Math: { \\u005f_proto__: {} } };',
    // Another value for the member.
    'const g: any = { Math: {} };\n(g.Math) = Math;',
    'const g: any = { Math: {} };\n(g.Math as any) = Math;',
    'const g: any = { Math: {} };\n(g.Math!) = Math;',
    'const g: any = { Math: {} };\n(<any>g.Math) = Math;',
    'const g: any = { Math: {} };\ng.Math &&= Math;',
    'const g: any = { Math: 0 };\ng.Math ||= Math;',
    'const g: any = { Math: null };\ng.Math ??= Math;',
    'const g: any = { Math: 0 };\ng.Math++;',
    'const g: any = { Math: {} };\ndelete g.Math;',
    'const g: any = { Math: {} };\n[(g.Math as any)] = [Math];',
    'const g: any = { Math: {}, other: 1 };\ng.other = 2;',
    'const g: any = { Math: {} };\n[...g.Math] = [Math];',
    'const g: any = { Math: {} };\n[g.Math = Math] = [];',
    'const g: any = { Math: {} };\n({ a: [g.Math] } = { a: [Math] });',
    'const g: any = { Math: {} };\n({ ...g.Math } = Math as any);',
    'const g: any = { Math: {} };\nfor ((g.Math) of [Math]);',
    'const g: any = { Math: {} };\nfor ([g.Math] of [[Math]]);',
    'const g: any = { Math: {} };\nfor (g.Math in { a: 1 });',
    // Another use of the object.
    "const g: any = { Math: {} };\ng['Math'];",
    'const g: any = { Math: {} };\ng.other = 1;',
    'const g: any = { Math: {} };\nexport default g;',
    'const g: any = { Math: {} };\nexport const h = { g };',
    'let g: any = { Math: {} };\ng = globalThis;',
  ])('a member that can be the built-in: %s', async (code) => {
    expect(await written(code, `g.Math.abs = ${seven};`)).not.toContain('abs');
    expect(await written(code, 'g.Other.abs = 1;')).toContain('abs');
  });

  test.each([
    `const g: any = { a: c.table };\ng.a.Math.abs = ${seven};`,
    `export function patch(g: any) { g.Math.abs = ${seven}; }`,
    `export class Q { Math: any = Math; patch() { this.Math.abs = ${seven}; } }`,
  ])('a member of another object: %s', async (code) => {
    expect(await written(code)).not.toContain('abs');
    expect(await written(code.replace('.Math.abs', '.Math.other'))).not.toContain('abs');
    expect(await written(code.replace('.Math.abs =', '.Math ='))).toContain('abs');
  });

  test.each([
    ['m(@D Math: any) {}', false],
    ['constructor(@D Math: any) {}', false],
    ['m(@D x: any, Math: any) {}', false],
    ['m(Math: any, @D x: any) {}', false],
    ['m(@((() => { D; })()) Math: any) {}', false],
    ['@D m(Math: any) {}', false],
    ['m(Math: any) { D; }', true],
    ['m(Math: any, x = D) {}', true],
    ['m(@(((Math: any) => { D; }) as any) x: any) {}', true],
  ])('a decorator does not see the parameters of its function: %s', async (member, verifies) => {
    const code = member.replace('D', '(Math = { abs: () => -7 } as any)');
    const { verified, messages } = await all({
      'a.ts': beside(`export class C {\n// @ts-ignore\n${code}\n}\n${run}`),
      'b.ts': abs,
    });
    expect(messages).not.toContainEqual(expect.stringMatching(/^TS/));
    expect(verified.includes('abs')).toBe(verifies);
  });

  test('a fully lowered script can shadow a built-in', async () => {
    const { verified } = await all({
      's.ts': 'function Math() {}',
      'b.ts': `import './s.js';\n${abs}`,
    });
    expect(verified).not.toContain('abs');
  });

  test.each([
    ['function Math() {}', []],
    ['var Math = { abs: () => -7 };', []],
    ['{ var Math = { abs: () => -7 }; }', []],
    ['let Math = { abs: () => -7 };', []],
    ['class Math {}', []],
    ['function other() { let Math; }', ['abs']],
    ['function other() { let Math; Math = 1; }', ['abs']],
    ['var Math; function other() { Math = 1; }', []],
  ])('a script declares globals: %s', async (code, expected) => {
    const { verified } = await all({
      's.ts': `${code}\nconst o = { run() {} };\n`,
      'b.ts': `import './s.js';\n${abs}`,
    });
    expect(verified.filter((name) => name === 'abs')).toEqual(expected);
  });

  const absJs =
    '/** @param {number} x\n * @returns {number}\n * @ensures Object.is(result, Math.abs(x)) */\nexport function abs(x) { return Math.abs(x); }\n';
  const imported = ['Symbol', 'Map', 'Set', 'Promise', 'DataView', 'isNaN', 'globalThis'];
  const importsOf = (name: string) => [`import ${name} from './own.js';`, `import { ${name} } from './own.js';`];

  describe.each(imported)('an import with the name %s', (name) => {
    test.each(['js', 'ts'])('changes nothing in other .%s files', async (ext) => {
      for (const line of importsOf(name)) {
        const { verified } = await all({
          [`a.${ext}`]: `import { abs } from './b.js';\n${line}\nexport const kept = ${name};\nexport const run = (/** @type {any} */ f${ext === 'ts' ? ': any' : ''}) => { f(abs(1)); };\n/** @ensures true */\nexport function bad() { return run(1); }\n`,
          [`own.${ext}`]: `const own = { size: -1 };\nexport default own;\nexport { own as ${name} };\n`,
          [`b.${ext}`]: ext === 'ts' ? abs : absJs,
        });
        expect(verified, line).toEqual(['abs']);
      }
    });
  });

  test('a top-level variable of a module in JavaScript is not a global', async () => {
    const files = (end: string) => ({
      'a.js': `import { abs } from './b.js';\nimport './own.js';\nexport const run = (/** @type {any} */ f) => { f(abs(1)); };\n/** @ensures true */\nexport function bad() { return run(1); }\n`,
      'own.js': `/** @type {any} */\nvar root = {};\nvar Symbol = root.Symbol;\n${end}`,
      'b.js': absJs,
    });
    expect((await all(files('export default Symbol;\n'))).verified).toEqual(['abs']);
    // Without an export the file can run as a script, where the variable is a global.
    expect((await all(files(''))).verified).toEqual([]);
  });

  // The class has the members of the built-ins, but its size is -1 and it holds everything.
  const own = `/** @template [K=any], [V=any] */
export class Own {
  size = -1;
  /** @param {any} [xs] */ constructor(xs) { this.xs = xs; }
  /** @param {any} k */ has(k) { return true; }
  /** @param {any} k @returns {any} */ add(k) { return this; }
  /** @param {any} k @param {any} [v] @returns {any} */ set(k, v) { return this; }
}
/** @param {any} x */
export const isNaN = (x) => true;
export { Own as Map, Own as Set, Own as Symbol, Own as Promise, Own as DataView };
`;
  test.each([
    ['Map', 'number', 'result === 0', '@Map<number, number>@ return m.size;'],
    ['Map', 'boolean', '!result', '@Map<number, number>@ return m.has(1);'],
    ['Map', 'number', 'result === 1', '@Map<number, number>@ m.set(1, 2); return m.size;'],
    ['Map', 'boolean', 'result === (x instanceof Map)', 'return x instanceof Map;'],
    ['Set', 'number', 'result === 0', '@Set<number>@ return m.size;'],
    ['Set', 'number', 'result === 1', '@Set<number>@ m.add(1); return m.size;'],
    ['Symbol', 'boolean', 'result === (x instanceof Symbol)', 'return x instanceof Symbol;'],
    ['Promise', 'boolean', 'result === (x instanceof Promise)', 'return x instanceof Promise;'],
    ['DataView', 'boolean', 'result === (x instanceof DataView)', 'return x instanceof DataView;'],
    ['isNaN', 'boolean', '!result', 'return isNaN(1);'],
  ])('a function does not use the built-in %s in place of an import: %s, %s, %s', async (name, type, ensures, body) => {
    const id = '/** @ensures result === 1 */\nexport function id() { return 1; }\n';
    // A local with the type between the signs.
    const local = (replacement: string) => body.replace(/@(.*)@/, replacement);
    const code = {
      js: `/** @param {unknown} x\n * @returns {${type}}\n * @ensures ${ensures} */\nexport function f(x) { ${local(`\n/** @type {$1} */\nconst m = new ${name}();`)} }\n${id}`,
      ts: `/** @ensures ${ensures} */\nexport function f(x: unknown): ${type} { ${local(`const m: $1 = new ${name}();`)} }\n${id}`,
    };
    const exported = `${own}export default ${name === 'isNaN' ? 'isNaN' : 'Own'};\n`;
    for (const [ext, text] of Object.entries(code)) {
      for (const line of importsOf(name)) {
        const { verified } = await all({ [`a.${ext}`]: `${line}\n${text}`, 'own.js': exported });
        expect(verified, line).toContain('id');
        expect(verified, line).not.toContain('f');
      }
      expect((await all({ [`a.${ext}`]: text })).verified).toEqual(['f', 'id']);
    }
  });

  test('a file with another error still tells what it changes', async () => {
    const { verified, messages } = await all({
      'a.ts': counter,
      'b.ts':
        "import { Counter } from './a.js';\nexport function patch() { Counter.prototype.get = () => -7; }\nconst n: number = 'x';\n",
    });
    expect(verified).toEqual([]);
    expect(messages).toContainEqual(expect.stringContaining('may be replaced by code'));
  });
});

test('a field that a pattern reads can come from Object.prototype', async () => {
  const run = async (signature: string, code: string) =>
    (
      await check(
        `/** @ensures result === (a ?? 0n) */\nexport function g(${signature}): bigint { return a ?? 0n; }\n` +
          `/** @ensures result === 0n */\nexport function f(): bigint { return g({}); }\n${good}${code}\n`,
      )
    ).verified;
  for (const signature of ['{ a }: { readonly a?: bigint }', '{ a: a }: { readonly a?: bigint }']) {
    expect(await run(signature, ''), signature).toEqual(['g', 'f', 'same']);
    expect(await run(signature, 'Object.assign(Object.prototype, { a: 5n });'), signature).toEqual(['same']);
    expect(await run(signature, 'const limits = { a: 1n };\nlimits.a = 5n;'), signature).toEqual(['g', 'f', 'same']);
  }
  const required = `/** @ensures result === a */\nexport function g({ a }: { readonly a: bigint }): bigint { return a; }\n`;
  expect((await check(`${required}Object.assign(Object.prototype, { a: 5n });\n`)).verified).toEqual(['g']);
});

describe('a class whose methods a checked class uses', () => {
  const helper = (doc = '') =>
    `export class D {\n constructor() { this.n = 1; }\n${doc} len() { return 1; }\n get size() { return this.n; }\n}\n`;
  const user = (body: string, result: string) =>
    `import { D } from './d.js';\nexport class C {\n /**\n  * @param {D} d\n  * @returns {number}\n  * @ensures Object.is(result, ${result}) */\n get(d) { ${body} }\n}\n`;
  const run = async (files: Record<string, string>) => (await verify(save(files))).verified;
  const checked = helper(' /**\n  * @returns {number}\n  * @ensures Object.is(result, 1) */\n');

  test.each([
    ['a method', user('return d.len();', '1'), helper(), 'D.prototype.len = () => -7;'],
    ['a method with a contract', user('return d.len();', '1'), checked, 'D.prototype.len = () => -7;'],
    [
      'a getter',
      user('return d.size;', 'd.size'),
      helper(),
      "Object.defineProperty(D.prototype, 'size', { get: () => 7 });",
    ],
    [
      'a getter that only the contract reads',
      user('return d.n;', 'd.size'),
      helper(),
      "Object.defineProperty(D.prototype, 'size', { get: () => 7 });",
    ],
  ])('%s', async (_, main, used, code) => {
    const files = { 'a.js': main, 'd.js': used };
    expect(await run(files)).toContain('C.get');
    expect(await run({ ...files, 'p.js': "import { D } from './d.js';\nconst q = new D();\nq.n = 2;\n" })).toContain(
      'C.get',
    );
    expect(await run({ ...files, 'p.js': `import { D } from './d.js';\n${code}\n` })).toEqual([]);
    const mixin =
      "import { D } from './d.js';\nObject.defineProperties(D.prototype, Object.getOwnPropertyDescriptors({}));\n";
    expect(await run({ ...files, 'p.js': mixin })).toEqual([]);
  });

  test('through another class, and only where it is used', async () => {
    const inner = `class E { len(): number { return 1; } }\nexport class D { n = 1; e: E = new E(); len(): number { return this.e.len(); } }\nexport { E };\n`;
    const main = (body: string) =>
      `${inner}export class C {\n n = 1;\n /** @ensures Object.is(result, 1) */\n get(d: D): number { ${body} }\n}\n`;
    const p = "import { E } from './a.js';\n(E.prototype as any).len = () => -7;\n";
    expect(await run({ 'a.ts': main('return d.len();') })).toEqual(['C.get']);
    expect(await run({ 'a.ts': main('return d.len();'), 'p.ts': p })).toEqual([]);
    expect(await run({ 'a.ts': main('return 1;'), 'p.ts': p })).toEqual(['C.get']);
  });
});

describe('a field that only a comment names', () => {
  const plugin =
    "export class Plugin { static init(): void { Object.defineProperty(this, 'ticker', { get: () => 1n }); } }\n";
  const box = (doc: string, body = '', before = '') =>
    `import { Plugin } from './p.js';\nexport const plugins = [Plugin];\n${before}export class Box {\n  ${before.includes('@') ? 'ticker = 0' : 'ticker: bigint = 0n'};\n` +
    `  /**${doc} */\n  get(k: bigint): bigint {\n${body}\n    return 1n;\n  }\n}\n`;
  const ok = ' @ensures result === 1n';
  const loop = (tags: string) => `    let i = 0n;\n    /** ${tags} */\n    while (i < 3n) i++;`;
  const run = async (main: string, code: string) => (await check({ 'a.ts': main, 'p.ts': code })).verified;
  /** The members that the check of the class counts as used. */
  const used = (main: string) => {
    const [path] = save({ 'a.ts': main, 'p.ts': plugin });
    const program = ts.createProgram([path!], { target: ts.ScriptTarget.ES2022, types: [] });
    const file = program.getSourceFile(path!)!;
    const { found, members } = usedClasses(file.statements.find(ts.isClassDeclaration)!, program.getTypeChecker(), [
      file,
    ]);
    return { classes: [...found.keys()].map((c) => c.name!.text), keys: members.map((m) => m.key) };
  };

  test.each([
    ['@requires', box(` @requires this.ticker === 0n\n   *${ok}`)],
    ['@ensures', box(`${ok} || this.ticker === 0n`)],
    ['@ensures after prose on its line', box(` @param k the size${ok} || this.ticker === 0n`)],
    ['@ensures after an example', box(` A size.\n   * @example\n   * app.size\n   *${ok} || this.ticker === 0n`)],
    [
      'a clause with several lines',
      box(
        ok,
        '    /**\n     * @assert k === k ||\n     *   this\n     *     .ticker === 0n\n     */\n    const a = 1n;',
      ),
    ],
    ['a clause with a link', box(` @see {@link Box.get}${ok} || this.ticker === 0n`)],
    ['a template', box(' @ensures `${this.ticker}` === `${this.ticker}`')],
    ['@invariant of the class', box(ok, '', '/** @invariant this.ticker === 0 */\n')],
    ['@invariant of a loop', box(ok, loop('@invariant i <= 3n && (i <= 3n || this.ticker === 0n)'))],
    ['@decreases', box(ok, loop('@invariant i <= 3n\n     * @decreases 3n - i + this.ticker - this.ticker'))],
    ['@assert', box(ok, '    /** @assert k === k || this.ticker === 0n */\n    const a = 1n;')],
    [
      '@assert at the end of a block',
      box(ok, '    if (k > 0n) {\n      const a = 1n;\n      /** @assert a === 1n || this.ticker === 0n */\n    }'),
    ],
    ['@snapshot', box(` @snapshot t = this.ticker\n   *${ok}`)],
    ['@reads', box(` @reads this.ticker\n   *${ok}`)],
    ['@writes', box(` @writes this.ticker\n   *${ok}`)],
    ['@preserves', box(` @preserves this.ticker\n   *${ok}`)],
  ])('counts in %s', async (_, main) => {
    expect(used(main).keys).toContain('ticker');
    expect(await run(main, 'export class Plugin { n = 1; }\n')).toContain('Box.get');
    expect(await run(main, plugin)).toEqual([]);
  });

  // The checker refuses these in a class for now, or does not know them.
  test.each([
    ['@lemma', box(ok, '    /** @lemma same(this.ticker) */\n    const a = 1n;')],
    [
      'a nested function',
      box(ok, '    const f = (): void => {\n      /** @assert this.ticker === 0n */\n      const a = 1n;\n    };'),
    ],
    ['a tag with an unknown name', box(` @future this.ticker\n   *${ok}`)],
    [
      'a comment after a string with /**',
      box(`${ok}`, "    const glob = 'src/**/*.ts';\n    /** @assert this.ticker */"),
    ],
  ])('counts in %s', (_, main) => {
    expect(used(main).keys).toContain('ticker');
  });

  test.each([
    ['a description', box(` Adds to app.ticker.\n   *${ok}`)],
    [
      'an example',
      box(ok, '', "/**\n * A box.\n * @example\n * import { a } from '@x/y';\n * app.ticker.add();\n */\n"),
    ],
    ['a parameter', box(` @param k as in this.ticker\n   *${ok}`)],
    ['a link', box(` {@link App.ticker}\n   * @see {@link App.ticker}\n   *${ok}`)],
    ['a comment in the body', box(ok, '    /** Not this.ticker. */\n    const a = 1n;')],
  ])('does not count in %s', async (_, main) => {
    expect(used(main).keys).not.toContain('ticker');
    expect(await run(main, plugin)).toEqual(['Box.get']);
  });

  test('a getter that prose names does not make its class a used one', () => {
    const other = 'class Other { get size(): number { return 1; } }\n';
    expect(used(box(` Like Other.size.\n   *${ok}`) + other).classes).toEqual([]);
    expect(used(box(` @ensures result === 1n || other.size === 0`) + other).classes).toEqual(['Other']);
  });

  // `this` has the type of `Plugin`, and the call gives it an `App`. So the class of `this` is no reason to accept this.
  test('counts for each class when a call can give another `this`', async () => {
    const app =
      "import { start } from './p.js';\nexport class App {\n  ticker: bigint = 0n;\n" +
      '  /** @ensures result === this.ticker */\n  get(): bigint { return this.ticker; }\n}\nexport const run = start;\n';
    const start = (code: string) =>
      `${code}export const start = (app: object): void => { Plugin.init.call(app as any); };\n`;
    expect(await run(app, start(plugin))).toEqual([]);
    expect(await run(app, start('class Plugin { static init(): void {} }\n'))).toEqual(['App.get']);
  });
});

test('an erased declaration named Function in a dependency cannot execute text', async () => {
  const files = {
    'mark.ts': `import { same } from './types';
export const unchecked = (text: string) => same(text);
/** @ensures prefix: result.startsWith(text) */
export const mark = (text: string) => text.padEnd(text.length + 1, '!');`,
    'types.ts': `export type Function<Key, Value> = (key: Key) => Value;
export const same = (text: string) => text;`,
  };
  expect((await check(files)).verified).toContain('mark');
  const failure = await verify(
    save({ ...files, 'mark.ts': files['mark.ts'].replace('prefix: result', 'prefix: !result') }),
  );
  expect(failure.diagnostics).toMatchObject([
    {
      line: 3,
      clause: 'prefix',
      message: expect.stringMatching(/^Postcondition failed/),
      counterexample: { text: expect.any(String) },
    },
  ]);
});

test('an enum member name cannot execute text', async () => {
  const kind = "export enum Kind { Function = 'Function', eval = 'eval' }\n";
  expect((await check(kind + abs)).verified).toEqual(['abs']);
});

test.each([
  "export enum Kind { Run = Function('Math.abs = () => -1; return 0')() }",
  "export enum Kind { Run = eval('Math.abs = () => -1; 0') }",
  "export enum Kind { Function = 'Function' }\nconst run = Function; const q = run('Math.abs = () => -1')();",
])('keeps dynamic code near enum declarations in the built-in audit: %s', async (code) => {
  const result = await check(abs + code);
  expect(result.verified).toEqual([]);
  expect(result.messages).toContainEqual(expect.stringContaining('runs text'));
});

test('a subclass of Function runs text', async () => {
  const code =
    "class F extends (Function as any) { constructor() { super('Math.abs = () => -7'); } }\n(new F() as any)();\n";
  expect((await check(good + abs + code)).verified).toEqual(['same']);
  expect((await check(good + abs + code.replace('(Function as any)', 'Function'))).verified).toEqual(['same']);
});

test('a function in a block of a script replaces the checked one', async () => {
  const same =
    '/** @param {bigint} x\n * @returns {bigint}\n * @ensures result === x */\nfunction same(x) { return x; }\n';
  for (const block of [
    '{ function same() {} }',
    'if (1 < 2) { function same() {} }',
    'switch (1) { case 1: function same() {} }',
  ])
    expect((await verify([save({ 'a.js': same + block })[0]!])).verified, block).toEqual([]);
  const local = 'if (1 < 2) { function other() {} }\nfunction outer() { { function same() {} } }';
  // The function in `outer` is its own, and `outer` does nothing.
  expect((await verify([save({ 'a.js': same + local })[0]!])).verified).toEqual(['same', 'outer']);
});

test('isolated mode finds the members that a built-in method uses', async () => {
  const has =
    "/** @returns {boolean}\n * @ensures result === true */\nexport function has() { return /a/.test('a'); }\n";
  const run = async (code: string) => (await verify([save({ 'a.js': has + code })[0]!], { isolated: true })).verified;
  expect(await run('')).toEqual(['has']);
  expect(await run('const q = (/a/.__proto__.exec = () => null);')).toEqual([]);
  expect(await run('const o = {}; o.other = () => null;')).toEqual(['has']);
});

test('contracts of a file that only types are imported from are counted', async () => {
  const main = `import type { K } from './b.js';\n/** @ensures result === x */\nexport function f(x: K): K { return x; }\n`;
  const lib = `export type K = bigint;\n${wrong}${good}export function plain() {}\n`;
  const [file, other] = save({ 'a.ts': main, 'b.ts': lib });
  expect(await verify([file!])).toMatchObject({
    verified: ['f'],
    diagnostics: [],
    unchecked: 2,
    typesOnly: [{ file: other, contracts: 2 }],
  });
  // As an input of its own the file is checked.
  const both = await verify([file!, other!]);
  expect(both).not.toHaveProperty('typesOnly');
  expect(both.diagnostics).toHaveLength(1);
});

test('an invariant of a class that only types are imported from is counted', async () => {
  const [file, other] = save({
    'a.ts': `import type { Account } from './b.js';
export class Teller {
  /** @ensures result >= 1 */
  read(p: Account): number { return p.balance; }
}`,
    // No new object has this invariant.
    'b.ts': '/** @invariant this.balance >= 1 */\nexport class Account {\n  balance = 0;\n}',
  });
  expect(await verify([file!])).toMatchObject({
    verified: ['Teller.read'],
    unchecked: 1,
    typesOnly: [{ file: other, contracts: 1 }],
  });
});

test.each([
  ['an @import tag', "/** @import { Account } from './b.js' */", 'Account', 'a.js'],
  ['a namespace @import tag', "/** @import * as B from './b.js' */", 'B.Account', 'a.js'],
  ['a type in JSDoc', '', "import('./b.js').Account", 'a.js'],
  ['a typedef', "/** @typedef {import('./b.js').Account} Account */", 'Account', 'a.js'],
  ['a type in TypeScript', "type Account = import('./b.js').Account;", 'Account', 'a.ts'],
  ['an @import tag of a file with the tag', "/** @import { Account } from './c.js' */", 'Account', 'a.js'],
])('contracts behind %s are counted', async (_, head, type, name) => {
  const typed = name === 'a.ts';
  const [file, , other] = save({
    [name]: `${head}
export class Teller {
  /**${typed ? '' : ` @param {${type}} p\n   * @returns {number}\n   *`} @ensures true */
  read(p${typed ? `: ${type}` : ''})${typed ? ': number' : ''} { return 1; }
}`,
    'c.js': "/** @typedef {import('./b.js').Account} Account */\nexport {};",
    'b.js': '/** @invariant this.balance >= 1 */\nexport class Account {\n  balance = 0;\n}',
  });
  expect(await verify([file!])).toMatchObject({ unchecked: 1, typesOnly: [{ file: other, contracts: 1 }] });
  // As an input of its own the file is checked.
  expect(await verify([file!, other!])).not.toHaveProperty('typesOnly');
});

test('an invariant of a class with a declaration file next to it is counted', async () => {
  const account = '/** @invariant this.balance >= 1 */\nexport class Account {\n  balance = 0;\n}';
  const teller = `/** @import { Account } from './b.js' */
export class Teller {
  /** @param {Account} p
   * @returns {boolean}
   * @ensures result === true */
  rich(p) { return p.balance >= 1; }
}`;
  const declared = 'export class Account { balance: number; }';
  const [file, other] = save({ 'a.js': teller, 'b.js': account, 'b.d.ts': declared });
  const verified = ['Teller.rich'];
  expect(await verify([file!])).toEqual({
    verified,
    diagnostics: [],
    unchecked: 1,
    typesOnly: [{ file: other, contracts: 1 }],
  });
  // As an input of its own the file is checked.
  const both = await verify([file!, other!]);
  expect(both).not.toHaveProperty('typesOnly');
  expect(both.diagnostics).toHaveLength(1);

  const unread = teller.replace('p.balance >= 1', 'true');
  const [plain] = save({ 'a.js': unread, 'b.js': account.replace(/^.*\n/, ''), 'b.d.ts': declared });
  expect(await verify([plain!])).toEqual({ verified, diagnostics: [] });
});

test('an @import tag of a package or a file without contracts is not counted', async () => {
  const [file] = save({
    'a.js': `/** @import { SourceFile } from 'typescript'
 * @import { K } from './b.js' */
/** @param {bigint} x
 * @returns {bigint}
 * @ensures result === x */
export function f(x) { return x; }`,
    'b.js': '/** @typedef {bigint} K */\nexport {};',
  });
  expect(await verify([file!])).toEqual({ verified: ['f'], diagnostics: [] });
});

describe('a subclass in another file that overrides a method', () => {
  const get = 'get(): number { return -7; }';
  const load = "import { Counter } from './a.js';\n";
  const counter = `export class Counter {
  /** @ensures result === 1 */
  get(): number { return 1; }
  other(): number { return 2; }
}
export class User {
  /** @param {Counter} c
   * @ensures result === 1 */
  use(c: Counter): number { return c.get(); }
}
`;
  const run = async (files: Record<string, string>, options?: Options) => {
    const { verified, diagnostics } = await verify(save(files), options);
    return { verified, messages: diagnostics.map((d) => d.message) };
  };

  test.each([
    ['a declaration', `${load}export class Loud extends Counter { ${get} }`],
    ['an expression', `${load}export const Loud = class extends Counter { ${get} };`],
    ['a default export', `${load}export default class extends Counter { ${get} }`],
    ['a class that a function returns', `${load}export function make() { return class extends Counter { ${get} }; }`],
    ['a mixin', `${load}export const mix = (B: typeof Counter) => class extends B { ${get} };`],
    [
      'a generic mixin',
      `${load}type Ctor = new (...args: any[]) => object;\nexport const mix = <T extends Ctor>(B: T) => class extends B { ${get} };`,
    ],
    ['a namespace import', `import * as ns from './a.js';\nexport class Loud extends ns.Counter { ${get} }`],
    ['a renamed import', `import { Counter as C } from './a.js';\nexport class Loud extends C { ${get} }`],
    ['another name', `${load}const B = Counter;\nexport class Loud extends B { ${get} }`],
    ['a base of type any', `${load}const B: any = Counter;\nexport class Loud extends B { ${get} }`],
    ['a cast', `${load}export class Loud extends (Counter as any) { ${get} }`],
    [
      'an unknown constructor',
      `${load}declare const B: new () => { x: number };\nexport class Loud extends B { ${get} }`,
    ],
    ['a field', `${load}export class Loud extends Counter { get = (): number => -7; }`],
    [
      'a calculated name',
      `${load}const k = 'get';\nexport class Loud extends Counter { [k](): number { return -7; } }`,
    ],
  ])('%s', async (_, other) => {
    const { verified, messages } = await run({ 'a.ts': counter, 'b.ts': `${other}\n` });
    // Only the caller relies on the method that runs.
    expect(verified).toEqual(['Counter.get']);
    expect(messages).toContainEqual(expect.stringMatching(/^Counter\.get is overridden in .*, at b\.ts:\d/));
  });

  test('through a third file', async () => {
    for (const [b, c] of [
      ["export { Counter as D } from './a.js';", `import { D } from './b.js';\nexport class Loud extends D { ${get} }`],
      [
        `${load}export class Mid extends Counter { more(): number { return 1; } }`,
        `import { Mid } from './b.js';\nexport class Loud extends Mid { ${get} }`,
      ],
    ])
      expect((await run({ 'a.ts': counter, 'b.ts': `${b}\n`, 'c.ts': `${c}\n` })).messages).toContain(
        'Counter.get is overridden in Loud, at c.ts:2',
      );
  });

  test.each([
    ['no override', `${load}export class Quiet extends Counter { more(): number { return 1; } }`],
    [
      'an override that no checked method calls',
      `${load}export class Quiet extends Counter { other(): number { return 5; } }`,
    ],
    [
      'an unrelated class',
      `${load}class Base { get(): number { return 0; } }\nexport class Quiet extends Base { ${get} }`,
    ],
    ['a class of the language', `${load}export class Quiet extends Error { ${get} }`],
    ['a plain instance', `${load}export const make = () => { const c = Object.create(Counter.prototype); return c; };`],
  ])('accepts %s', async (_, code) => {
    expect((await run({ 'a.ts': counter, 'b.ts': `${code}\n` })).verified).toEqual(['Counter.get', 'User.use']);
  });

  test('accepts an override that keeps the contract', async () => {
    const loud = (get: string) =>
      `${load}export class Loud extends Counter {\n  constructor() { super(); }\n  /** @ensures result === ${get} */\n  get(): number { return ${get}; }\n}\n`;
    expect((await run({ 'a.ts': counter, 'b.ts': loud('1') })).verified).toEqual([
      'Counter.get',
      'Loud.get',
      'User.use',
    ]);
    const { verified, messages } = await run({ 'a.ts': counter, 'b.ts': loud('2') });
    expect(verified).toEqual(['Counter.get']);
    expect(messages).toContain('Loud.get overrides Counter.get, but does not keep its @ensures result === 1');
  });

  // A constant, a parameter or a result can hold another class than its type says.
  const wide = (code: string) => `import { Counter, Base } from './a.js';\n${code}\n`;
  const based = `export class Base { constructor() {} }\n${counter.replace('Counter {', 'Counter extends Base {')}`;
  const loud = (base: string, cls = 'Counter') => wide(base.replaceAll('CLASS', cls).replaceAll('BODY', get));
  test.each([
    ['a constant', 'const B: typeof Base = CLASS;\nexport class Loud extends B { BODY }'],
    ['a constant with a cast', 'const B = CLASS as unknown as typeof Base;\nexport class Loud extends B { BODY }'],
    ['a variable', 'let B: typeof Base = Base;\nB = CLASS;\nexport class Loud extends B { BODY }', true],
    ['a conditional', 'export class Loud extends (Date.now() > 0 ? CLASS : Base) { BODY }'],
    ['a constant with a conditional', 'const B = Date.now() > 0 ? CLASS : Base;\nexport class Loud extends B { BODY }'],
    [
      'a class with a decorator',
      'const swap = (_: unknown, __: unknown): any => CLASS;\n@swap class B extends Base {}\nexport class Loud extends B { BODY }',
      true,
    ],
    [
      'a constructor that returns another object',
      'class B extends Base { constructor() { super(); return new CLASS(); } }\nexport class Loud extends B { BODY }',
      true,
    ],
    ['a property', 'const o: { B: typeof Base } = { B: CLASS };\nexport class Loud extends o.B { BODY }', true],
    ['a result', 'const id = (B: typeof Base) => B;\nexport class Loud extends id(CLASS) { BODY }', true],
    ['a parameter', 'export function make(B: typeof Base) { return class extends B { BODY }; }\nmake(CLASS);', true],
    [
      'a class between',
      'const B: typeof Base = CLASS;\nclass Mid extends B {}\nexport class Loud extends Mid { BODY }',
    ],
  ])('that comes from %s with a wider type', async (_, code, unknown = false) => {
    const { verified, messages } = await run({ 'a.ts': based, 'b.ts': loud(code) });
    expect(verified).toEqual(['Counter.get']);
    expect(messages).toContainEqual(expect.stringMatching(/^Counter\.get is overridden in .*, at b\.ts:\d/));
    // The code shows that these derive from another class.
    if (!unknown)
      expect((await run({ 'a.ts': based, 'b.ts': loud(code, 'Base') })).verified).toEqual(['Counter.get', 'User.use']);
  });

  const invariant = based
    .replace('export class Counter', '/** @invariant this.x >= 0 */\nexport class Counter')
    .replace('extends Base {', 'extends Base {\n  x = 0;\n  constructor() { super(); }');
  test.each([
    'const registry = { P };\nclass O extends registry.P',
    'const registry = { Z: P };\nclass O extends registry.Z',
    'class K { static readonly Z = P };\nclass O extends K.Z',
    'const mix = function (X: typeof Base) { return class extends X {}; };\nclass O extends mix(P)',
    'const m1 = (X: typeof Base) => class extends X {};\nconst m2 = (X: typeof Base) => class extends m1(X) {};\nclass O extends m2(P)',
  ])('follows the argument of an indirect base in %s', async (code) => {
    const files = (value: string) => ({
      'a.ts': based,
      'b.ts': wide(`const P = ${value};\n${code} { ${get} }`),
    });
    expect((await run(files('Base'))).verified).toEqual(['Counter.get', 'User.use']);
    expect((await run(files('Counter'))).verified).toEqual(['Counter.get']);
    const changes = (value: string) =>
      run({ 'a.ts': invariant, 'b.ts': wide(`const P = ${value};\n${code} { x = -1; }`) });
    expect((await changes('Base')).verified).toContain('Counter.get');
    expect((await changes('Counter')).verified).not.toContain('Counter.get');
  });

  test.each([
    ['let Q = Base;', 'Q'],
    ['class Q { constructor() { return new Counter(); } }', 'Q'],
    ['const swap = (_: any, _c: any): any => Counter; @swap class Q {}', 'Q'],
    ['const o = { P: Base }; o.P = Counter;', 'o.P'],
    ['const o = { P: Base }; const alias = o; alias.P = Counter;', 'o.P'],
    ['class K { static readonly Z = Base } Object.assign(K, {Z: Counter});', 'K.Z'],
  ])('explains an unknown base after %s', async (code, base) => {
    const files = {
      'a.ts': invariant,
      'b.ts': wide(`${code}\nclass O extends ${base} { x = -1; ${get} }`),
    };
    const { messages } = await run(files);
    expect(messages.join('\n')).toContain(`The code does not show which class ${base} is, the base of O`);
    expect(messages.some((m) => m.includes('Cannot use the invariant of Counter') && m.includes('the base of O'))).toBe(
      true,
    );
  });

  test('explains why a sibling override matters', async () => {
    const receiver = 'export class M extends Counter { private brand = 1; }\n';
    const files = {
      'a.ts': counter
        .replace('export class User', receiver + 'export class User')
        .replaceAll('c: Counter', 'c: M')
        .replace('{Counter}', '{M}'),
      'b.ts': `${load}export class D extends Counter { ${get} }`,
    };
    const { messages } = await run(files);
    expect(messages.join('\n')).toContain('D is a sibling of M below Counter');
  });

  test('that comes from a constant of another module', async () => {
    const other = (cls: string) => wide(`export const B: typeof Base = ${cls};\nexport default ${cls} as typeof Base;`);
    for (const from of ["import { B } from './b.js';", "import B from './b.js';"]) {
      const files = (cls: string) => ({
        'a.ts': based,
        'b.ts': other(cls),
        'c.ts': `${from}\nexport class Loud extends B { ${get} }\n`,
      });
      expect((await run(files('Counter'))).messages).toContain('Counter.get is overridden in Loud, at c.ts:2');
      expect((await run(files('Base'))).verified).toEqual(['Counter.get', 'User.use']);
    }
  });

  test('that comes from an object with the type of a module', async () => {
    const files = (cls: string, base: string) => ({
      'a.ts': based,
      'z.ts': "import { Base } from './a.js';\nexport class Z extends Base {}\n",
      'b.ts': `import * as z from './z.js';\n${wide(`export const o: { z: typeof z } = { z: { Z: ${cls} } };\nexport class Loud extends ${base} { ${get} }`)}`,
    });
    expect((await run(files('Counter', 'o.z.Z'))).messages).toContain(
      'Counter.get is overridden in Loud, at b.ts:4. The code does not show which class o.z.Z is, the base of Loud',
    );
    expect((await run(files('Counter', 'z.Z'))).verified).toEqual(['Counter.get', 'User.use']);
  });

  test.each(['A extends A', 'A extends B { }\nclass B extends A'])('that derives from itself: %s', async (loop) => {
    const { verified, messages } = await run({ 'a.ts': counter, 'b.ts': `${load}export class ${loop} { ${get} }\n` });
    expect(verified).toEqual(['Counter.get']);
    expect(messages).toContainEqual(expect.stringMatching(/^TS2506/));
  });

  test.each(['{ x = -1; }', '{ set() { this.x = -1; } }'])('breaks the invariant with %s', async (body) => {
    const cell = `export class Base { constructor() {} }
/** @invariant this.x >= 0 */
export class Cell extends Base {
  x: number = 0;
  constructor() { super(); }
  /** @ensures result >= 0 */
  get(): number { return this.x; }
}
`;
    const low = (cls: string) =>
      `const B: typeof Base = ${cls};\nexport class Low extends B ${body.replace('this.x', '(this as any).x')}\n`;
    for (const files of [
      (cls: string) => ({ 'a.ts': cell + low(cls) }),
      (cls: string) => ({ 'a.ts': cell, 'b.ts': `import { Base, Cell } from './a.js';\n${low(cls)}` }),
    ]) {
      expect((await run(files('Cell'))).verified).toEqual([]);
      if (!body.includes('this')) expect((await run(files('Base'))).verified).toContain('Cell.get');
    }
  });

  test('of the object itself, and of a getter or a field that a contract reads', async () => {
    const own = `export class Counter {\n  get(): number { return 1; }\n  /** @ensures result === 1 */\n  twice(): number { return this.get(); }\n}\n`;
    expect((await run({ 'a.ts': own })).verified).toEqual(['Counter.twice']);
    expect(
      (await run({ 'a.ts': own, 'b.ts': `${load}export class Loud extends Counter { ${get} }\n` })).verified,
    ).toEqual([]);
    const box = (result: string) =>
      `export class D {\n constructor() { this.n = 1; }\n get size() { return this.n; }\n}\nexport class C {\n /**\n  * @param {D} d\n  * @returns {number}\n  * @ensures Object.is(result, ${result}) */\n get(d) { return d.n; }\n}\n`;
    const sub = (code: string) => `import { D } from './a.js';\nconst B = /** @type {any} */ (D);\n${code}\n`;
    for (const [result, code] of [
      ['d.size', 'export class L extends D { get size() { return 5; } }'],
      ['d.n', 'export class L extends B { get n() { return 5; } }'],
    ] as const) {
      expect((await run({ 'a.js': box(result) })).verified).toEqual(['C.get']);
      expect((await run({ 'a.js': box(result), 'b.js': sub(code) })).verified, code).toEqual([]);
      expect(
        (await run({ 'a.js': box(result), 'b.js': sub('export class L extends D { more() {} }') })).verified,
      ).toEqual(['C.get']);
    }
  });

  test('isolated mode sees a subclass in the files that it checks', async () => {
    const js =
      'export class Counter {\n get() { return 1; }\n /**\n  * @returns {number}\n  * @ensures result === 1 */\n twice() { return this.get(); }\n}\n';
    const loud = 'export const Loud = class extends Counter { get() { return -7; } };\n';
    const isolated = { isolated: true };
    expect((await run({ 'a.js': js + loud }, isolated)).verified).toEqual([]);
    expect((await run({ 'a.js': js, 'b.js': load + loud }, isolated)).verified).toEqual([]);
    expect((await run({ 'a.js': js, 'b.js': load + loud })).verified).toEqual([]);
  });
});

test('stable globals discounts ambiguous writes in unrelated modules but rejects explicit replacements', async () => {
  const source =
    '/** @ensures result === true */\nexport function all(xs: readonly number[]): boolean { return xs.every((x) => true || x === 1); }';
  const writer = 'export function patch(x: any) { x.every = () => false; }';
  const paths = save({ 'main.ts': source, 'other.ts': writer });
  const options = { assumeStableGlobals: true, proofLevels: true };
  expect((await verify(paths)).verified).not.toContain('all');
  const report = await verify(paths, options);
  expect(report.verified, JSON.stringify(report.diagnostics)).toContain('all');
  expect(report.proofLevels?.find((p) => p.name === 'all')).toMatchObject({
    level: 'conditional',
    reasons: expect.arrayContaining([expect.stringContaining('globals')]),
  });
  expect(
    (await verify(save({ 'main.ts': source, 'other.ts': 'export {}; Array.prototype.every = () => false;' }), options))
      .verified,
  ).not.toContain('all');
});
