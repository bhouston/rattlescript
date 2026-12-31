import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import ts from 'typescript';
import { evaluate } from './adversarial-helpers.js';
import { afterAll, expect, test } from 'vitest';
import { verify } from '../packages/core/src/verify.js';

const dir = mkdtempSync(join(tmpdir(), 'verifyscript-overloads-'));
afterAll(() => rmSync(dir, { recursive: true, force: true }));
let count = 0;
function fixture(text: string, ext = 'ts') {
  const file = join(dir, `case${count++}.${ext}`);
  writeFileSync(file, text);
  return file;
}
async function check(text: string, ext = 'ts', isolated = false) {
  const { verified, diagnostics } = await verify([fixture(text, ext)], { isolated });
  return { verified, messages: diagnostics.map((d) => d.message) };
}

const clamp = `export function clamp(value: bigint, maximum: bigint): bigint;
export function clamp(value: bigint, minimum: bigint, maximum: bigint): bigint;
/**
 * @requires bound2 === undefined || bound1 <= bound2
 * @ensures bound2 !== undefined || result <= bound1
 * @ensures bound2 === undefined || (bound1 <= result && result <= bound2)
 */
export function clamp(value: bigint, bound1: bigint, bound2?: bigint): bigint {
  if (bound2 == null) return value < bound1 ? value : bound1;
  const low = value > bound1 ? value : bound1;
  return low < bound2 ? low : bound2;
}
`;
test('the implementation is checked, and calls use its contract', async () => {
  const caller = (post: string, call: string) =>
    `${clamp}/** @ensures ${post} */\nexport function f(v: bigint): bigint { return ${call}; }`;
  expect(await check(caller('result <= 5n', 'clamp(v, 5n)'))).toEqual({ verified: ['clamp', 'f'], messages: [] });
  expect((await check(caller('1n <= result && result <= 5n', 'clamp(v, 1n, 5n)'))).verified).toEqual(['clamp', 'f']);
  expect(await check(caller('result === 5n', 'clamp(v, 5n)'))).toEqual({
    verified: ['clamp'],
    messages: ['Postcondition failed'],
  });
  expect((await check(caller('true', 'clamp(v, 5n, 1n)'))).messages).toEqual(['Precondition failed calling clamp']);
  const wrong = clamp.replace('return low < bound2 ? low : bound2', 'return low');
  expect(await check(wrong + 'export function f(v: bigint): bigint { return clamp(v, 5n); }')).toEqual({
    verified: [],
    messages: ['Postcondition failed', 'Unverified callee clamp'],
  });
});

test('an overloaded function can be imported', async () => {
  const library = fixture(clamp);
  const name = library.split('/').at(-1)!.replace('.ts', '');
  const file = fixture(
    `import { clamp as c } from './${name}';\n/** @ensures result <= 5n */\nexport function f(v: bigint): bigint { return c(v, 5n); }`,
  );
  const { verified, diagnostics } = await verify([file, library]);
  expect({ verified: verified.toSorted(), diagnostics }).toEqual({ verified: ['clamp', 'f'], diagnostics: [] });
});

// `g` has the overload `(n: number): <type>`, and its implementation returns `own`.
const overload = (type: string, own: string, post = 'true', body = 'return n;') =>
  `function g(n: number): ${type};\nfunction g(n: number, k: number): ${own};\n/** @ensures ${post} */\nfunction g(n: number, k?: number): ${own} { ${body} }\n`;
const claim = (type: string) =>
  `The overload gives g the result type ${type}, which the checker cannot prove. Declare a wider result type in the overload, or use a function with one signature`;
const excluded = 'The implementation of g can return a value that the overload excludes. Exclude it in a postcondition';
const never = 'The overload says that g never returns, which the checker does not prove. Throw an error here';

