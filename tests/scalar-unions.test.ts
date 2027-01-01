import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import ts from 'typescript';
import { afterAll, expect, test } from 'vitest';
import { compile, verify } from '../packages/core/src/verify.js';

const dir = mkdtempSync(join(tmpdir(), 'verifyscript-scalar-unions-'));
afterAll(() => rmSync(dir, { recursive: true, force: true }));
let count = 0;
function fixture(text: string, ext = 'ts') {
  const file = join(dir, `case${count++}.${ext}`);
  writeFileSync(file, text);
  return file;
}
async function check(text: string, ext?: string) {
  const { verified, diagnostics } = await verify([fixture(text, ext)]);
  return { verified, messages: diagnostics.map((d) => d.message) };
}
const load = async (javascript: string) =>
  (await import(/* @vite-ignore */ 'data:text/javascript,' + encodeURIComponent(javascript))) as Record<
    string,
    (...args: unknown[]) => unknown
  >;
const types = `import type { FiniteNumber, int, uint8 } from '@verifyscript/core';
type Gap = 'auto' | number;
type Size = 'small' | 'large' | 1 | 2;
interface Props { readonly gap: string | number; readonly pad?: Gap | null; readonly size: number }
type Value = { kind: 'n'; value: number } | { kind: 's'; value: string } | { kind: 'none' };
type Entry = { kind: 'n'; value?: number } | { kind: 's'; value?: 'a' | 'b' | null };
/** @requires typeof x === 'string' || x > 0
 * @ensures typeof x !== 'string' || result === 1 */
function positive(x: string | number): number { return typeof x === 'string' ? 1 : x; }
/** @ensures g !== 'auto' || result === 0
 * @ensures g === 'auto' || Object.is(result, g) */
function auto(g: Gap): number { return g === 'auto' ? 0 : g; }
/** @ensures Object.is(result, x) */
function start(x: string | number = 4): string | number { return x; }
/** @ensures x !== undefined || result === 0 */
function maybe(x?: string | number): number { return x === undefined ? 0 : 1; }
function same<T>(x: T): T { return x; }
/** @ensures typeof p.gap !== 'number' || Object.is(result, p.gap)
 * @ensures typeof p.gap === 'number' || Object.is(result, p.size) */
function gapOf(p: Props): number { return typeof p.gap === 'number' ? p.gap : p.size; }
/** @ensures v.kind !== 'n' || Object.is(result, v.value)
 * @ensures v.kind !== 'none' || result === 0 */
function valueOf(v: Value): number {
  switch (v.kind) { case 'n': return v.value; case 's': return v.value.length; default: return 0; }
}
`;
const f = (params: string, result: string, body: string, ensures = 'true') =>
  `${types}/** @ensures ${ensures} */\nexport function f(${params}): ${result} { ${body} }`;

test.each([
  // The two forms of the issue.
  [
    'p: string | number',
    'string',
    "return typeof p === 'string' ? p : 'n';",
    "typeof p === 'string' || result === 'n'",
  ],
  ['p: Props', 'string | number', 'return p.gap;', 'Object.is(result, p.gap)'],
  // Tests of the type and of values.
  ['x: Gap', 'number', "if (x === 'auto') return 0; return x;", "x !== 'auto' || result === 0"],
  [
    'x: string | number',
    'number',
    "if (typeof x === 'string') return 0; return x + 1;",
    "typeof x === 'number' || result === 0",
  ],
  [
    's: Size',
    'number',
    "switch (s) { case 'small': return 1; case 'large': return 2; default: return s; }",
    'result === 1 || result === 2',
  ],
  [
    'g: Gap | bigint',
    'string',
    "switch (typeof g) { case 'bigint': return 'b'; case 'string': return g; default: return 'n'; }",
    "typeof g !== 'string' || result === 'auto'",
  ],
  ['x: string | number, y: number | boolean', 'boolean', 'return x === y;', 'result === (x === y)'],
  // Beside null and undefined.
  ['x?: string | number | null', 'string | number', "return x ?? 'none';", "x != null || result === 'none'"],
  [
    'x: string | number | undefined',
    'string | number',
    'if (x === undefined) return 1; return x!;',
    'x !== undefined || result === 1',
  ],
  // Values with different kinds.
  ['c: boolean', 'string | number', "return c ? 'a' : 1;", "c ? result === 'a' : result === 1"],
  ['c: boolean', 'string | boolean', "return c && 'x';", "result === (c ? 'x' : false)"],
  ['x: string, n: number', 'string | number', 'return x || n;', "x === '' ? Object.is(result, n) : result === x"],
  ['x: string | null', 'string | number', 'return x ?? 2;', 'x === null ? result === 2 : result === x'],
  ['x: string | number', 'string | number', 'return same(x);', 'Object.is(result, x)'],
  ['s: string, n: number', 'boolean', 'return (s || n) === n;', "s !== '' || Number.isNaN(n) || result"],
  [
    'x: unknown',
    'boolean',
    'return !!x;',
    "typeof x === 'symbol' || typeof x === 'function' || (typeof x === 'object' && x !== null) ? result : x != null || !result",
  ],
  // Locals and assignments.
  [
    'c: boolean',
    'number',
    "let v: string | number = 'abc'; if (c) v = 4; if (typeof v === 'number') return v; return v.length;",
    'result === (c ? 4 : 3)',
  ],
  [
    'x: string | number',
    'string | number',
    "x = typeof x === 'string' ? 3 : 'n'; return x;",
    "result === 3 || result === 'n'",
  ],
  [
    'n: bigint',
    'string | number',
    "let v: string | number = 0; for (let i = 0n; i < n; i++) { v = typeof v === 'string' ? 1 : 'a'; } return v;",
    "typeof result === 'string' || typeof result === 'number'",
  ],
  // Callers.
  [
    'x: string | number',
    'number',
    "return positive(typeof x === 'string' ? x : 1);",
    "typeof x !== 'string' || result === 1",
  ],
  ['x: number', 'number', 'return auto(x);', 'Object.is(result, x)'],
  ['', 'number', "return auto('auto');", 'result === 0'],
  ['', 'string | number', 'return start();', 'result === 4'],
  ['', 'string | number', "return start('a');", "result === 'a'"],
  ['', 'number', 'return maybe();', 'result === 0'],
  // Fields.
  ['', 'number', "return gapOf({ gap: '1', size: 2 });", 'result === 2'],
  [
    'p: { readonly gap: number; readonly pad: number; readonly size: number }',
    'number',
    'return gapOf(p);',
    'Object.is(result, p.gap)',
  ],
  [
    '{ gap, pad = 3 }: Props',
    'number',
    "return typeof pad === 'number' && typeof gap === 'string' ? 1 : 0;",
    "typeof gap === 'string' || result === 0",
  ],
  ['p: Props', 'number', 'return p.pad === undefined ? 1 : 2;', 'p.pad !== undefined || result === 1'],
  // A field of a tagged union with a type for each member.
  ['v: Value', 'number', 'return valueOf(v);', "v.kind !== 'none' || result === 0"],
  ['', 'number', "return valueOf({ kind: 'n', value: 3 });", 'result === 3'],
  ['', 'number', "return valueOf({ kind: 'none' });", 'result === 0'],
  // An integer stays one beside a value of another type.
  ['s: string', "number | 'auto'", "return s === '' ? 'auto' : s.length;", "result === 'auto' || result >= 1"],
  ['s: string', 'string | number', 'return s.length || s;', "typeof result === 'string' || result >= 1"],
  [
    'xs: readonly number[], x: number',
    "number | 'none'",
    "const i = xs.indexOf(x); return i < 0 ? 'none' : i;",
    "result === 'none' || result >= 0",
  ],
  [
    's: string',
    'string | number',
    "let v: string | number = 'a'; if (s !== '') v = s.length; return v;",
    "typeof result === 'string' || result >= 1",
  ],
  [
    's: string, t: string',
    'string | number',
    "if (s !== '') return s.length; if (t === '') return 'x'; return t.length;",
    "typeof result === 'string' || result >= 1",
  ],
  // The text of a value whose other types a test has left out.
  [
    'x: string | bigint | null',
    'string',
    "if (typeof x === 'bigint') return 'n'; return `${x}`;",
    "typeof x === 'bigint' || result === (x === null ? 'null' : x)",
  ],
  [
    'x: string | number | null',
    'string',
    "if (typeof x === 'number') return 'n'; let s = 'a'; s += x; return s + String(x);",
    "x !== null || result === 'anullnull'",
  ],
  // A Map with a fallback of another type.
  [
    'm: ReadonlyMap<string, number>',
    "number | 'n'",
    "return m.get('a') ?? 'n';",
    "m.has('a') ? Object.is(result, m.get('a')) : result === 'n'",
  ],
  ['m: ReadonlyMap<string, bigint>', 'bigint | null', "return m.get('a') ?? null;", "m.has('a') || result === null"],
  [
    'm: ReadonlyMap<string, bigint>, u: unknown',
    'unknown',
    "return m.get('a') ?? u;",
    "!m.has('a') || typeof result === 'bigint'",
  ],
  [
    'e: Entry',
    "'a' | 'b' | number",
    'return e.value ?? 0;',
    "e.kind !== 's' || result === 'a' || result === 'b' || result === 0",
  ],
])('verifies f(%s): %s { %s } with %s', async (params, result, body, ensures) => {
  const both = async (contract: string) => check(f(params, result, body, contract));
  expect(await both(ensures)).toMatchObject({ verified: expect.arrayContaining(['f']), messages: [] });
  const wrong = await both(`!(${ensures})`);
  expect(wrong.verified).not.toContain('f');
  expect(wrong.messages).toEqual([expect.stringMatching(/^Postcondition failed/)]);
});

