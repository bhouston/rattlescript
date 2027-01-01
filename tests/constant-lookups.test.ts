import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import ts from 'typescript';
import { afterAll, expect, test } from 'vitest';
import { compile, verify } from '../packages/core/src/index.js';
import { expectProofPair } from './proof-pair.js';

const root = mkdtempSync(join(tmpdir(), 'verifyscript-lookups-'));
afterAll(() => rmSync(root, { recursive: true, force: true }));
let count = 0;
async function check(text: string, { extension = 'ts', ...options }: { extension?: string; isolated?: boolean } = {}) {
  const path = join(root, `m${++count}.${extension}`);
  writeFileSync(path, text);
  const report = await verify([path], options);
  return { verified: report.verified, messages: report.diagnostics.map((d) => d.message) };
}

const tables = `
const TEN = 10;
const CODES = new Set([TEN, 13]);
const NUMBERS: ReadonlySet<number> = new Set([NaN, 0, 1.5, 1 / 0]);
const WORDS = new Set(['a', 'bc', '']);
const EMPTY = new Set<number>();
const SIZES: Readonly<Record<string, number>> = { small: 1, large: 2 };
const CONFIG = { max: 5, name: 'x', 'a-b': 7, 1: 8, 0x10: 9 };
const FROZEN = Object.freeze({ a: 1, b: 2 });
const FORMATS: Record<number, string> = { 1: 'one', 2: 'two', 33321: 'r8' };
const KEYS: Record<string | number, number> = { 0: 1, 1.5: 2, NaN: 3, '01': 5, '-1': 6, 1e21: 7 };
const OWN: Record<string, number> = { toString: 1, valueOf: 2 };
const FLAGS: Record<string, boolean> = { x: true, y: false };
const ESCAPES = new Map([['&', 'amp'], ['<', 'lt'], ['e', '']]);
const REPEATED = new Map<number, number>([[0, 1], [NaN, 2], [5, 3], [5, 4], [-0, 9]]);
const PRIMES = [2, 3, 5] as const;
const LIST: readonly number[] = [4, NaN, 0];
`;
/** Parameters, result type, precondition, postcondition, body and the arguments of the calls to run in Node.js. */
type Case = [string, string, string, string, string, ...unknown[][]];
const yes: Case[] = [
  ['c: number', 'boolean', '', 'result === (c === 10 || c === 13)', 'return CODES.has(c);', [10], [13], [0]],
  ['c: number', 'boolean', '', 'result === CODES.has(c)', 'return c === 10 || c === 13;', [10], [13], [0]],
  [
    'x: number',
    'boolean',
    '',
    'result === (Number.isNaN(x) || x === 0 || x === 1.5 || x === Infinity)',
    'return NUMBERS.has(x);',
    [NaN],
    [-0],
    [1],
  ],
  ['s: string', 'boolean', '', "result === (s === 'a' || s === 'bc' || s === '')", 'return WORDS.has(s);', [''], ['b']],
  ['x: number', 'boolean', '', '!result', 'return EMPTY.has(x);', [0]],
  [
    's: string',
    'number',
    '',
    "result === (s === 'small' ? 1 : s === 'large' ? 2 : 0)",
    'return Object.hasOwn(SIZES, s) ? SIZES[s] : 0;',
    ['small'],
    ['toString'],
    ['q'],
  ],
  ['s: string', 'number', "s === 'small' || s === 'q'", 'result <= 1', 'return SIZES[s] ?? 0;', ['small'], ['q']],
  ['', 'number', '', 'result === 24', "return CONFIG['a-b'] + CONFIG[1] + CONFIG[16];", []],
  ['', 'number', '', 'result === 3', 'return FROZEN.a + FROZEN.b;', []],
  ['s: string', 'boolean', "s === 'valueOf' || s === 'small'", 'result', 'return s in SIZES;', ['valueOf'], ['small']],
  [
    'k: number',
    'string',
    '',
    "k !== 33321 || result === 'r8'",
    "const f = FORMATS[k]; if (f) { return f; } throw new Error('unknown');",
    [33321],
    [1],
  ],
  [
    'k: number',
    'string | undefined',
    '',
    '(result === undefined) === (k !== 1 && k !== 2 && k !== 33321)',
    'return FORMATS[k];',
    [1],
    [1.5],
  ],
  [
    'x: number',
    'number',
    '',
    'result === (x === 0 ? 1 : x === 1.5 ? 2 : Number.isNaN(x) ? 3 : x === -1 ? 6 : x === 1e21 ? 7 : 0)',
    'return KEYS[x] ?? 0;',
    [-0],
    [1],
    [1.5],
    [NaN],
    [-1],
    [1e21],
  ],
  ['s: string', 'number', "s === 'toString' || s === 'valueOf'", 'result <= 2', 'return OWN[s];', ['toString']],
  [
    's: string',
    'string',
    '',
    "result === (s === '&' ? 'amp' : s === '<' ? 'lt' : s === 'e' ? '' : s)",
    'return ESCAPES.get(s) ?? s;',
    ['&'],
    ['e'],
    ['toString'],
  ],
  ['s: string', 'string', 'ESCAPES.has(s)', 'result.length <= 3', 'return ESCAPES.get(s)!;', ['&'], ['e']],
  [
    'x: number',
    'number',
    '',
    'result === (x === 0 ? 9 : Number.isNaN(x) ? 2 : x === 5 ? 4 : -1)',
    'return REPEATED.get(x) ?? -1;',
    [-0],
    [NaN],
    [5],
    [6],
  ],
  [
    'x: number',
    'boolean',
    '',
    'result === (x === 2 || x === 3 || x === 5)',
    'return (PRIMES as readonly number[]).includes(x);',
    [2],
    [4],
  ],
  [
    'x: number',
    'boolean',
    '',
    'result === (x === 4 || Number.isNaN(x) || x === 0)',
    'return LIST.includes(x);',
    [NaN],
    [-0],
    [1],
  ],
  ['', 'number', '', 'result === 7', 'return LIST[0] + LIST.length;', []],
];
const no: Case[] = [
  ['c: number', 'boolean', '', 'result === (c === 10)', 'return CODES.has(c);', [13]],
  ['x: number', 'boolean', 'Number.isNaN(x)', '!result', 'return NUMBERS.has(x);', [NaN]],
  ['x: number', 'boolean', '', 'result === (Number.isNaN(x) || x === 1.5)', 'return NUMBERS.has(x);', [-0]],
  ['s: string', 'boolean', '', "result === (s === 'a' || s === 'bc')", 'return WORDS.has(s);', ['']],
  ['x: number', 'boolean', '', 'result', 'return EMPTY.has(x);', [0]],
  // An unknown string can name a member of Object.prototype.
  ['s: string', 'number', '', 'result >= 0', 'return SIZES[s] ?? 0;', ['toString']],
  ['s: string', 'number', "s !== 'toString'", 'result >= 0', 'return SIZES[s] ?? 0;', ['constructor']],
  ['s: string', 'number', "s === '__proto__'", 'result === 0', 'return SIZES[s] ?? 0;', ['__proto__']],
  ['s: string', 'number', 's in SIZES', 'result >= 1', 'return SIZES[s];', ['valueOf']],
  ['s: string', 'boolean', '', "result === (s === 'small' || s === 'large')", 'return s in SIZES;', ['toString']],
  ['s: string', 'number', '', 'result <= 2', 'return OWN[s] ?? 0;', ['constructor']],
  ['s: string', 'boolean', '', "result === (s === 'x')", 'if (FLAGS[s]) return true; return false;', ['toString']],
  // TypeScript gives the type number to a missing key.
  ['s: string', 'number', "s === 'q' || s === 'small'", 'result >= 0', 'return SIZES[s] + 0;', ['q']],
  ['s: string', 'number', "s === 'q'", 'true', 'const v = SIZES[s]; return v.toFixed(0).length;', ['q']],
  ['s: string', 'boolean', "s === 'q'", 'result', 'return SIZES[s] !== undefined;', ['q']],
  ['s: string', 'number', 'true', 'result >= 0', 'return ESCAPES.get(s)!.length;', ['q']],
  ['s: string', 'string', '', "s !== 'e' || result === ''", "return ESCAPES.get(s) || 'z';", ['e']],
  // Number keys and string keys.
  ['x: number', 'number', 'x === 1', 'result === 5', 'return KEYS[x] ?? 0;', [1]],
  ['x: number', 'number', 'Object.is(x, -0)', 'result === 0', 'return KEYS[x] ?? 0;', [-0]],
  ['s: string', 'number', "s === '1.50'", 'result === 2', 'return KEYS[s] ?? 0;', ['1.50']],
  ['x: number', 'number', 'x === 5', 'result === 3', 'return REPEATED.get(x) ?? -1;', [5]],
  ['x: number', 'number', 'x === 0', 'result === 1', 'return REPEATED.get(x) ?? -1;', [0]],
  ['x: number', 'boolean', '', 'result === (x === 4 || x === 0)', 'return LIST.includes(x);', [NaN]],
  ['x: number', 'number', '0 <= x && x < 2', 'result >= 0', 'return LIST[x] + 0;', [0.5]],
];
const functions = (cases: Case[]) =>
  cases
    .map(
      ([parameters, type, before, after, body], i) =>
        `/**${before && `\n * @requires ${before}`}\n * @ensures ${after} */\nexport function f${i}(${parameters}): ${type} { ${body} }\n`,
    )
    .join('');