test.each([
  // The contract proves that the result is not null.
  [overload('number', 'number | null', 'k !== undefined || result !== null'), 'return g(n) + 1;', []],
  [overload('number', 'number | null'), 'return g(n) + 1;', [excluded]],
  [overload('number', 'number | null'), 'const v = g(n); return v === null ? 2 : v;', [excluded]],
  [overload('number', 'number | null', 'true', 'return null;'), 'g(n); return 1;', []],
  [
    overload('null', 'number | null', 'k !== undefined || result === null', 'return k ?? null;'),
    'return g(n) === null ? 1 : 2;',
    [],
  ],
  [
    overload('null', 'number | null'),
    'const v = g(n); return v === null ? 1 : 2;',
    ['The value can be something other than null'],
  ],
  // The overload can also say less.
  [overload('number | null', 'number'), 'return g(n) ?? 1;', []],
  // The type of a literal is a claim about the value.
  [overload('1', 'number'), 'const v = g(n); return v;', [claim('1')]],
  [overload('0 | 1', 'number'), 'switch (g(n)) { case 0: return 0; case 1: return 1; }', [claim('0 | 1')]],
  [overload('true', 'boolean', 'true', 'return false;'), 'if (g(n)) return 1; return 0;', [claim('true')]],
  [overload('0 | 1', '0 | 1', 'true', 'return 1;'), 'const v: 0 | 1 = g(n); return v;', []],
  [overload('never', 'number'), 'if (n !== 1) g(n); return n;', [never]],
  [overload('never', 'number'), 'if (n !== 1) return g(n); return n;', [never]],
])('%s%s', async (functions, body, messages) => {
  expect(await check(`${functions}export function f(n: number): number { ${body} }`)).toEqual({
    verified: messages.length ? ['g'] : ['g', 'f'],
    messages,
  });
});

const two = (type: string) => `function g(x: unknown): ${type};\nfunction g(x: unknown, k: number): boolean;\n`;
test.each([
  // Records and arrays.
  [
    `function g(n: number): { readonly a: 1 };\nfunction g(n: number, k: number): { readonly a: number };\nfunction g(n: number, k?: number): { readonly a: number } { return { a: n }; }\nexport function f(n: number): number { const r = g(n); return r.a; }`,
    [claim('{ readonly a: 1; }')],
  ],
  [
    `function g(n: readonly number[]): readonly 1[];\nfunction g(n: readonly number[], k: number): readonly number[];\nfunction g(n: readonly number[], k?: number): readonly number[] { return n; }\nexport function f(n: readonly number[]): number { const r = g(n); return r.length; }`,
    [claim('readonly 1[]')],
  ],
  // The type parameter of the implementation allows fewer values.
  [
    `function g<T extends number>(x: T): number;\nfunction g<T extends number>(x: T, k: number): number;\nfunction g<T extends 0 | 1>(x: T, k?: number): number { return x; }\nexport function f(): number { return g(5); }`,
    ['The implementation of g does not take a value of this type, although an overload does'],
  ],
  // Any value has the type any, so the result has to be tested.
  [
    `function g(x: string): string;\nfunction g(x: number): number;\n/** @ensures true */\nfunction g(x: any): any { return x; }\nexport function f(s: string): string { return g(s); }`,
    ['The implementation of g can return a value that the overload excludes. Exclude it in a postcondition'],
  ],
])('%s', async (text, messages) => {
  expect(await check(text)).toEqual({ verified: ['g'], messages });
});

test('a wrong type predicate of an overload', async () => {
  const text = `${two('x is number')}function g(x: unknown, k?: number): boolean { return true; }
export function f(x: unknown): number { return g(x) ? x : 0; }`;
  expect(await check(text)).toEqual({
    verified: [],
    messages: ['Return type invariant failed: x is number', 'Unverified callee g'],
  });
});

const callee = 'Only direct calls to verified functions are supported';
test.each([
  [
    two('x is 1') + 'function g(x: unknown, k?: number): boolean { return true; }',
    'The checker cannot prove that the value has this type. Return a boolean instead',
  ],
  [
    `import type { uint8 } from '@verifyscript/core';\nfunction g(n: number): uint8;\nfunction g(n: number, k: number): number;\nfunction g(n: number, k?: number): number { return n; }`,
    'An overload signature is not checked, so uint8 has no effect here. Write it on the implementation',
  ],
])('%s', async (text, message) => {
  expect(await check(`${text}\nexport function f(): boolean { g(1); return true; }`)).toEqual({
    verified: [],
    messages: [message, expect.stringMatching(/^(Unsupported statement|Only direct calls)/)],
  });
});