// The proof has to say what JavaScript does with each value.
const inputs = ["''", "'a'", "'0'", "'auto'", '0', '-0', '1', '-7', '0n', '5n', 'true', 'false', 'null', 'undefined'];
const strange = ['NaN', '0.5', 'Infinity'];
// The text of a number or bigint has a test of its own. The solver seldom finds one digit by digit.
const noNumber = (x: string) => !/^-?\d+n?$/.test(x);
const all = 'string | number | bigint | boolean | null | undefined';
const forms: [form: string, result: string, inputs: string[]][] = [
  ["x ? 'yes' : 'no'", 'string', [...inputs, ...strange]],
  ['!x', 'boolean', [...inputs, ...strange]],
  ["x || 'e'", all, [...inputs, ...strange]],
  ["x && 'e'", all, [...inputs, ...strange]],
  ["x ?? 'e'", all, [...inputs, ...strange]],
  ['Boolean(x)', 'boolean', [...inputs, ...strange]],
  ['String(x)', 'string', inputs.filter(noNumber)],
  ['`<${x}>`', 'string', inputs.filter(noNumber)],
  ["x + 'px'", 'string', inputs.filter((x) => noNumber(x) && !/null|undefined/.test(x))],
  ["'px' + x", 'string', inputs.filter((x) => noNumber(x) && !/null|undefined/.test(x))],
];
test.each(forms)('%s gives what JavaScript gives', async (form, result, values) => {
  const type = all
    .split(' | ')
    .filter((kind) => values.includes(kind) || kind === 'string' || kind === 'boolean' || values.includes('0'))
    .join(' | ');
  const source = `export function f(x: ${type}): ${result} { return ${form}; }`;
  const { f: run } = await load(ts.transpile(source, { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.ESNext }));
  const given = await load(`export const values = () => [${values.join()}];`);
  const shown = (value: unknown): string =>
    typeof value === 'string'
      ? JSON.stringify(value)
      : Object.is(value, -0)
        ? '-0'
        : String(value) + (typeof value === 'bigint' ? 'n' : '');
  // Each call is a function of its own, whose result has to be the one of the real run.
  const calls = (given.values!() as (string | number | bigint | boolean | null | undefined)[])
    .map((value, i) => {
      const is = result === all ? `Object.is(result, ${shown(run!(value))})` : `result === ${shown(run!(value))}`;
      return `/** @requires Object.is(x, ${values[i]})\n * @ensures ${is} */
export function right${i}(x: ${type}): ${result} { return ${form}; }
/** @requires Object.is(x, ${values[i]})\n * @ensures !(${is}) */
export function wrong${i}(x: ${type}): ${result} { return ${form}; }`;
    })
    .join('\n');
  const { verified, messages } = await check(calls);
  expect(messages).toEqual(values.map(() => 'Postcondition failed'));
  expect(verified.toSorted()).toEqual(values.map((_, i) => `right${i}`).toSorted());
});

test.each(['number', 'bigint'])('the text of a %s is that of one alone', async (type) => {
  const source = (text: string) => `/** @requires typeof x !== 'number' || Number.isSafeInteger(x)
 * @ensures typeof x !== '${type}' || result === ${text} */
export function f(x: string | ${type}): string { return \`<\${x}>\`; }`;
  expect(await check(source("'<' + String(x) + '>'"))).toEqual({ verified: ['f'], messages: [] });
  expect((await check(source('String(x)'))).verified).toEqual([]);
});

const number = 'Number to string conversion requires a safe integer';
test.each([
  // The result has to have one of the types.
  ['u: unknown', 'string | number', 'return u as string | number;', 'Return type invariant failed: number|string'],
  ['x: number | boolean', 'boolean | 1', 'return x as any;', 'Return type invariant failed: boolean|1'],
  ['u: any', 'Gap', 'return u;', 'Return type invariant failed: number|"auto"'],
  // So does what is written and passed on.
  ['u: any', 'number', 'const v: string | number = u; return 1;', 'Type invariant failed: number|string'],
  ['u: any', 'number', "let v: string | number = 'a'; v = u; return 1;", 'Type invariant failed: number|string'],
  ['x: string | number, u: any', 'number', 'x = u; return 1;', 'Type invariant failed: number|string'],
  ['u: any', 'number', 'return auto(u);', 'Precondition failed calling auto'],
  ['u: any', 'number', 'return maybe(u);', 'Precondition failed calling maybe'],
  ['u: any', 'string | number', 'return start(u);', 'Precondition failed calling start'],
  ['u: any', 'number', 'return gapOf({ gap: u as string | number, size: 1 });', 'Precondition failed calling gapOf'],
  ['x: string | number', 'number', 'return positive(x);', 'Precondition failed calling positive'],
  ['x: string | number', 'string', 'return `${x}`;', number],
  ['x: string | number', 'string', "return x + 'px';", number],
  ['x: string | number | undefined', 'string | number', 'return x!;', 'x can be null or undefined'],
  // Text of a declared type needs a test first, and a wrong type of the text is refuted.
  [
    'x: string | null',
    'string',
    'return `${x}`;',
    'Conversion of string|null to string is unsupported. Compare it with null or undefined first',
  ],
  ['x: string | number | null', 'string', "if (typeof x === 'string') return x; return `${x}`;", number],
  [
    'm: ReadonlyMap<string, bigint>, u: any',
    'bigint',
    "return m.get('a') ?? u;",
    expect.stringContaining('Expected bigint'),
  ],
])('refuses f(%s): %s { %s }', async (params, result, body, message) => {
  const { verified, messages } = await check(f(params, result, body));
  expect(verified).not.toContain('f');
  expect(messages).toEqual([message]);
});

const here = 'A union of different scalar types, such as string | number, is unsupported here';
const test1 = (op: string) =>
  `${op} is unsupported on a value of type unknown or any, or of a union such as string | number`;