/** Whether the promise holds for a call in Node.js. A call that throws a TypeError breaks it. */
function holds([parameters, , before, after, body]: Case, args: unknown[]) {
  const js = (text: string) => ts.transpile(text, { target: ts.ScriptTarget.ES2022 }).replace(/^"use strict";\s*/, '');
  const name = parameters.split(':')[0]!;
  const condition = (text: string) => js(`(${text || 'true'})`);
  const run = new Function(
    name,
    `${js(tables)} if (!${condition(before).replace(/;\s*$/, '')}) throw new Error('precondition');
    const run = () => { ${js(body)} }; let result; try { result = run(); } catch (e) { if (e instanceof TypeError) return false; throw e; }
    if (typeof result === 'function' || (typeof result === 'object' && result)) return false;
    return ${condition(after)}`,
  );
  return run(...args) as boolean;
}

test('the contracts describe what Node.js does', () => {
  for (const one of yes) for (const args of one.slice(5) as unknown[][]) expect(holds(one, args), one[4]).toBe(true);
  for (const one of no) expect(holds(one, one[5]!), one[4]).toBe(false);
});
test('reads of constant tables are proved', async () => {
  const report = await check(tables + functions(yes));
  expect(report.messages).toEqual([]);
  expect(report.verified).toEqual(yes.map((_, i) => 'f' + i));
}, 60_000);
test('wrong contracts of reads are not proved', async () => {
  expect((await check(tables + functions(no))).verified).toEqual([]);
}, 60_000);

const S = 'const T = new Set([1, 2]);\n';
const O = 'const T: Record<string, number> = { a: 1, b: 2 };\n';
const A = 'const T: number[] = [1, 2];\n';
const inSet =
  '/** @ensures result === (x === 1 || x === 2) */\nexport function f(x: number): boolean { return T.has(x); }';
const inArray = inSet.replace('has', 'includes');
const field =
  "/** @requires k === 'a'\n * @ensures result === 1 */\nexport function f(k: string): number { return T[k]; }";