test('a contract belongs to the implementation, whose result type it uses', async () => {
  const overloads = 'export function g(n: number): 1;\nexport function g(n: number, k: number): number;\n';
  const own = (type: string) => `export function g(n: number, k?: number)${type} { return n; }`;
  expect(await check(`/** @ensures result === 1 */\n${overloads}${own(': number')}`)).toEqual({
    verified: [],
    messages: ['An overload signature cannot have a contract. Write the contract on the implementation'],
  });
  expect(await check(`${overloads}/** @ensures result === 1 */\n${own('')}`)).toEqual({
    verified: [],
    messages: ['Postcondition failed'],
  });
  expect((await check(`${overloads}/** @ensures Object.is(result, n) */\n${own(': number')}`)).verified).toEqual(['g']);
});

test('the overloads of a JSDoc comment follow the same rules', async () => {
  const js = (type: string) =>
    `/**\n * @overload\n * @param {number} n\n * @returns {${type}}\n */\n/**\n * @overload\n * @param {number} n\n * @param {number} k\n * @returns {number}\n */\n/**\n * @param {number} n\n * @param {number} [k]\n * @returns {number}\n * @ensures k !== undefined || Object.is(result, n)\n */\nexport function g(n, k) { return k ?? n; }\n/**\n * @returns {number}\n * @ensures result === 3\n */\nexport function f() { return g(3); }`;
  for (const isolated of [false, true]) {
    expect(await check(js('number'), 'js', isolated)).toEqual({ verified: ['g', 'f'], messages: [] });
    expect(await check(js('3'), 'js', isolated)).toEqual({ verified: ['g'], messages: [claim('3')] });
  }
});

test('an arrow function with `@overload` tags follows the same rules', async () => {
  const js = (type: string, own: string, body: string, post = 'true') =>
    `/**\n * @overload\n * @param {unknown} x\n * @returns {${type}}\n */\n/**\n * @param {unknown} x\n * @returns {${own}}\n * @ensures ${post}\n */\nexport const g = (x) => ${body};\n`;
  const caller = (body: string) =>
    `/**\n * @param {number} n\n * @returns {number}\n * @ensures result === 1\n */\nexport function f(n) { ${body} }`;
  expect(await check(js('number', 'number', '1', 'result === 1') + caller('return g(n);'), 'js')).toEqual({
    verified: ['g', 'f'],
    messages: [],
  });
  expect(await check(js('x is 1', 'boolean', 'true') + caller('return g(n) ? n : 1;'), 'js')).toEqual({
    verified: [],
    messages: [
      'The checker cannot prove that the value has this type. Return a boolean instead',
      'Cannot check f because g has no checked signature',
    ],
  });
  expect(await check(js('1', 'number', '5') + caller('const v = g(n); return v;'), 'js')).toEqual({
    verified: ['g'],
    messages: [claim('1')],
  });
  // `result` has the type of the function and not of the overload.
  expect(await check(js('null', 'number | null', '5', 'result === 5'), 'js')).toEqual({
    verified: ['g'],
    messages: [],
  });
});

const enumeration = (type: string, values: string) =>
  `The overload gives g the result type ${type}. Numeric enums are unsupported, because TypeScript accepts any number for one. Declare a union of the values, such as ${values}`;
test.each([
  ['E', 'number', 'n', 'return g(n);', enumeration('E', '1 | 2')],
  ['E.A', 'number', 'n', 'const v = g(n); return v;', enumeration('E.A', '1')],
  ['E | null', 'number | null', 'n', 'return g(n) ?? 1;', enumeration('E | null', '1 | 2')],
  ['{ readonly a: E; }', '{ readonly a: number }', '{ a: n }', 'const r = g(n); return r.a;'],
  ['readonly E[]', 'readonly number[]', '[n]', 'const r = g(n); return r.length;'],
])(
  'a number does not prove the overload result %s of a numeric enum',
  async (type, own, value, body, message = claim(type)) => {
    const text = (last: string) =>
      `enum E { A = 1, B = 2 }\n${overload(type, own, 'true', `return ${value};`)}export function f(n: number): number { ${last} }`;
    expect(await check(text(body))).toEqual({ verified: ['g'], messages: [message] });
    expect((await check(text('g(n); return 1;'))).verified).toEqual(['g', 'f']);
  },
);