test.each([
  ['x: string | number', 'boolean', 'return x < 1;', 'TS2365'],
  ['x: string | number, y: string', 'boolean', 'return x < y;', test1('<')],
  ['x: string | number', 'string', 'return x.toString();', test1('toString()')],
  ['x: string | int', 'number', 'return 0;', 'Use a numeric annotation directly, without aliases or unions'],
  ['p: { a: uint8 | string }', 'number', "return p.a === '' ? 0 : 1;", 'Use a numeric annotation directly'],
  ['x: symbol', 'number', 'return 0;', 'Expected bigint, number, boolean or string'],
  ['x: number | `a${string}`', 'number', 'return 0;', here],
  [
    'x: string | number | undefined = 1',
    'number',
    'return 0;',
    'A union of scalar types with undefined cannot have a default',
  ],
  ['xs: readonly (string | number)[]', 'number', "return typeof xs[0] === 'number' ? 1 : 0;", 'found an array'],
  [
    'm: ReadonlyMap<string, string | number>',
    'number',
    'return m.size;',
    'Map values must be bigint, number, boolean or string',
  ],
  [
    'ps: readonly Props[]',
    'boolean',
    'return ps.length > 0 && ps[0].gap === 1;',
    'A field with different scalar types, such as string | number, of the type unknown or any, or with only null or undefined is unsupported in an array of objects and in a new object',
  ],
  ['', '{ readonly a: string | number }', 'return { a: 1 };', 'Expected a scalar field type'],
  [
    "v: { kind: 'a'; v: uint8 } | { kind: 'b'; v: string }",
    'number',
    "return v.kind === 'a' ? v.v : 0;",
    'In a union, give this field the same scalar type',
  ],
  [
    "v: { kind: 'a'; v: int } | { kind: 'b'; v: string }",
    'number',
    "return v.kind === 'b' ? v.v.length : 0;",
    'In a union, give this field the same scalar type',
  ],
  [
    "v: { kind: 'a'; v: FiniteNumber } | { kind: 'b'; v: string }",
    'number',
    "return v.kind === 'b' ? v.v.length : 0;",
    'In a union, give this field the same scalar type',
  ],
  [
    "v: { kind: 'a'; v: int } | { kind: 'b'; v: string } | { kind: 'c'; v: null }",
    'number',
    "return v.kind === 'b' ? v.v.length : 0;",
    'In a union, give this field the same scalar type',
  ],
  ["v: { kind: 'a' | 1; v: bigint } | { kind: 'b' | 2 }", 'number', 'return 0;', 'A union of object types needs a tag'],
])('rejects f(%s): %s { %s }', async (params, result, body, message) => {
  const { verified, messages } = await check(f(params, result, body));
  expect(verified).not.toContain('f');
  expect(messages.join()).toContain(message);
});

test('an array of objects still has its other fields', async () => {
  const { verified, messages } = await check(
    f('ps: readonly Props[]', 'number', 'return ps.length > 0 ? ps[0].size : 0;', 'ps.length > 0 || result === 0'),
  );
  expect(messages).toEqual([]);
  expect(verified).toContain('f');
});

test('an optional read of an object needs a name for it', async () => {
  const text = (
    body: string,
    ensures: string,
  ) => `interface Item { readonly id: number; readonly box: { readonly size: number } }
/** @ensures ${ensures} */
export function f(items: readonly Item[], id: number): boolean { ${body} }`;
  const box = 'const box = items.find((it) => it.id === id)?.box; return box === undefined;';
  const found = 'items.some((it) => it.id === id)';
  expect(await check(text(box, `result === !${found}`))).toEqual({ verified: ['f'], messages: [] });
  expect(await check(text(box, `result === ${found}`))).toEqual({ verified: [], messages: ['Postcondition failed'] });
  const pattern = 'const { size } = items.find((it) => it.id === id)?.box ?? { size: 1 }; return size === 1;';
  expect((await check(text(pattern, 'true'))).verified).toEqual([]);
});

test('adds a string to a value whose other types a test has left out', async () => {
  const text = (ensures: string) => `/** @ensures ${ensures} */
export function f(x: string | number | null | undefined): string { if (typeof x === 'number') return 'n'; return 'a' + x; }`;
  const right = "(x !== undefined || result === 'aundefined') && (x !== null || result === 'anull')";
  expect(await check(text(`${right} && (typeof x !== 'string' || result === 'a' + x)`))).toEqual({
    verified: ['f'],
    messages: [],
  });
  expect(await check(text("x !== 'q' || result !== 'aq'"))).toEqual({
    verified: [],
    messages: ['Postcondition failed'],
  });
});

test('an invariant keeps the type of a local that a loop assigns', async () => {
  const text = (invariant: string) => `export function f(xs: readonly number[]): number {
  let v: string | number = 0;
  ${invariant}
  for (const x of xs) v = x;
  return v;
}`;
  expect(await check(text("/** @invariant typeof v === 'number' */"))).toEqual({ verified: ['f'], messages: [] });
  expect(await check(text(''))).toEqual({ verified: ['f'], messages: [] });
  for (const wrong of [text('').replace('= 0;', "= 'empty';"), text('').replace('v = x;', "v = x < 0 ? 'bad' : x;")]) {
    const result = await check(
      "/** @ensures typeof result === 'number' */\n" + wrong.replace('): number {', '): string | number {'),
    );
    expect(result).toEqual({ verified: [], messages: [expect.stringContaining('Postcondition failed')] });
  }
});

test('a class method cannot take one', async () => {
  const { messages } = await check(`export class C {
  /** @param {string | number} x\n * @returns {number}\n * @ensures result === 1 */
  m(x: string | number): number { return 1; }
}`);
  expect(messages).toEqual(['Expected a parameter with a supported JSDoc type']);
});

const mode = 'boolean | "class_only"';
/** A class with such a field and the methods, written as the lines of the comment and the code. */
const settings = (methods: [doc: string[], code: string][], type = mode, initial = 'false') =>
  `export class Settings {
/** @type {${type}} */
mode = ${initial};
${methods.map(([doc, code]) => `/**\n${doc.map((line) => ` * ${line}\n`).join('')} */\n${code}`).join('\n')}
}`;
const setter = (body: string, param = mode): [string[], string] => [
  [`@param {${param}} value`, '@returns {void}', '@ensures this.mode === value'],
  `setMode(value) { ${body} }`,
];
async function isolated(text: string) {
  const { verified, diagnostics } = await verify([fixture(text, 'js')], { isolated: true });
  return { verified, diagnostics, messages: diagnostics.map((d) => d.message) };
}

test('a method takes, stores and tests a boolean or a listed string', async () => {
  const returns = (ensures: string) => ['@returns {boolean}', `@ensures ${ensures}`];
  const source = settings([
    setter('this.mode = value;'),
    [[`@returns {${mode}}`, '@ensures result === this.mode'], 'get() { return this.mode; }'],
    [returns('result === (this.mode !== false)'), 'truthy() { return !!this.mode; }'],
    [returns("result === (this.mode === 'class_only')"), "text() { return typeof this.mode === 'string'; }"],
    [returns("result === (this.mode === 'class_only')"), "listed() { return this.mode === 'class_only'; }"],
    [
      returns('result === (this.mode === true)'),
      "only() { if (this.mode !== 'class_only') return this.mode; return false; }",
    ],
  ]);
  const { verified, messages } = await isolated(source);
  expect(messages).toEqual([]);
  expect(verified).toEqual(['setMode', 'get', 'truthy', 'text', 'listed', 'only'].map((name) => 'Settings.' + name));

  // The claims above hold in JavaScript.
  const { Settings } = (await load(source)) as unknown as {
    Settings: new () => Record<string, (value?: unknown) => unknown>;
  };
  for (const value of [true, false, 'class_only']) {
    const object = new Settings();
    object.setMode!(value);
    expect([object.get!(), object.truthy!(), object.text!(), object.listed!(), object.only!()]).toEqual([
      value,
      value !== false,
      value === 'class_only',
      value === 'class_only',
      value === true,
    ]);
  }
});

test.each(['!!value', 'Boolean(value)'])('a setter that stores %s loses the listed string', async (coerced) => {
  const source = settings([setter(`this.mode = ${coerced};`)]);
  const { verified, diagnostics } = await isolated(source);
  expect(verified).toEqual([]);
  expect(diagnostics).toMatchObject([
    {
      message: 'Postcondition failed',
      line: source.split('\n').findIndex((line) => line.includes('@ensures')) + 1,
      counterexample: { value: '"class_only"' },
    },
  ]);
});

test('a TypeScript class can have such a field', async () => {
  const source = (stored: string) => `export class Settings {
  mode: boolean | 'class_only' = false;
  /** @ensures this.mode === value */
  setMode(value: boolean | 'class_only'): void { this.mode = ${stored}; }
}`;
  expect(await check(source('value'))).toEqual({ verified: ['Settings.setMode'], messages: [] });
  const { diagnostics } = await verify([fixture(source('!!value'))]);
  expect(diagnostics).toMatchObject([{ message: 'Postcondition failed', counterexample: { value: '"class_only"' } }]);
});