test.each<[string, string, string]>([
  ['a method that changes it', S, 'export function g() { T.add(3); }'],
  ['a method called by a computed name', S, "const k = 'add';\nexport function g() { (T as any)[k](3); }"],
  ['an alias', S, 'const U = T;'],
  ['an export', S, 'export { T };'],
  ['a renamed export', S, 'export { T as U };'],
  ['a default export', S, 'export default T;'],
  ['a return', S, 'export const g = () => T;'],
  ['an argument', S, 'export function g(use: (x: unknown) => void) { use(T); }'],
  ['a field of an object', S, 'export const o = { T };'],
  ['a callback that gets the table', S, 'export function g() { T.forEach((v, k, all) => all.add(v + 5)); }'],
  ['a borrowed method', S, 'export function g() { Set.prototype.add.call(T, 3); }'],
  ['a replaced method', S, 'export function g() { Set.prototype.has = () => true; }'],
  ['a method of its own', S, 'export function g() { (T as any).has = () => true; }'],
  ['Object.assign', S, 'export function g() { Object.assign(T, { has: () => true }); }'],
  ['a default value that a var does not shadow', S, 'export function g(q = () => T.add(3)) { var T = 1; }'],
  ['a computed name that a parameter does not shadow', S, "export class Q { [(T.add(3), 'a')](T: number) { } }"],
  ['eval', S, "export function g() { eval('T.add(3)'); }"],
  ['a write', O, 'export function g() { T.a = 5; }'],
  ['a write to a computed name', O, 'export function g(k: string) { T[k]++; }'],
  ['delete', O, 'export function g() { delete T.a; }'],
  ['a destructuring write', O, 'export function g() { [T.a] = [5]; }'],
  ['the head of a loop', O, 'export function g() { for (T.a of [5]); }'],
  ['a method that returns it', O, 'export function g() { (T.valueOf() as any).a = 5; }'],
  ['push', A, 'export function g() { T.push(3); }'],
  ['a new length', A, 'export function g() { T.length = 0; }'],
  ['sort', A, 'export function g() { T.sort(); }'],
])('a table is unknown after %s', async (_, table, code) => {
  const read = table === S ? inSet : table === O ? field : inArray;
  expect((await check(`${table}${code}\n${read}`)).verified).not.toContain('f');
});
test.each<[string, string]>([
  [
    'Object.freeze on an exported object',
    'export ' + O.replace('{ a: 1, b: 2 }', 'Object.freeze({ a: 1, b: 2 })') + field,
  ],
  [
    'Object["freeze"] and Object["keys"]',
    'export ' +
      O.replace('{ a: 1, b: 2 }', 'Object["freeze"]({ a: 1, b: 2 })') +
      'export const keys = () => Object["keys"](T);\n' +
      field,
  ],
  [
    'Object.freeze on an array that is passed on',
    'const T: readonly number[] = Object.freeze([1, 2]);\nexport default T;\n' + inArray,
  ],
  [
    'reads in other code',
    `${S}export const all = [...T];\nexport function g() { T.forEach((v) => v); return T.size; }\n${inSet}`,
  ],
  ['a parameter with the same name', `${S}export function g(T: Set<number>) { T.add(3); }\n${inSet}`],
  ['a use as a type', `${S}export type U = typeof T;\n${inSet}`],
])('a table stays known: %s', async (_, text) => {
  expect((await check(text)).verified).toContain('f');
});

test.each<[string, string, RegExp]>([
  ['let', S.replace('const', 'let') + inSet, /value is unknown here|Declare it with const/],
  ['an exported Set', 'export ' + S + inSet, /exported, so code in another file can change it\. Remove the export/],
  ['an exported object', 'export ' + O + field, /Write Object\.freeze\(\.\.\.\) around its value/],
  [
    'a frozen Set, which can still change',
    `export const T = Object.freeze(new Set([1, 2]));\n${inSet}`,
    /unknown here/,
  ],
  ['a spread', `const B = [1];\nconst T = new Set([...B, 2]);\n${inSet}`, /List the elements/],
  ['a modified source array', `const B = [1, 2];\nB.push(3);\nconst T = new Set(B);\n${inSet}`, /List the elements/],
  ['a computed name', `const K = 'c';\n${O.replace('b:', '[K]:')}${field}`, /without a computed name/],
  ['a getter', O.replace('a: 1', 'get a() { return 7; }') + field, /a method or __proto__/],
  ['__proto__', `const T: any = { __proto__: { a: 1 } };\n${field}`, /unknown here/],
  ['a call', `declare function g(): number;\nconst T = new Set([g(), 2]);\n${inSet}`, /The value g\(\) is unknown/],
  [
    'an inexact power',
    `const T = new Set([2 ** 53]);\n${inSet}`,
    /unknown here\. 2 \*\* 53 is unsupported\. A power works only/,
  ],
  ['a class called Set', `class Set<X> { constructor(x: X[]) {} has(x: X) { return true; } }\n${S}${inSet}`, /./],
  ['a write to Object.prototype', `(Object.prototype as any).b = 5;\n${O}${field}`, /./],
  [
    'the table as a value',
    `${S}/** @ensures true */\nexport function f(): number { return T.size; }`,
    /supported reads are has\(value\)/,
  ],
  [
    'more than 256 entries',
    `const T = new Set([${Array.from({ length: 257 }, (_, i) => i).join()}]);\n${inSet}`,
    /It has 257 entries, and the limit is 256/,
  ],
])('rejects %s', async (_, text, message) => {
  const report = await check(text);
  expect(report.verified).not.toContain('f');
  expect(report.messages.join('\n')).toMatch(message);
});

test('a set copied from a private constant array', async () => {
  const source = `const B = [1, 2];\nconst T = new Set(B);\n${inSet}`;
  expect(await check(source)).toEqual({ verified: ['f'], messages: [] });
  expect((await check(source.replace('x === 2', 'x === 3'))).messages).toEqual(['Postcondition failed']);
});

test('a set with 250 entries, such as a list of official codes', async () => {
  const codes = Array.from({ length: 250 }, (_, i) => `'${String(i * 4).padStart(3, '0')}'`);
  const report = await check(`const CODES = new Set([${codes.join()}]);
/** @ensures !result || s.length === 3 */
export function size(s: string): boolean { return CODES.has(s); }
/** @ensures !result || s.length === 2 */
export function wrong(s: string): boolean { return CODES.has(s); }
/** @ensures !(s === '996') || result */
export function last(s: string): boolean { return CODES.has(s); }`);
  expect(report).toEqual({ verified: ['size', 'last'], messages: ['Postcondition failed'] });
});

const spreads = `const A = { x: 1, s: 'a', on: true };
const B = { x: 2 };
const LAST = Object.freeze({ ...A, ...B });
const FIRST = Object.freeze({ ...B, ...A, y: 9 });
const OVER = { ...B, x: 5, z: 7 };
const TWICE = { ...LAST, z: 8 };
`;
test('a constant object can copy the fields of earlier ones, and the last field with a name counts', async () => {
  const reads = ['LAST.x', 'LAST.s', 'FIRST.x', 'FIRST.y', 'OVER.x', 'OVER.z', 'TWICE.x', 'TWICE.on'];
  const values = new Function(`${spreads}return [${reads.join()}];`)() as (string | number | boolean)[];
  const fn = (read: string, value: unknown, i: number) =>
    `/** @ensures result === ${JSON.stringify(value)} */\nexport function f${i}(): ${typeof value} { return ${read}; }\n`;
  const right = await check(spreads + reads.map((read, i) => fn(read, values[i], i)).join(''));
  expect(right).toEqual({ verified: reads.map((_, i) => 'f' + i), messages: [] });
  const wrong = (value: string | number | boolean) =>
    typeof value === 'number' ? value + 1 : typeof value === 'string' ? value + 'b' : !value;
  const report = await check(spreads + reads.map((read, i) => fn(read, wrong(values[i]!), i)).join(''));
  expect(report).toEqual({ verified: [], messages: reads.map(() => 'Postcondition failed') });
});