test.each([
  [
    'function g(n: number, k: number): number;\nfunction g(n: number): number { return n; }\nexport function f(): number { return g(1, 2); }',
    'The implementation of g takes fewer arguments, although an overload takes more',
  ],
  [
    'function g(n: number): { readonly a: number; readonly b?: number };\nfunction g(n: number): { readonly a: number } { return { a: n }; }\nexport function f(): number { const r = g(1); return r.b ?? 1; }',
    'Unknown record field. The function that returns the record does not declare it',
  ],
])('names the part that only the overload has in %s', async (text, message) => {
  expect(await check(text)).toEqual({ verified: ['g'], messages: [message] });
});

test('an overload that takes never is a proof that every case is handled', async () => {
  const text = (last: string) => `type S = { kind: 'a'; x: bigint } | { kind: 'b'; y: bigint };
function no(s: never): never;
function no(s: number): number;
function no(s: number): number { return s; }
export function f(s: S): bigint { if (s.kind === 'a') return s.x; ${last} return no(s as never); }`;
  expect(await check(text("if (s.kind === 'b') return s.y;"))).toEqual({ verified: ['no', 'f'], messages: [] });
  expect(await check(text(''))).toEqual({ verified: ['no'], messages: ['Type invariant failed: never'] });
});

test('a declaration without an implementation and an overload in a .vts file are rejected', async () => {
  const declared = 'declare function g(n: number): number;\ndeclare function g(n: string): number;\n';
  expect(await check(`${declared}export function f(n: number): number { return g(n); }`)).toEqual({
    verified: [],
    messages: [callee],
  });
  const { messages } = await check(clamp.replace(/\/\*\*[^]*?\*\/\n/, ''), 'vts');
  expect(new Set(messages)).toEqual(
    new Set([
      'Unsupported top-level statement: a function without a body. Overloads are unsupported in a .vts file, so write one signature',
    ]),
  );
});

test('a never overload still needs to prove the length on non-null values', async () => {
  const source = `export function isList(value: null | undefined): value is never;
export function isList(value: any): value is { length: number };
/** @ensures true */
export function isList(value?: any): boolean {
  return value !== null && value !== undefined;
}`;
  const { isList } = evaluate(
    ts.transpileModule(source, { compilerOptions: { target: ts.ScriptTarget.ES2022 } }).outputText,
    'isList',
  );
  expect(isList(0)).toBe(true);
  expect(Reflect.get(Object(0), 'length')).toBeUndefined();
  expect(await check(source.replace('!== undefined;', "!== undefined && typeof value.length === 'number';"))).toEqual({
    verified: ['isList'],
    messages: [],
  });
  expect(await check(source)).toEqual({
    verified: [],
    messages: ['Return type invariant failed: value is { length: number; }'],
  });

  const callers = `
/** @ensures true */
export function toList<T>(value: ArrayLike<T>): number {
  return value.length;
}
/** @ensures true */
export function size<T>(values: ArrayLike<T> | null): number {
  if (!isList(values)) return 0;
  return toList(values);
}`;
  expect((await check(source + callers)).verified).toEqual(['toList']);
  expect((await check(callers.replace('!isList(values)', 'values === null'))).verified).toEqual(['toList', 'size']);
});

test('the inferred result of the implementation can differ from the last overload', async () => {
  const code = `export function twice(value: number): number;
export function twice(value: string): string;
/** @ensures same: typeof result === typeof value */
export function twice(value: number | string) { return value; }`;
  expect(await check(code)).toEqual({ verified: ['twice'], messages: [] });
  expect(await check(code.replace('===', '!=='))).toEqual({ verified: [], messages: ['Postcondition failed'] });
});