test('an empty string in such a union is falsy', async () => {
  const claim = (ensures: string) =>
    isolated(
      settings([[['@returns {boolean}', `@ensures ${ensures}`], 'on() { return !!this.mode; }']], 'boolean | ""'),
    );
  expect((await claim('result === (this.mode === true)')).messages).toEqual([]);
  expect((await claim('result === (this.mode !== false)')).messages).toEqual(['Postcondition failed']);
});

test.each([
  // A value outside the union.
  [setter('this.mode = value;', 'string'), /^Type invariant failed: boolean\|"class_only"/],
  [setter("this.mode = 'other';"), /^Type invariant failed: boolean\|"class_only"/],
  [setter('this.mode = null;'), /^Field mode is declared as .* but holds null/],
  [
    [['@param {string} s', '@returns {void}', '@ensures true'], 'pass(s) { this.setMode(s); }'],
    /^Precondition failed calling Settings\.setMode/,
  ],
  [
    [['@param {string} s', `@returns {${mode}}`, '@ensures true'], 'give(s) { return s; }'],
    /boolean\|"class_only"|boolean \| "class_only"/,
  ],
  // A store through another reference can change what a test found.
  [
    [
      ['@param {Settings} other', '@returns {boolean}', '@ensures true'],
      "alias(other) { if (this.mode !== 'class_only') { other.mode = 'class_only'; return this.mode; } return false; }",
    ],
    /can be something other than boolean/,
  ],
  // Operations and unions that have no model.
  [[['@returns {number}', '@ensures true'], 'twice() { return this.mode * 2; }'], /^\* is unsupported on a value/],
  [setter('this.mode = true;', 'boolean | 1'), /^Expected a parameter with a supported JSDoc type/],
  [setter('this.mode = true;', mode + ' | null'), /^Expected a parameter with a supported JSDoc type/],
] as [[string[], string], RegExp][])('it rejects %j', async (method, message) => {
  const good: [string[], string] = [setter('')[0], 'setMode(value) { this.mode = value; }'];
  const own = method[1].startsWith('setMode');
  const { verified, messages } = await isolated(settings(own ? [method] : [good, method]));
  expect(verified).toEqual(own ? [] : ['Settings.setMode']);
  expect(messages).toEqual([expect.stringMatching(message)]);
});

test('a specification tests each type that it uses', async () => {
  const source = (test: string) => `spec function small(x: string | number): boolean
{ return typeof x === 'string' ? x === 'a' : ${test}x < 5; }
spec function one(x: string | number): boolean { return typeof x === 'string' ? false : x === 1; }
function f(x: string | number): string | number
  requires small(x);
  ensures result !== 'b';
{ return x; }
function g(): string | number { return f('a'); }`;
  const good = await check(source("typeof x === 'number' && "), 'vts');
  expect(good).toEqual({ verified: ['small', 'one', 'f', 'g'], messages: [] });
  expect((await check(source(''), 'vts')).messages[0]).toBe('x can be something other than number');
});

test('a refinement in a union is not lost', async () => {
  const refined = fixture(
    `export spec function above(x: number): boolean { return x > 0; }
export type Positive = number where above;`,
    'vts',
  );
  const name = refined.split('/').at(-1);
  const { diagnostics } = await verify([
    fixture(
      `import type { Positive } from './${name}';
export function f(x: Positive | string): number { return 0; }
export function g(x: { readonly p: Positive | string }): boolean { return x.p === 'a'; }`,
      'vts',
    ),
  ]);
  expect(diagnostics.map((d) => d.message)).toEqual(
    Array(2).fill('Use a refinement directly on a parameter, return or local'),
  );
});

test('an alias that refers to itself', async () => {
  const text = (ensures: string) => `type Tree = string | number | readonly Tree[];
/** @ensures ${ensures} */
export function f(leaf: Exclude<Tree, readonly unknown[]>): boolean { return typeof leaf === 'string'; }`;
  expect(await check(text("result === (typeof leaf === 'string')"))).toEqual({ verified: ['f'], messages: [] });
  expect(await check(text('result'))).toEqual({ verified: [], messages: ['Postcondition failed'] });
});

test('JSDoc types', async () => {
  const source = (value: number) => `/** @param {string|number} [x]
 * @returns {string|number}
 * @ensures x !== undefined || result === ${value} */
export function f(x) { return x ?? 1; }
/** @param {'auto'|number} [x=4]
 * @returns {string|number} */
export function g(x = 4) { return x; }
/** @returns {string|number} */
export function h() { return g(); }`;
  expect(await check(source(1), 'js')).toEqual({ verified: ['f', 'g', 'h'], messages: [] });
  expect((await check(source(2), 'js')).messages).toEqual(['Postcondition failed']);
});

test('checked exports test the type of each argument', async () => {
  const { outputs, diagnostics } = await compile(
    [
      fixture(`type Value = { kind: 'n'; value: number } | { kind: 's'; value: string } | { kind: 'none' };
export function gap(x: 'auto' | number | null): number { return x === 'auto' || x === null ? 0 : x; }
export function maybe(x?: string | number): number { return x === undefined ? 0 : 1; }
export function field(p: { readonly gap?: string | 1n }): boolean { return p.gap === 1n; }
export function value(v: Value): number { return v.kind === 'n' ? v.value : 0; }
`),
    ],
    { checkedExports: true },
  );
  expect(diagnostics).toEqual([]);
  const { gap, maybe, field, value } = await load(outputs[0]!.javascript);
  expect([gap!('auto'), gap!(null), gap!(3), gap!(NaN)]).toEqual([0, 0, 3, NaN]);
  for (const x of ['a', undefined, 1n, true, {}]) expect(() => gap!(x)).toThrow('precondition failed');
  expect([maybe!(), maybe!('a')]).toEqual([0, 1]);
  for (const x of [null, false]) expect(() => maybe!(x)).toThrow('precondition failed');
  expect([field!({}), field!({ gap: 1n }), field!({ gap: 'a' })]).toEqual([false, true, false]);
  for (const x of [2n, null, 1]) expect(() => field!({ gap: x })).toThrow('precondition failed');
  expect([value!({ kind: 'n', value: 2 }), value!({ kind: 's', value: 'a' }), value!({ kind: 'none' })]).toEqual([
    2, 0, 0,
  ]);
  for (const v of [
    { kind: 'n', value: 'a' },
    { kind: 's', value: 2 },
  ])
    expect(() => value!(v)).toThrow();
});

test('proves that every type is handled', async () => {
  const text = (rest: string) => `function no(x: never): never { throw new Error(String(x)); }
export function f(x: string | number): number { if (typeof x === 'number') return 1; ${rest} }`;
  expect(await check(text("if (typeof x === 'string') return 2; return no(x);"))).toEqual({
    verified: ['f'],
    messages: [],
  });
  expect(await check(text('return no(x as never);'))).toEqual({
    verified: [],
    messages: ['Type invariant failed: never'],
  });
});

test('a pattern in the body names a field that has a type per member', async () => {
  const text = (result: string) => `${types}
/** @ensures ${result} */
export function f(v: Value): number { if (v.kind === 'none') return 0; const { kind, value } = v; return kind === 'n' ? value : value.length; }`;
  expect(await check(text("v.kind !== 'n' || Object.is(result, v.value)"))).toMatchObject({ messages: [] });
  expect((await check(text("v.kind !== 's' || result === 0"))).messages).toEqual(['Postcondition failed']);
});

test('the types of an overload are proved from the contract of the implementation', async () => {
  const text = (ensures: string, body: string) => `
export function f(x: number): number;
export function f(x: string): string;
/** @ensures ${ensures} */
export function f(x: string | number): string | number { ${body} }
export function g(): number { return f(3); }`;
  expect(await check(text("(typeof result === 'number') === (typeof x === 'number')", 'return x;'))).toEqual({
    verified: ['f', 'g'],
    messages: [],
  });
  expect(await check(text('true', "return typeof x === 'number' ? 'a' : 1;"))).toEqual({
    verified: ['f'],
    messages: ['The implementation of f can return a value that the overload excludes. Exclude it in a postcondition'],
  });
});