const isolatedSpread = (tables: string, reads: [read: string, value: unknown][]) => {
  const tags = (value: unknown) =>
    `/** @returns {${typeof value}}\n * @ensures result === ${JSON.stringify(value)} */\n`;
  const functions = reads.map(([read, value], i) => `${tags(value)}export function f${i}() { return ${read}; }\n`);
  const methods = reads.map(([read, value], i) => `${tags(value)}m${i}() { return ${read}; }\n`);
  return check(`${tables}\n${functions.join('')}export class Reader {\n${methods.join('')}}`, {
    extension: 'js',
    isolated: true,
  });
};
test('an isolated function or method reads a constant that is built with spreads', async () => {
  const reads: [string, unknown][] = [
    ['LAST.x', 2],
    ['LAST.s', 'a'],
    ['FIRST.x', 1],
    ['OVER.x', 5],
    ['TWICE.on', true],
    ['TWICE.z', 8],
  ];
  const names = reads.flatMap((_, i) => ['f' + i, 'Reader.m' + i]);
  const right = await isolatedSpread(spreads, reads);
  expect({ ...right, verified: right.verified.toSorted() }).toEqual({ verified: names.toSorted(), messages: [] });
  const wrong = await isolatedSpread(spreads, [
    ['LAST.x', 1],
    ['FIRST.x', 2],
    ['TWICE.on', false],
  ]);
  expect(wrong).toEqual({ verified: [], messages: Array(6).fill('Postcondition failed') });
});

test.each([
  ['an object that is written', 'const A = { x: 1 };\nconst T = Object.freeze({ ...A });\nA.x = 2;', /write to A\.x/],
  [
    'an object that is passed on',
    'const A = { x: 1 };\nObject.assign(A, {});\nconst T = Object.freeze({ ...A });',
    /can change it/,
  ],
  ['an exported object', 'export const A = { x: 1 };\nconst T = Object.freeze({ ...A });', /It is exported/],
  [
    'an object with a getter',
    'const A = { get x() { return 1; } };\nconst T = Object.freeze({ ...A });',
    /A are unknown/,
  ],
  ['a later object', 'const T = Object.freeze({ ...A });\nconst A = { x: 1 };', /earlier constant object/],
  ['a call', 'const g = () => ({ x: 1 });\nconst T = Object.freeze({ ...g() });', /earlier constant object/],
  ['a let', 'let A = { x: 1 };\nconst T = Object.freeze({ ...A });', /Declare it with const/],
  ['an object into one that changes', 'const A = { x: 1 };\nconst T = { ...A };\nT.x = 2;', /write to T\.x/],
])('an isolated check rejects a spread of %s', async (_, tables, message) => {
  const { verified, messages } = await isolatedSpread(tables, [['T.x', 1]]);
  expect(verified).toEqual([]);
  expect(messages.join('\n')).toMatch(message);
  expect(messages.join('\n')).toMatch(/unknown/);
});

test('a field of a constant object can be the default of a parameter', async () => {
  const code = (value: number) => `${spreads}
/** @ensures Object.is(result, x) */
export function pattern({ x = LAST.x }: { x?: number }): number { return x; }
/** @ensures Object.is(result, x) */
export function plain(x: number = TWICE.x): number { return x; }
/** @ensures result === ${value} */
export function f(): number { return pattern({}); }
/** @ensures result === ${value} */
export function g(): number { return plain(); }
/** @ensures result === ${value + 5} */
export function h(): number { return plain(7); }
`;
  expect((await check(code(2))).verified.toSorted()).toEqual(['f', 'g', 'h', 'pattern', 'plain']);
  const wrong = await check(code(1));
  expect(wrong.verified.toSorted()).toEqual(['pattern', 'plain']);
  expect(wrong.messages).toEqual(Array(3).fill('Postcondition failed'));
});

test.each([
  ['a spread of an object that changes', 'const A = { a: 1 };\nconst T = Object.freeze({ ...A });', 'A.a = 2;'],
  ['a spread of a call', 'const g = () => ({ a: 1 });\nconst T = Object.freeze({ ...g() });', ''],
  [
    'a spread of an object with a getter',
    'const A = { get a() { return 1; } };\nconst T = Object.freeze({ ...A });',
    '',
  ],
  ['a spread of a later object', 'const T: { a: number } = Object.freeze({ ...A });\nconst A = { a: 1 };', ''],
  ['a spread into an object that changes', 'const A = { a: 1 };\nconst T = { ...A };', 'T.a = 2;'],
])('rejects %s, also as a default', async (_, code, change) => {
  const { verified, messages } = await check(`${code}
export function change(): void { ${change} }
/** @ensures result === 1 */
export function f(): number { return T.a; }
/** @ensures Object.is(result, a) */
export function g(a: number = T.a): number { return a; }
/** @ensures Object.is(result, a) */
export function h({ a = T.a }: { a?: number }): number { return a; }
`);
  for (const name of ['f', 'g', 'h']) expect(verified).not.toContain(name);
  expect(messages.join('\n')).not.toContain('Postcondition failed');
});

const defaults = "const DEFAULTS = { emptyValue: '-', digits: 3 };\n";
const pattern = 'const { emptyValue = DEFAULTS.emptyValue } = options ?? DEFAULTS;';
const formatter = (ensures: string, statement = pattern) =>
  `/** @ensures ${ensures} */
export function f(options?: { emptyValue?: string; digits?: number } | null): string { ${statement} return emptyValue; }\n`;
const chosen = "result === (options?.emptyValue ?? '-')";
/** The function as Node runs it. */
const inNode = (text: string) =>
  new Function(
    `${ts.transpileModule(text, { compilerOptions: { target: ts.ScriptTarget.ES2022 } }).outputText.replaceAll('export ', '')}; return f;`,
  )() as (options?: { emptyValue?: string } | null) => string;

test('a pattern reads the options that are there or a constant with the defaults', async () => {
  const right = defaults + formatter(chosen);
  expect(await check(right)).toEqual({ verified: ['f'], messages: [] });
  const f = inNode(right);
  expect([f(), f(null), f({}), f({ emptyValue: undefined }), f({ emptyValue: '' }), f({ emptyValue: 'x' })]).toEqual([
    '-',
    '-',
    '-',
    '-',
    '',
    'x',
  ]);
  // An empty string is there, so no default replaces it.
  const falsy = defaults + formatter("result === (options?.emptyValue || '-')");
  expect(await check(falsy)).toEqual({ verified: [], messages: ['Postcondition failed'] });
  // The default of the pattern is for an object without the field, and not for the table.
  const other = formatter(chosen, "const { emptyValue = 'none' } = options ?? DEFAULTS;");
  expect(await check(defaults + other)).toEqual({ verified: [], messages: ['Postcondition failed'] });
  expect([inNode(defaults + other)(), inNode(defaults + other)({})]).toEqual(['-', 'none']);
  const exact = "result === (options == null ? '-' : (options.emptyValue ?? 'none'))";
  expect(await check(defaults + other.replace(chosen, exact))).toEqual({ verified: ['f'], messages: [] });
});

test('a default can be a constant, with NaN and -0 left alone', async () => {
  const code = (value: string, ensures: string) => `const D = { n: 3 };\nconst N = ${value};
/** @ensures ${ensures} */
export function f(o?: { n?: number }): number { const { n: m = N } = o ?? D; return m; }`;
  const exact = 'Object.is(result, o === undefined ? 3 : o.n === undefined ? -1 : o.n)';
  expect(await check(code('-1', exact))).toEqual({ verified: ['f'], messages: [] });
  expect(await check(code('1', exact))).toEqual({ verified: [], messages: ['Postcondition failed'] });
});

test('a null field takes no default', async () => {
  const code = (ensures: string) => `const D = { a: '-' };\n/** @ensures ${ensures} */
export function f(o: { a?: string | null }): string | null { const { a = D.a } = o ?? D; return a; }`;
  expect((await check(code('o.a !== null || result === null'))).verified).toEqual(['f']);
  expect(await check(code('result !== null'))).toEqual({ verified: [], messages: ['Postcondition failed'] });
});

test.each([
  ['a write', "export const g = () => { DEFAULTS.emptyValue = 'x'; };"],
  ['an alias', "export const g = () => { const all = DEFAULTS; all.emptyValue = 'x'; };"],
  ['an alias that ?? chooses', 'export const g = (o?: any) => { const all = o ?? DEFAULTS; return all; };'],
  ['an unknown writer', 'export const g = (use: (o: unknown) => void) => use(DEFAULTS);'],
  ['an unknown writer behind ??', 'export const g = (use: (o: unknown) => void, o?: any) => use(o ?? DEFAULTS);'],
  ['a rest element', 'export const g = (o?: any) => { const { ...rest } = o ?? DEFAULTS; return rest; };'],
  ['the prototype', 'export const g = (o?: any) => { const { __proto__: p } = o ?? DEFAULTS; return p; };'],
  [
    'a default that writes',
    "export const g = (o?: any) => { const { z = (DEFAULTS.emptyValue = 'x') } = o ?? DEFAULTS; return z; };",
  ],
  ['an export', 'export { DEFAULTS };'],
])('defaults are unknown after %s', async (_, code) => {
  const { verified, messages } = await check(defaults + formatter(chosen) + code);
  expect(verified).not.toContain('f');
  expect(messages.join('\n')).toContain('DEFAULTS is a module constant whose contents are unknown here');
});

test('defaults stay known next to other patterns, and next to an array of another file', async () => {
  const code = `${defaults}${formatter(chosen)}export const g = (o?: any) => { const { digits: n } = o ?? DEFAULTS; return n; };`;
  expect((await check(code)).verified).toContain('f');
  const units = 'export const UNITS: number[] = [1];\n';
  const beside = `import { UNITS } from './b.js';\n${defaults.replace('3 }', '3, units: UNITS }')}`;
  const files = (text: string) => checkFiles({ 'a.ts': beside + text, 'b.ts': units });
  expect(await files(formatter(chosen))).toEqual({ verified: ['f'], messages: '' });
  // Another name for the array of the table can change it, so nothing is known of its elements.
  const read = `/** @ensures options !== undefined || result === 1 */
export function f(options?: { units?: number[] }): number { const { units = DEFAULTS.units } = options ?? DEFAULTS; return units.length; }
export const g = () => { DEFAULTS.units.push(2); };`;
  expect((await files(read)).verified).not.toContain('f');
  // The sibling array can change independently of the scalar.
  const inline = await check(defaults.replace('3 }', '3, units: [1] }') + formatter(chosen));
  expect(inline.verified).toEqual(['f']);
});

const withArray = "const D = { units: [1], emptyValue: '-' };\n";
const nullInput = `/** @ensures value !== null || result === (options?.emptyValue ?? '-') */
export function f(value: number | null, options?: { emptyValue?: string }): string {
  const { emptyValue = D.emptyValue } = options ?? D;
  if (value === null) return emptyValue;
  return 'number';
}`;
test('a mutable array beside a scalar default does not invalidate that scalar', async () => {
  const source = withArray + nullInput + 'export const change = () => { const alias = D.units; alias.push(2); };';
  expect((await check(source)).verified).toContain('f');
  const f = inNode(withArray + nullInput) as (value: null, options?: { emptyValue?: string }) => string;
  expect([f(null), f(null, {}), f(null, { emptyValue: 'x' }), f(null, { emptyValue: '' })]).toEqual([
    '-',
    '-',
    'x',
    '',
  ]);
  expect(
    (await check(withArray + nullInput.replace('return emptyValue;', "return emptyValue || '-';"))).messages,
  ).toContain('Postcondition failed');
});

test.each(['const alias = D.units; alias.push(2);', 'use(D.units);'])(
  'a nested array is opaque after %s',
  async (change) => {
    const source =
      withArray +
      `export const change = (use: (xs:number[]) => void) => { ${change} };
/** @ensures result === 1 */
export function f(): number { const units = D.units; return units.length; }`;
    const report = await check(source);
    expect(report.verified).not.toContain('f');
    expect(report.messages.join()).toContain('nested array');
  },
);

test.each([
  ['a let', pattern.replace('const', 'let'), 'Names for the fields of an object must be const'],
  ['a type', pattern.replace('}', '}: { emptyValue?: string }'), 'Omit the type of this pattern'],
  ['a call as a default', "const { emptyValue = String('a') } = options ?? DEFAULTS;", 'Use a literal or a constant'],
  ['a choice of three', pattern.replace('options', 'options ?? options'), 'Expected the name of an object with fields'],
])('rejects %s for a pattern with defaults', async (_, statement, message) => {
  const { verified, messages } = await check(defaults + formatter('true', statement));
  expect(verified).toEqual([]);
  expect(messages.join('\n')).toContain(message);
});