const classes = `export class Box { gap: string | number = 1; size = 2; readonly pad?: 'auto' | number | null; }
interface Has { readonly gap: string | number; readonly size: number }
/** @ensures typeof b.gap === 'number' || Object.is(result, b.size)
 * @ensures typeof b.gap !== 'number' || Object.is(result, b.gap) */
export function gapOf(b: Has): number { return typeof b.gap === 'number' ? b.gap : b.size; }
export class N { readonly kind = 'n'; value: number; constructor(v: number) { this.value = v; } }
export class S { readonly kind = 's'; value: string; constructor(v: string) { this.value = v; } }
/** @ensures v.kind !== 'n' || Object.is(result, v.value) */
export function valueOf(v: N | S): number { return v.kind === 'n' ? v.value : v.value.length; }
interface Item { readonly id: number; readonly gap: string | number; readonly size: number; readonly name?: string; readonly none: null }
`;
const find = 'items.find((it) => it.id === id)';
const found = 'items.some((it) => it.id === id)';
test.each([
  // A field of a class, read directly and through an interface.
  [
    'b: Box',
    'number',
    'return gapOf(b);',
    "typeof b.gap === 'number' || Object.is(result, b.size)",
    'result === b.size',
  ],
  ['b: Box', 'boolean', 'return b.pad === null;', "typeof b.pad !== 'number' || !result", 'b.pad !== null || !result'],
  // A union of classes with a type per member, and one of them as the argument.
  ['v: N | S', 'number', 'return valueOf(v);', "v.kind !== 'n' || Object.is(result, v.value)", "v.kind === 'n'"],
  ['n: N', 'number', 'return valueOf(n);', 'Object.is(result, n.value)', 'result === n.value'],
  // An array of objects keeps its other fields in find, filter and slice.
  [
    'items: readonly Item[], id: number',
    'number | "none"',
    `return ${find}?.size ?? 'none';`,
    `${found} || result === 'none'`,
    "result !== 'none'",
  ],
  [
    'items: readonly Item[], id: number',
    'string | number | undefined',
    `return ${find}?.size;`,
    `${found} || result === undefined`,
    'result !== undefined',
  ],
  [
    'items: readonly Item[], id: number',
    'number',
    `const size = ${find}?.size; return size === undefined ? 0 : size;`,
    `${found} || result === 0`,
    'result !== 0',
  ],
  [
    'items: readonly Item[], id: number',
    'string | number | null',
    `const hit = ${find}; return hit ? (hit.name ?? hit.size) : null;`,
    `${found} || result === null`,
    'result !== null',
  ],
  [
    'items: readonly Item[]',
    'number',
    'const big = items.filter((it) => it.size > 1); return big.length;',
    'result <= items.length',
    'result === items.length',
  ],
  [
    'items: readonly Item[]',
    "number | 'none'",
    "const rest = items.slice(1); return rest.length > 0 ? rest[0].size : 'none';",
    'items.length < 2 || Object.is(result, items[1].size)',
    "result !== 'none'",
  ],
])('with classes and elements: f(%s): %s { %s }', async (params, result, body, good, bad) => {
  const text = (ensures: string) =>
    `${classes}/** @ensures ${ensures} */\nexport function f(${params}): ${result} { ${body} }`;
  expect(await check(text(good))).toEqual({ verified: ['gapOf', 'valueOf', 'f'], messages: [] });
  expect(await check(text(bad))).toEqual({ verified: ['gapOf', 'valueOf'], messages: ['Postcondition failed'] });
});

const element =
  'A field with different scalar types, such as string | number, of the type unknown or any, or with only null or undefined is unsupported in an array of objects and in a new object';
test('a returned or compared element has no value for a field with different types', async () => {
  const functions = `${classes}
/** @ensures result === undefined || result.size > 1 */
export function big(items: readonly Item[]): Item | undefined { return items.find((it) => it.size > 1); }
/** @ensures result.length <= items.length */
export function rest(items: readonly Item[]): readonly Item[] { return items.slice(1); }
/** @ensures !result || Object.is(items[0].size, items[1].size) */
export function same(items: readonly Item[]): boolean { return items.length > 1 && items[0] === items[1]; }
`;
  const verified = ['gapOf', 'valueOf', 'big', 'rest', 'same'];
  expect(await check(functions)).toEqual({ verified, messages: [] });
  for (const [ensures, body] of [
    ['true', 'const hit = big(items); return hit !== undefined && hit.gap === 1;'],
    ['true', 'const hit = big(items); if (!hit) return false; const { gap } = hit; return gap === 1;'],
    ['true', 'const all = rest(items); return all.some((it) => it.gap === 1);'],
    ['!result || items[0].gap === items[1].gap', 'return items.length > 1 && items[0] === items[1];'],
  ])
    expect(
      await check(
        `${functions}/** @ensures ${ensures} */\nexport function f(items: readonly Item[]): boolean { ${body} }`,
      ),
      body,
    ).toEqual({ verified, messages: [element] });
  const only = 'type Gap = { readonly gap: number | string };\n';
  expect(await check(`${only}export function f(): Gap | undefined { return undefined; }`)).toEqual({
    verified: [],
    messages: [element],
  });
});
test.each([
  [`return ${find}?.gap === 1;`, element],
  ['return items.some((it) => it.gap === 1);', element],
  ['const big = items.filter((it) => it.size > 1); return big.length > 0 && big[0].gap === 1;', element],
  [`const gap = ${find}?.gap; return gap === 1;`, element],
  [`return items.length > 0 && items[0].none === null;`, element],
  [`const hit = ${find}; return hit ? gapOf(hit) > 0 : false;`, 'The type of the argument needs a field gap'],
])('an element has no value for a field with different types: %s', async (body, message) => {
  const { verified, messages } = await check(
    `${classes}export function f(items: readonly Item[], id: number): boolean { ${body} }`,
  );
  expect(verified).toEqual(['gapOf', 'valueOf']);
  expect(messages).toEqual([expect.stringContaining(message)]);
});

// A field with only null or undefined, or with one of several types, in the other forms of a record.
const nested = `import type { int } from '@verifyscript/core';
type P = { x: null; y?: undefined; u: string | number; n: number };
type Keys = { [key: string]: null };
type Item = { id: number; size: number };
/** @ensures p === null || result */
function isNull(p: { x: null } | null): boolean { return p === null || p.x === null; }
/** @ensures result === p.v.length */
function long(p: { v: string }): int { return p.v.length; }
/** @ensures result === undefined || result.size > 1 */
function big(items: readonly Item[]): Item | undefined { return items.find((it) => it.size > 1); }
`;
test.each([
  // A record that can be missing.
  ['p: P | null', 'boolean', 'return p === null || p.x === null;', 'result'],
  ['p?: P', 'null | number | undefined', 'return p?.x;', 'p === undefined ? result === undefined : result === null'],
  ['p?: P', 'boolean', 'return p?.y === undefined;', 'result'],
  ['p: P | null', 'string | number', "return p?.u ?? 'none';", "p !== null || result === 'none'"],
  ['p: P | null', 'number | undefined', 'const n = p?.n; return n;', 'p !== null || result === undefined'],
  ['p: P', 'boolean', 'return isNull(p) && isNull({ x: null });', 'result'],
  // The key of an index signature.
  ['m: Keys', 'boolean', 'return m.a === null;', 'm.a === null ? result : m.a === undefined && !result'],
  ['m: { [key: string]: null; x: null }', 'boolean', 'return isNull(m);', 'result'],
  [
    'm: Record<string, string | number>',
    'string | number',
    "return m.a ?? 'none';",
    "m.a !== undefined || result === 'none'",
  ],
  [
    'm: Record<string, string | number>',
    'number',
    "return typeof m.a === 'string' ? long({ v: m.a }) : -1;",
    "typeof m.a === 'string' ? result >= 0 : result === -1",
  ],
  // An element that a function returns.
  [
    'items: readonly Item[]',
    'number',
    'const hit = big(items); const size = hit?.size; return size === undefined ? 0 : size;',
    'result === 0 || result > 1',
  ],
  // An argument with a member of a union.
  [
    "t: { k: 'a'; v: string } | { k: 'b'; v: number } | { k: 'c'; v?: undefined }",
    'number',
    "return t.k === 'a' ? long(t) : 0;",
    "t.k !== 'a' || result === t.v.length",
  ],
])('in records that can be missing and other forms: f(%s): %s { %s }', async (params, result, body, ensures) => {
  const text = (given: string) =>
    `${nested}/** @ensures ${given} */\nexport function f(${params}): ${result} { ${body} }`;
  const verified = ['isNull', 'long', 'big'];
  expect(await check(text(ensures))).toEqual({ verified: [...verified, 'f'], messages: [] });
  expect(await check(text(`!(${ensures})`))).toEqual({ verified, messages: ['Postcondition failed'] });
});