const js = `const T = new Set([1, 2]);
/** @type {Record<string, number>} */
const SIZES = { small: 1 };
/** @param {number} x\n * @returns {boolean}\n * @ensures result === (x === 1 || x === 2) */
export function f(x) { return T.has(x); }
/** @param {string} s\n * @returns {number}\n * @requires Object.hasOwn(SIZES, s)\n * @ensures result === 1 */
export function g(s) { return SIZES[s]; }
export class C {
  /** @param {number} x\n * @returns {boolean}\n * @ensures result === (x === 1 || x === 2) */
  m(x) { return T.has(x); }
}
`;
test.each([{}, { isolated: true }])('JavaScript functions and methods with %o', async (options) => {
  const good = await check(js, { extension: 'js', ...options });
  expect(good).toEqual({ verified: expect.arrayContaining(['f', 'g', 'C.m']), messages: [] });
  const wrong = await check(js.replace('[1, 2]', '[1, 3]').replace('small: 1', 'small: 2'), {
    extension: 'js',
    ...options,
  });
  expect(wrong.verified).toEqual([]);
  const changed = await check(js + 'export function h() { T.add(3); }\n', { extension: 'js', ...options });
  expect(changed.verified).not.toContain('f');
  expect(changed.verified).not.toContain('C.m');
});

/** Check the first of several files in a folder of their own. */
async function checkFiles(files: Record<string, string>, options = {}) {
  const folder = mkdtempSync(join(root, 'files-'));
  writeFileSync(join(folder, 'package.json'), '{"type":"module"}');
  for (const [name, text] of Object.entries(files)) writeFileSync(join(folder, name), text);
  const report = await verify([join(folder, Object.keys(files)[0]!)], options);
  return { verified: report.verified, messages: report.diagnostics.map((d) => d.message).join('\n') };
}
const method = `import { h } from './b.js';
export class C {
  /** @returns {number}\n * @ensures result === 0 */
  m() { return h(); }
}
`;
const helper = `/** @type {Record<string, number>} */
const T = { a: 1 };
/** @returns {number} */
export function h() { return 'b' in T ? 1 : 0; }
`;
const setHelper = `const T = new Set([1]);
export class D {
  /** @returns {number} */
  h() { return T.has(1) ? 0 : 1; }
}
`;
const viaMethod = `import { D } from './b.js';
export class C {
  /** @param {D} d\n * @returns {number}\n * @ensures result === 0 */
  m(d) { return d.h(); }
}
`;
const patch = 'Object.assign(Object.prototype, { b: 7 });\n';
const patchSet = 'Set.prototype.add = function () { return this; };\n';
test('a method reads a table of another file through a helper or a method', async () => {
  for (const options of [{}, { isolated: true }])
    for (const files of [
      { 'a.js': method, 'b.js': helper },
      { 'a.js': viaMethod, 'b.js': setHelper },
      { 'a.js': viaMethod, 'b.js': helper.replace('export function h()', 'export class D { h()') + '}' },
    ])
      expect(await checkFiles(files, options)).toMatchObject({ verified: expect.arrayContaining(['C.m']) });
});
const third = "import './p.js';\n";
test.each<[string, Record<string, string>, object]>([
  ['the file of the class', { 'a.js': method + patch, 'b.js': helper }, {}],
  ['the file of the class, isolated', { 'a.js': method + patch, 'b.js': helper }, { isolated: true }],
  ['the file of the table', { 'a.js': method, 'b.js': helper + patch }, {}],
  ['the file of the table, isolated', { 'a.js': method, 'b.js': helper + patch }, { isolated: true }],
  ['a third file', { 'a.js': third + method, 'b.js': helper, 'p.js': patch }, {}],
  [
    'a third file, for another class',
    {
      'a.js': third + viaMethod,
      'b.js': helper.replace('export function h()', 'export class D { h()') + '}',
      'p.js': patch,
    },
    {},
  ],
  ['the file of the class, for Set', { 'a.js': viaMethod + patchSet, 'b.js': setHelper }, {}],
  ['the file of the class, for Set, isolated', { 'a.js': viaMethod + patchSet, 'b.js': setHelper }, { isolated: true }],
  ['a third file, for Set', { 'a.js': third + viaMethod, 'b.js': setHelper, 'p.js': patchSet }, {}],
])('a method cannot rely on a table if a prototype is patched in %s', async (_, files, options) => {
  const report = await checkFiles(files, options);
  expect(report.verified).toEqual([]);
  expect(report.messages).toMatch(/may be replaced|This may replace/);
});

const absent = `/** @type {Record<string, number>} */
const T = { a: 1 };
/** @returns {number}\n * @ensures result === 0 */
export function f() { return T.b ?? 0; }
`;
test.each([
  "Object.prototype.__defineGetter__('b', () => 7);",
  "Object.prototype['__defineGetter__']('b', () => 7);",
  "Object['assign'](Object['prototype'], { b: 7 });",
  "Reflect.set(Object.prototype, 'b', 7);",
])('a table can inherit a field after %s', async (code) => {
  expect((await checkFiles({ 'a.js': absent + code })).verified).toEqual([]);
  expect((await checkFiles({ 'a.js': third + absent, 'p.js': code })).verified).toEqual([]);
  expect((await checkFiles({ 'a.js': absent + code }, { isolated: true })).verified).toEqual([]);
});
test('a runtime guard reads a table', async () => {
  const path = join(root, 'guard.ts');
  writeFileSync(
    path,
    `${tables}/** @requires Object.hasOwn(SIZES, s) && NUMBERS.has(x) */
export function f(s: string, x: number): number { return SIZES[s]; }`,
  );
  const { outputs, diagnostics } = await compile([path], { checkedExports: true });
  expect(diagnostics).toEqual([]);
  const code = outputs[0]!.javascript.replaceAll(/^import .*$/gm, '').replaceAll('export ', '');
  const f = new Function(`${code}\nreturn f;`)() as (s: string, x: number) => number;
  expect(f('large', NaN)).toBe(2);
  expect(f('small', -0)).toBe(1);
  expect(() => f('toString', 0)).toThrow('f');
  expect(() => f('small', 1)).toThrow('f');
});

test('an imported array leaves other fields known, subject to the same mutation checks', async () => {
  writeFileSync(join(root, 'table.ts'), 'export const TABLE = [{ value: 1 }];');
  const defaults = `import { TABLE } from './table.js';
const defaults = { label: '', table: TABLE };
`;
  const read = `/** @ensures result === '' */
export function getLabel(): string { return defaults.label; }`;
  expect(await check(defaults + read)).toEqual({ verified: ['getLabel'], messages: [] });
  expect((await check(defaults + "export function change() { defaults.label = 'x'; }\n" + read)).verified).toEqual([]);
  for (const key of ["'table'", 'key']) {
    const result = await check(
      defaults +
        `/** @ensures result */
export function present(key: 'table' | 'label'): boolean { return defaults[${key}] !== undefined; }`,
    );
    expect(result.verified).toEqual([]);
    expect(result.messages.join()).toContain('field table is unknown because TABLE is an imported array');
  }
});

test('a call through a key runs the arrow function that the key names (#1929)', async () => {
  const checks = `const LEN = 4;
const T = { DE: (s: string) => s.length === 5, CH: (s: string): boolean => { const n = s.length; return n === LEN; } };`;
  const call = (ensures: string, key = "'DE' | 'CH'", table = checks, LEN = 'other') => `${table}
/** @ensures ${ensures} */
export function f(s: string, k: ${key}, ${LEN}: number): boolean { return T[k](s); }`;
  const exact = "result === (s.length === (k === 'DE' ? 5 : 4))";
  expect(await check(call(exact))).toEqual({ verified: ['f'], messages: [] });
  expect(await check(call(exact, undefined, undefined, 'LEN'))).toEqual({ verified: ['f'], messages: [] });
  expect(await check(call('!result || s.length === 5'))).toEqual({ verified: [], messages: ['Postcondition failed'] });
  // A key of any other name has no function here.
  const frozen = `const T: Record<string, (s: string) => boolean> = Object.freeze({ DE: (s: string) => s.length === 5 });`;
  expect((await check(call('true', 'string', frozen))).messages).toEqual(['k must name a function of T']);
  expect(await check(call("true\n * @requires k === 'DE'", 'string', frozen))).toEqual({
    verified: ['f'],
    messages: [],
  });
  for (const change of [
    'T.DE = () => true;',
    "export function g(k: string, x: any) { (T as any)[k]('DE', x); }",
    "export function g(k: string) { T[k as 'DE']('x'); }",
    'export const alias = T;',
    // The type of a key says nothing if its value comes from a cast.
    "export function g(k: string) { const key = k as 'DE'; (T[key] as any)('a', () => () => true); }",
    "export function g(k: string) { let key: 'DE' = 'DE'; key = k as 'DE'; (T[key] as any)('a', () => () => true); }",
    "export function g(k: string, key: 'DE' = k as 'DE') { (T[key] as any)('a', () => () => true); }",
    "function h(k: 'DE') { (T[k] as any)('a', () => () => true); }\nexport const g = (k: string) => h(k as 'DE');",
    "export function g(key: 'DE' = 'DE') { (T[key] as any)('a', () => () => true); }",
    "export class P { run(key: 'DE' = 'DE') { (T[key] as any)('a', () => () => true); } }",
    "export function g(k: any) { var key: 'DE' = 'DE'; var key: 'DE' = k; (T[key] as any)('a', () => () => true); }",
    "export function g(k: any) { const key: 'DE' = k; const next = key; (T[next] as any)('a', () => () => true); }",
    "export function g(k: any) { const [key]: ['DE'] = k; (T[key] as any)('a', () => () => true); }",
    "export function g(o: any) { const p: { key: 'DE' } = o; (T[p.key] as any)('a', () => () => true); }",
    "export function g(ks: any) { for (const key of ks as 'DE'[]) (T[key] as any)('a', () => () => true); }",
    "export function g(ks: any) { (ks as 'DE'[]).forEach((key) => (T[key] as any)('a', () => () => true)); }",
    `const is = (k: string): k is 'DE' => k !== '';
export function g(k: string) { if (is(k)) (T[k] as any)('a', () => () => true); }`,
  ])
    expect((await check(call('true', undefined, `${checks}\n${change}`))).verified).toEqual([]);
  const known = `/** @ensures true */
export function g(k: 'DE') { let key: 'DE' | 'CH' = k; key = k.length === 0 ? 'CH' : k; T[key]('x'); }`;
  expect((await check(call(exact, undefined, `${checks}\n${known}`))).verified).toContain('f');
  // A function with `this` could change the table.
  const method = checks.replace('(s: string) => s.length === 5', 'function (s: string) { return s.length === 5; }');
  expect((await check(call('true', undefined, method))).verified).toEqual([]);
});

const mimes = `
const raw = { a: 'text/a', b: 'text/b' } as const;
type Mimes = Record<string, string>;
const mimes: Mimes = raw;
`;
test('a wider type on a constant alias preserves the actual keys and values', async () => {
  await expectProofPair({
    source:
      mimes +
      `
/** @ensures target: implies(ext === 'a', result === 'text/a') */
export const mimeOf = (ext: string): string => Object.hasOwn(mimes, ext) ? mimes[ext] ?? '' : '';`,
    name: 'mimeOf',
    property: "implies(ext === 'a', result === 'text/a')",
    replacement: "implies(ext === 'a', result === 'text/b')",
    witness: { ext: '"a"' },
  });
});

test('a wider type cannot exclude inherited keys', async () => {
  const result = await check(
    mimes +
      `
/** @ensures implies(ext === 'a', result === 'text/a') */
export const mimeOf = (ext: string): string => mimes[ext] ?? '';`,
  );
  expect(result.messages.join()).toMatch(/Object\.prototype/);
});

test.each(["mimes.a = 'bad';", "const more = mimes; more.a = 'bad';", 'export const more = mimes;'])(
  'an unsafe alias invalidates the original table and its other names: %s',
  async (use) => {
    const result = await check(
      mimes +
        use +
        `
/** @ensures result === 'text/a' */
export function original(): string { return raw.a; }
/** @ensures result === 'text/a' */
export function alias(): string { return mimes.a!; }`,
    );
    expect(result.verified).toEqual([]);
    expect(result.messages.join()).toMatch(/can change it/);
  },
);

const formats = `const formats = {
  d(count: number): string { return count === 1 ? 'day' : 'days'; },
  h(count: number): string { return count === 1 ? 'hour' : 'hours'; },
};
/** @ensures target: implies(!empty && unit === 'd' && count === 1, result === 'day') */
export function describe(unit: 'd' | 'h', count: number, empty: boolean): string {
  return empty ? '' : formats[unit](count);
}`;