test.each([
  ['p: P | null', 'return p!.x === null;', 'p can be null'],
  ['p?: P', 'const n = p?.n; return n! > 0;', 'n can be undefined'],
  // A key that is missing is not proved to be there.
  ['m: Keys', 'return isNull({ x: m.x });', 'm.x can be something other than null'],
  ['m: Record<string, string>', 'return long({ v: m.v }) > 0;', 'm.v can be undefined'],
  [
    'm: { [key: string]: any; v: any }',
    'return long(m) > 0;',
    'The type of v is any, which TypeScript accepts for every other type',
  ],
  [
    'p: { x: null; d: Date }',
    'return +p.d > 0;',
    'Date is supported only in parameters and results of top-level functions',
  ],
])('refuses f(%s) { %s } in these forms', async (params, body, message) => {
  const { verified, messages } = await check(`${nested}export function f(${params}): boolean { ${body} }`);
  expect(verified).not.toContain('f');
  expect(messages).toEqual([expect.stringContaining(message)]);
});

test('a cast in a literal invalidates the parameter of long and its caller', async () => {
  const { verified, messages } = await check(`${nested}export function f(m: Record<string, string | number>): boolean {
    return long({ v: m.v as string }) > 0;
  }`);
  expect(verified).not.toContain('long');
  expect(verified).not.toContain('f');
  expect(messages).toEqual([
    expect.stringContaining('The cast to string picks a part of a union without a test'),
    'Unverified callee long',
  ]);
});

test('a value of the type any in a literal invalidates the parameter of long and its caller', async () => {
  const { verified, messages } = await check(
    `${nested}export function f(m: Record<string, any>): boolean { return long({ v: m.v }) > 0; }`,
  );
  expect(verified).not.toContain('long');
  expect(verified).not.toContain('f');
  expect(messages[0]).toContain('The value comes from elements of the type any in m.v');
});

test('checked exports test these forms', async () => {
  const { outputs, diagnostics } = await compile(
    [
      fixture(`export function p(p: { x: null; y?: undefined } | null): boolean { return p === null || p.x === null; }
export function k(m: { [key: string]: null }): boolean { return m.a === null; }`),
    ],
    { checkedExports: true },
  );
  expect(diagnostics).toEqual([]);
  const { p, k } = await load(outputs[0]!.javascript);
  expect([p!(null), p!({ x: null }), k!({ a: null }), k!({})]).toEqual([true, true, true, false]);
  for (const x of [undefined, {}, { x: 1 }, { x: null, y: null }]) expect(() => p!(x)).toThrow();
  for (const m of [{ a: 1 }, null]) expect(() => k!(m)).toThrow();
});

test('text of a scalar union names the types the overload allows', async () => {
  const source = (body: string) => `function get(x: true): string | number;
function get(x: boolean): string | number | null;
/** @ensures ${body === 'null' ? 'result === null' : "result === 'ok'"} */
function get(x: boolean): string | number | null { return ${body}; }
export function f(): string { return \`\${get(true)}\`; }`;
  const bad = await check(source('null'));
  expect(bad.verified).not.toContain('f');
  expect(bad.messages).toEqual(['Conversion to string requires a value of type string | number']);
  expect((await check(source("'ok'"))).verified).toContain('f');
});

test('PropertyKey accepts a symbol and guards the whole union', async () => {
  const source = `/** @ensures result === (typeof key === 'symbol') */
export function isSymbol(key: PropertyKey): boolean { return typeof key !== 'number' && typeof key !== 'string'; }
/** @ensures result === (typeof key === 'symbol') */
export function fromPair(key: string | symbol): boolean { return isSymbol(key); }
/** @ensures Object.is(result, key) */
export function identity(key: PropertyKey): PropertyKey { return key; }`;
  expect(await check(source)).toEqual({ verified: ['isSymbol', 'fromPair', 'identity'], messages: [] });
  expect((await check(source.replace("typeof key !== 'number' && ", ''))).messages).toContain('Postcondition failed');
  const report = await compile([fixture(source)], { checkedExports: true });
  expect(report.diagnostics).toEqual([]);
  const js = await load(report.outputs[0]!.javascript);
  const key = Symbol('id');
  expect(js.identity!(key)).toBe(key);
  expect(js.isSymbol!(key)).toBe(true);
  expect(js.isSymbol!('id')).toBe(false);
  expect(js.isSymbol!(1)).toBe(false);
  for (const value of [{}, null, undefined, true, 0n]) expect(() => js.isSymbol!(value)).toThrow();
});

test('a symbol can be distinct from another and a union containing a unique symbol is refused', async () => {
  const source = `/** @ensures typeof a !== 'symbol' || typeof b !== 'symbol' || result */
export function equal(a: PropertyKey, b: PropertyKey): boolean { return a === b; }`;
  expect((await check(source)).messages).toEqual(['Postcondition failed']);
  expect(
    (await check('declare const key: unique symbol;\n' + source.replaceAll('PropertyKey', 'string | typeof key')))
      .verified,
  ).toEqual([]);
});

test('a caller must prove the value is a PropertyKey', async () => {
  const source = `function hasKey(key: PropertyKey): boolean { return key !== undefined; }
/** @ensures true */
export function bad(value: any): boolean { return hasKey(value); }`;
  const report = await check(source);
  expect(report.verified).not.toContain('bad');
  expect(report.messages.join()).toContain('Precondition failed calling hasKey');
});

const first = (index: number) => `
/** @ensures none: command === undefined || command === '' ? result === '' : true
 * @ensures text: typeof command === 'string' ? result === command : true
 * @ensures empty: Array.isArray(command) && command.length === 0 ? result === '' : true
 * @ensures entry: Array.isArray(command) && command.length > 0 ? result === command[0] : true */
export function first(command: string | readonly string[] | undefined): string {
  if (!command) return '';
  const cmd = Array.isArray(command) ? command[${index}] : command;
  return typeof cmd === 'string' ? cmd : '';
}`;

test('reads a scalar or an array from one parameter', async () => {
  const { diagnostics, outputs } = await compile([fixture(first(0))], { checkedExports: true });
  expect(diagnostics).toEqual([]);
  const m = await load(outputs[0]!.javascript);
  const cases: [unknown, string][] = [
    [undefined, ''],
    ['', ''],
    [[], ''],
    [[''], ''],
    ['create <id>', 'create <id>'],
    [['create <id>', 'delete <id>'], 'create <id>'],
  ];
  for (const [command, result] of cases) expect(m.first!(command)).toBe(result);
  // The guard checks the kind of the value and each element.
  for (const wrong of [1, null, {}, ['a', 1], [undefined]]) expect(() => m.first!(wrong)).toThrow(TypeError);
});