test('a variable key selects a method of a constant object', async () => {
  await expectProofPair({
    source: formats,
    name: 'describe',
    property: "implies(!empty && unit === 'd' && count === 1, result === 'day')",
    replacement: "implies(!empty && unit === 'd' && count === 1, result === 'hour')",
    witness: { unit: '"d"', count: '1', empty: 'false', $result: '"day"' },
  });
});

test.each(['this.h(count)', 'arguments[0]', 'formats.d(count)'])('a table method cannot use %s', async (body) => {
  const report = await check(formats.replace("count === 1 ? 'day' : 'days'", body));
  expect(report.verified).toEqual([]);
  expect(report.messages.join()).toMatch(/unknown|method|cannot call itself/);
});

test('a table method must still be the one the literal created', async () => {
  const report = await check(formats + "\nformats.d = () => 'other';");
  expect(report.verified).toEqual([]);
  expect(report.messages.join()).toContain('can change it');
});

test('a constant object keeps a null field', async () => {
  await expectProofPair({
    source: `interface Metrics { flux: number | null; reason: string }
const unsupported: Metrics = { flux: null, reason: 'unsupported' };
/** @ensures target: supported || result === null */
export function subject(supported: boolean, value: number): number | null {
  return supported ? value : unsupported.flux;
}`,
    property: 'supported || result === null',
    replacement: 'supported || result !== null',
    witness: { supported: 'false' },
  });
});

test('a Set spreads a literal string by code point', async () => {
  await expectProofPair({
    source: `const letters = new Set([...'A🌻', 'x']);
/** @ensures target: result === (s === 'A' || s === '🌻' || s === 'x') */
export function subject(s: string): boolean { return letters.has(s); }`,
    property: "result === (s === 'A' || s === '🌻' || s === 'x')",
    replacement: "s !== '🌻' || !result",
    witness: { s: '"\\ud83c\\udf3b"' },
  });
});

test.each([
  ['const items = ["x"]; const T = new Set([...items]);', /List the elements/],
  ['const T = new Set([..."' + 'A'.repeat(257) + '"]);', /limit is 256/],
  ['const T = new Set([..."abc"]); T.add("d");', /can change it/],
])('refuse unknown or oversized Set contents %s', async (setup, expected) => {
  const result = await check(`${setup}
/** @ensures result */
export function subject(s: string): boolean { return T.has(s); }`);
  expect(result.messages.join(' ')).toMatch(expected);
});
test('a length-only array default leaves the scalar choice intact', async () => {
  await expectProofPair({
    source: `type Options = { sizes?: number[]; separator?: string };
const DEFAULTS: Required<Options> = { sizes: [1, 2], separator: '-' };
/** @ensures target: options === undefined || options.separator === undefined || result === options.separator */
export const subject = (options?: Options): string => {
  const { sizes = DEFAULTS.sizes, separator = DEFAULTS.separator } = options ?? DEFAULTS;
  return sizes.length >= 0 ? separator : '';
};`,
    property: 'options === undefined || options.separator === undefined || result === options.separator',
    replacement: "result === '-'",
    witness: {},
  });
});
test.each([
  `/**
 * @param {'m' | 'h'} key
 * @param {boolean} isFuture
 * @returns {string}
 * @ensures result !== ''
 */
export function subject(key, isFuture) {
  const format = { m: ['ühe minuti', 'üks minut'], h: ['ühe tunni', 'tund aega'] };
  return isFuture ? format[key][0] : format[key][1];
}`,
  `/**
 * @param {int} n
 * @returns {string}
 * @requires 0 <= n && n <= 2
 * @ensures result !== ''
 */
export function subject(n) {
  const words = { m: 'minuutti', numbers: 'nolla_yksi_kaksi'.split('_') };
  return words.numbers[n];
}`,
])('literal rows in a local table %#', async (code) => {
  expect(await check(code, { extension: 'js' })).toEqual({ verified: ['subject'], messages: [] });
  expect((await check(code.replace('!==', '==='), { extension: 'js' })).messages).toContain('Postcondition failed');
});

const initialized = `const tags: Record<string, boolean> = {};
tags['int8'] = true;
tags.object = false;
/** @ensures target: implies(tag === 'int8', result) */
export function subject(tag: string): boolean {
  return Object.hasOwn(tags, tag) ? tags[tag] ?? false : false;
}`;

test('literal writes immediately following an empty table supply its fields', async () => {
  await expectProofPair({
    source: initialized,
    property: "implies(tag === 'int8', result)",
    replacement: "implies(tag === 'int8', !result)",
    witness: { tag: '"int8"' },
  });
});

test('a table filled by assignments still inherits from Object.prototype', async () => {
  const code = initialized
    .replace('const tags: Record<string, boolean>', '/** @type {Record<string, boolean>} */\nconst tags')
    .replace('/** @ensures', '/** @param {string} tag\n * @returns {boolean}\n * @ensures')
    .replace('(tag: string): boolean', '(tag)')
    .replace('Object.hasOwn(tags, tag) ? tags[tag] ?? false : false', 'tags[tag] ?? false');
  const report = await check(code, { extension: 'js' });
  expect(report.messages.join()).toContain('Object.prototype');
});

test.each(["subject('int8');", 'const alias = tags;', "tags['__proto__'] = false;", "tags['int8'] = subject('int8');"])(
  'cannot observe or change a table during initialization through %s',
  async (step) => {
    const report = await check(initialized.replace("tags['int8']", step + "\ntags['int8']"));
    expect(report.verified).toEqual([]);
    expect(report.messages.join()).toMatch(/can change it/);
  },
);

const closing = `
/** @ensures target: implies(open === '[', result === ']') */
export function closing(open: string): string {
  const closes: Record<string, string> = { '[': ']', '(': ')' };
  return Object.hasOwn(closes, open) ? closes[open] ?? '' : '';
}`;
test('local string tables retain their literal values behind an own-key guard', async () => {
  await expectProofPair({
    source: closing,
    name: 'closing',
    property: "implies(open === '[', result === ']')",
    replacement: "implies(open === '[', result === ')')",
    witness: { open: '"["' },
  });
});
test('local string tables can have inherited keys', async () => {
  const unsafe = closing.replace("Object.hasOwn(closes, open) ? closes[open] ?? '' : ''", "closes[open] ?? ''");
  expect((await check(unsafe)).messages.join()).toMatch(/Object\.prototype/);
});
test.each(["closes['['] = ')';", "const copy = closes; copy['['] = ')';", "delete (closes['[']);"])(
  'a local table can change via %s',
  async (change) => {
    expect((await check(closing.replace('return Object', change + ' return Object'))).verified).toEqual([]);
  },
);