test('the index of the first entry matters', async () => {
  const { verified, diagnostics } = await verify([fixture(first(1))]);
  expect(verified).toEqual([]);
  expect(diagnostics).toMatchObject([{ line: 5, clause: 'entry', message: 'Postcondition failed' }]);
  const { counterexample } = diagnostics[0]!;
  expect(counterexample!.command).toMatch(/^\["/);
  expect(counterexample!['command.length']).not.toBe('0');
});

test('reads the array of a union like any other array', async () => {
  const { verified, messages } = await check(`
    /** @ensures typeof c === 'string' ? result === 1 : result === c.length */
    export function count(c: string | string[]): number { return typeof c === 'string' ? 1 : c.length; }
    /** @ensures typeof c === 'string' ? result === (c === x) : result === c.includes(x) */
    export function has(c: string | readonly string[], x: string): boolean {
      return typeof c === 'string' ? c === x : c.includes(x);
    }
    /** @ensures result >= 0 */
    export function largest(c?: number | readonly number[] | null): number {
      if (c == null) return 0;
      if (typeof c === 'number') return c > 0 ? c : 0;
      let n = 0;
      for (const x of c) if (x > n) n = x;
      return n;
    }
    /** @ensures typeof c === 'string' ? result.length === 1 : result.length === c.length */
    export function list(c: string | readonly string[]): readonly string[] { return typeof c === 'string' ? [c] : c; }
    /** @ensures c === 'auto' ? result === -1 : result >= 0 */
    export function literal(c: 'auto' | readonly number[]): number { return c === 'auto' ? -1 : c.length; }
    /** @ensures result === 1 */
    export function call(): number { return count('abc'); }
    /** @ensures typeof c === 'string' ? result === 1 : result === c.length */
    export function forward(c: string | string[]): number { return count(c); }`);
  expect(messages).toEqual([]);
  expect(verified).toEqual(['count', 'has', 'largest', 'list', 'literal', 'call', 'forward']);
});

test.each([
  ['string | string[]', "typeof c === 'string' ? 0 : c[0].length", 'Array index out of bounds', '[]'],
  ['string | string[]', "typeof c === 'string' ? 0 : c.length", 'Postcondition failed', '[""]'],
  // An empty array is true, and an empty string is false.
  ['string | readonly string[]', "c ? (typeof c === 'string' ? 0 : 1) : 0", 'Postcondition failed', '[]'],
  ['number | readonly number[]', "typeof c === 'number' && c !== c ? 1 : 0", 'Postcondition failed', 'NaN'],
])('finds the value of %s that breaks %s', async (type, body, message, value) => {
  const { verified, diagnostics } = await verify([
    fixture(`/** @ensures result === 0 */\nexport function f(c: ${type}): number { return ${body}; }`),
  ]);
  expect(verified).toEqual([]);
  expect(diagnostics).toMatchObject([{ message }]);
  const shown = diagnostics[0]!.counterexample!.c!;
  if (value === '[""]') expect(shown).toMatch(/^\[.+\]$/);
  else expect(shown).toBe(value);
});

test('a type predicate does not prove that the value is the array', async () => {
  const { verified, messages } = await check(`
    function claims(x: unknown): x is string[] { return true; }
    /** @ensures result >= 0 */
    export function f(c: string | string[]): number { return claims(c) ? c.length : 0; }`);
  expect(verified).not.toContain('claims');
  expect(verified).not.toContain('f');
  expect(messages).toEqual([
    'The checker cannot prove that the value has this type. Return a boolean instead',
    'Unverified callee claims',
  ]);
});

const strings = 'string | string[]';
test.each([
  [strings, "if (typeof c === 'string') c = [c, c]; return c.length;", 'cannot be assigned'],
  [strings, "if (Array.isArray(c)) c.push('x'); return 0;", 'push is supported only on a local array'],
  [strings, "if (Array.isArray(c) && c.length > 0) c[0] = 'x'; return 0;", 'Index assignment is supported only'],
  [
    strings,
    'return (c as string[]).length > 0 ? (c as string[])[0]!.length : 0;',
    'c can be something other than an array',
  ],
  ['string | readonly string[] | readonly number[]', 'return 0;', 'found an array'],
  ['string | readonly string[][]', 'return 0;', 'found an array'],
  ['string | readonly { a: number }[]', 'return 0;', 'found an array'],
  ['string | readonly unknown[]', 'return 0;', 'found an array'],
  ["string | readonly ('a' | 'b')[]", 'return 0;', 'found an array'],
  ['string | ReadonlySet<string>', 'return 0;', 'found ReadonlySet'],
])('rejects a parameter %s in %s', async (type, body, message) => {
  const { verified, messages } = await check(`export function f(c: ${type}): number { ${body} }`);
  expect(verified).toEqual([]);
  expect(messages[0]).toContain(message);
});

test('rejects a default, a wait and an array argument for a scalar or an array', async () => {
  const { verified, messages } = await check(`
    export function first(c: ${strings} = 'x'): number { return 0; }
    export async function waits(c: ${strings}, p: Promise<number>): Promise<number> { return await p; }
    export function count(c: string | readonly string[]): number { return typeof c === 'string' ? 1 : c.length; }
    export function literal(): number { return count(['a']); }
    export function named(xs: readonly string[]): number { return count(xs); }
    export function any(x: any): number { return count(x); }`);
  expect(verified).toEqual(['count']);
  const argument = expect.stringContaining('A checked function can pass only a value of one scalar type');
  expect(messages).toEqual([
    expect.stringContaining('cannot have a default'),
    expect.stringContaining('unsupported in an async function'),
    argument,
    argument,
    argument,
  ]);
});

const held = `type Opt = { readonly min: number; readonly max?: number };
/** @ensures typeof o !== 'number' || Object.is(result, o)
 * @ensures typeof o === 'number' || Object.is(result, o.min) */
export function min(o: Opt | number): number { return typeof o === 'number' ? o : o.min; }
/** @ensures n === 0 ? result === false : result !== false && Object.is(result.x, n) */
export function point(n: number): { x: number } | false { return n === 0 ? false : { x: n }; }
/** @ensures true */
export function need(o: Opt): number { return o.min; }
`;
test.each([
  // Parameters.
  ['o: Opt | number', 'return (o as Opt).min;', 'true', false],
  ['o: Opt | number', "return typeof o === 'object' ? o.min : 0;", 'result === 0', false],
  ['o: Opt | number', "return typeof o === 'object' ? o.max! : 0;", 'true', false],
  // A function or a class can have the fields too.
  ['o: Opt | number', 'return 0;', "typeof o === 'number' || typeof o === 'object'", false],
  ['o: Opt | number', 'return 0;', "typeof o === 'number' || typeof o === 'object' || typeof o === 'function'", true],
  ['o: Opt | number', "return typeof o === 'object' ? o.min : o;", 'true', false],
  ['o: Opt', 'return min(o);', 'true', true],
  ['o: Opt | number', 'return 0;', "typeof o === 'number'", false],
  ['o: Opt | number', 'return 0;', "typeof o === 'object'", false],
  [
    'o: Opt | string | null',
    "if (o === null) return 0; return typeof o === 'string' ? o.length : o.min;",
    'o !== null || result === 0',
    true,
  ],
  ['o: Opt | string | null', "return typeof o === 'string' ? o.length : o!.min;", 'true', false],
  ['a: Opt | number, b: Opt | number', 'return a === b ? 1 : 0;', 'result === 0', false],
  // Arguments.
  ['x: number', 'return min({ min: x });', 'Object.is(result, x)', true],
  ['x: number', 'return min(x);', 'Object.is(result, x)', true],
  ['x: number', 'return min({ min: x });', 'result === 1', false],
  ['o: Opt', 'return min(o);', 'Object.is(result, o.min)', true],
  ['o: Opt | number', 'return min(o);', "typeof o !== 'number' || Object.is(result, o)", true],
  ['o: Opt | null', 'return o ? min(o) : 0;', 'o === null || Object.is(result, o.min)', true],
  ['o: Opt | null', 'return min(o!);', 'true', false],
  ['o: Opt | number', "return typeof o === 'object' ? need(o) : 0;", 'true', true],
  ['o: Opt | number', 'return need(o as Opt);', 'true', false],
  // Results.
  ['n: number', 'const p = point(n); return p === false ? 0 : p.x;', 'n !== 0 || result === 0', true],
  ['n: number', 'const p = point(n); return p ? p.x : 0;', 'result === n || result !== result', true],
  ['n: number', 'const p = point(n); return p ? p.x : 0;', 'result === 1', false],
  ['n: number', 'const p = point(n); return (p as { x: number }).x;', 'true', false],
  // Changes.
  ['o: Opt | number', 'o = 3; return o;', 'true', false],
  ['o: { min: number } | number', "if (typeof o === 'object') o.min = 3; return 1;", 'true', false],
])('a scalar or an object: f(%s) { %s } with %s', async (param, body, post, ok) => {
  const { verified, messages } = await check(
    `${held}/** @ensures ${post} */\nexport function f(${param}): number { ${body} }`,
  );
  expect({ ok: verified.includes('f'), messages }).toMatchObject({ ok });
  expect(verified).toEqual(expect.arrayContaining(['min', 'point', 'need']));
});

test.each([
  ['n === 0 ? false : { x: n }', 'result === false', false],
  ['n === 0 ? false : { x: n }', 'result !== false', false],
  ['n === 0 ? false : { x: 1 }', 'result === false || result.x === 1', true],
  ['n === 0 ? false : { x: 1 }', 'result !== false && result.x === 1', false],
  ['n === 0 ? (true as never) : { x: 1 }', 'true', false],
])('returns %s with %s', async (value, post, ok) => {
  const { verified } = await check(
    `/** @ensures ${post} */\nexport function f(n: number): { x: number } | false { return ${value}; }`,
  );
  expect(verified).toEqual(ok ? ['f'] : []);
});

// TypeScript accepts a string or a symbol for these object types, so a value of the type can be one.
test.each([
  '{ length: number } | number',
  "{ length: number } | 'auto'",
  '{ length?: number } | number',
  '{ description: string | undefined } | number',
  '{ description?: string } | boolean',
  '{ capture?: boolean } | boolean',
])('refuses a scalar for an object in %s', async (type) => {
  const { verified, messages } = await check(`/** @ensures result */
export function f(x: ${type}): boolean { return typeof x !== 'string'; }
/** @ensures true */
export function g(n: number): ${type} { return 1 as never; }`);
  expect(verified).toEqual([]);
  expect(messages.length).toBeGreaterThan(0);
});

test('an optional boolean or a record of optional flags', async () => {
  const code = `type InteractiveOptions = { noInteractive?: boolean; interactive?: boolean };
/** @ensures typeof value !== 'boolean' || result === value
 * @ensures typeof value === 'boolean' || result === (value?.noInteractive === true || value?.interactive === false)
 */
export function resolveNoInteractive(value?: boolean | InteractiveOptions): boolean {
  if (typeof value === 'boolean') return value;
  return value?.noInteractive === true || value?.interactive === false;
}
`;
  expect(await check(code)).toEqual({ verified: ['resolveNoInteractive'], messages: [] });
  for (const wrong of [
    code.replace('return value;', 'return !value;'),
    code.replace('return value?.noInteractive', 'return value?.interactive'),
  ])
    expect((await check(wrong)).messages).toContain('Postcondition failed');
  expect(
    (
      await check(
        code.replace(' * @ensures typeof value ===', ' * @ensures value !== undefined\n * @ensures typeof value ==='),
      )
    ).messages,
  ).toContain('Postcondition failed');
});

test('an object beside a scalar can be a function', async () => {
  const { verified } = await check(`type L = { min: number };
/** @ensures typeof result === 'object' */
export function pass(k: L): L | number { return k; }
/** @ensures typeof result === 'object' */
export function fresh(n: number): L | number { return { min: n }; }
/** @requires typeof o !== 'function' */
export function read(o: L | number): number { return typeof o === 'object' ? o.min : o; }
/** @requires typeof o === 'object' */
export function only(o: L | number): number { return 0; }
export function calls(k: L): number { return only(k); }
export function literal(n: number): number { return only({ min: n }) + read({ min: n }); }`);
  expect(verified).toEqual(['fresh', 'read', 'only', 'literal']);
});

test('unsupported places for a scalar or an object', async () => {
  const { verified, messages } = await check(`type O = { a: number } | number;
export function two(o: O | { q: string }): number { return 1; }
export async function waits(o: O): Promise<number> { await null; return 1; }
export function default_(o: O = 3): number { return 1; }
export function field(o: { v: O }): number { return typeof o.v === 'number' ? 1 : 0; }`);
  expect(verified).toEqual([]);
  expect(messages).toHaveLength(4);
  const guards = await compile([fixture(held)], { checkedExports: true });
  expect(guards.diagnostics.map((d) => d.message)).toContain(
    'Checked exports cannot check a value that can be a scalar or an object',
  );
});

test('scalars beside multiple records or a tuple', async () => {
  const source = `/** @typedef {{space:string,alpha:number}} Plain */
/** @typedef {{spaceId:string,alpha:number}} Named */
/**
 * @param {string | Plain | Named} color
 * @returns {number}
 * @ensures typeof color !== 'string' || result === 1
 */
export function alphaOf(color) {
  return typeof color === 'string' ? 1 : color.alpha;
}
/**
 * @param {string | [number, number]} name
 * @returns {boolean}
 * @ensures typeof name !== 'string' || !result
 */
export function isPair(name) {
  return Array.isArray(name);
}`;
  expect(await check(source, 'js')).toEqual({ verified: ['alphaOf', 'isPair'], messages: [] });
  expect(
    (await check(source.replace("!== 'string'", "=== 'string'").replace('|| !result', '|| result'), 'js')).verified,
  ).toEqual([]);
});

test('a scalar or several records with a shared field can also be omitted', async () => {
  const code = `type A = { a: string; visible: boolean };
type B = { b: string; visible: boolean };
/** @ensures value !== undefined || result === false
 * @ensures value === undefined || typeof value === 'string' || result === value.visible
 */
export function visible(value?: string | A | B): boolean {
  return value === undefined || typeof value === 'string' ? false : value.visible;
}`;
  expect(await check(code)).toEqual({ verified: ['visible'], messages: [] });
  expect((await check(code.replace('result === false', 'result === true'))).messages).toContain('Postcondition failed');
});

test('symbols in string results preserve the identity of a local constant', async () => {
  const source = `const INVALID = Symbol('invalid');
/** @ensures text !== '' || result === INVALID */
export function f(text: string): string | typeof INVALID { return text === '' ? INVALID : text; }
/** @ensures args.length !== 0 || result === undefined */
export function g(args: readonly string[]): string | undefined | typeof INVALID {
  if (args.length === 0) return undefined;
  return args.length === 1 ? args[0]! : INVALID;
}`;
  expect(await check(source)).toEqual({ verified: ['f', 'g'], messages: [] });
  expect((await check(source.replace('text !==', 'text ==='))).messages).toContain('Postcondition failed');
  const two =
    "const SECOND = Symbol('invalid');\n" +
    source
      .replace('string | typeof INVALID', 'string | typeof INVALID | typeof SECOND')
      .replace('? INVALID : text', '? SECOND : text');
  expect((await check(two)).messages).toContain('Postcondition failed');
  const shadowed = 'function Symbol(description: string) {return description;}\n' + source;
  expect((await check(shadowed)).verified).not.toContain('f');
});

test('typeof separates a callback from a record with optional fields', async () => {
  const code = `interface Options { readonly context?: number }
  /** @ensures none: typeof options !== 'function' || result === 4 */
  export function contextOf(options: Options | (() => void)): number {
    return typeof options === 'function' ? 4 : options.context ?? 4;
  }`;
  expect(await check(code)).toEqual({ verified: ['contextOf'], messages: [] });
  expect(
    await check(
      code.replace(
        "typeof options !== 'function' || result === 4",
        "typeof options === 'function' || typeof options === 'object'",
      ),
    ),
  ).toEqual({ verified: ['contextOf'], messages: [] });
  expect(await check(code.replace('result === 4', 'result === 5'))).toEqual({
    verified: [],
    messages: ['Postcondition failed'],
  });
  expect(await check(code.replace('!==', '==='))).toEqual({ verified: [], messages: ['Postcondition failed'] });
  expect(
    (await check(code.replace("typeof options === 'function' ? 4 : options.context", '(options as Options).context')))
      .verified,
  ).toEqual([]);
});

test('a JavaScript number or array result can return its input by name', async () => {
  const code = (claim: string) => `/**
 * @param {number[]} a
 * @returns {number | number[]}
 * @ensures ${claim}
 */
export function flatten(a) {
  return a.length === 0 ? 0 : a;
}`;
  expect(await check(code('a.length !== 0 || result === 0'), 'js')).toEqual({ verified: ['flatten'], messages: [] });
  expect(await check(code('result === 0'), 'js')).toEqual({ verified: [], messages: ['Postcondition failed'] });
  expect((await check(code('true').replace('return a.length', 'a.push(1); return a.length'), 'js')).verified).toEqual(
    [],
  );
});

test('a nested array can be empty when a loop reads its first string', async () => {
  const source = `/** @ensures empty: implies(chars.length === 0, result.length === 0) */
export function resolve(chars: string | (string | string[])[]): string[] {
  const out: string[] = [];
  for (const c of chars) out.push(typeof c === 'string' ? c : c[0]);
  return out;
}`;
  const { resolve } = await load(
    ts.transpile(source, { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.ESNext }),
  );
  expect(resolve([[]])).toStrictEqual([undefined]);
  expect(await check(source)).toEqual({ verified: [], messages: [expect.stringContaining('found an array')] });
});
