import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import ts from 'typescript';
import { afterAll, expect, test } from 'vitest';
import { compile, verify } from '../packages/core/src/verify.js';
import { evaluate } from './adversarial-helpers.js';

const dir = mkdtempSync(join(tmpdir(), 'verifyscript-generic-fields-'));
afterAll(() => rmSync(dir, { recursive: true, force: true }));
let index = 0;
async function check(code: string, ext = 'ts') {
  const path = join(dir, `case${++index}.${ext}`);
  writeFileSync(path, code);
  const { verified, diagnostics } = await verify([path]);
  return { verified, messages: diagnostics.map((d) => d.message).join('\n'), diagnostics };
}
const int = "import type { int, uint8 } from '@verifyscript/core';\n";
const fn = (ensures: string, code: string, requires = 'true') =>
  `${int}/** @requires ${requires}\n * @ensures ${ensures} */\nexport function ${code}\n`;
/** The function as Node runs it. */
const run = (source: string) =>
  evaluate(ts.transpileModule(source, { compilerOptions: { target: ts.ScriptTarget.ES2022 } }).outputText, 'f').f;

test.each([
  ['a number', 'f<T extends { readonly id: number }>(x: T): number { return x.id; }', 'Object.is(result, x.id)'],
  ['an integer', 'f<T extends { readonly id: int }>(x: T): number { return x.id; }', 'Number.isSafeInteger(result)'],
  ['a string', 'f<T extends { readonly name: string }>(x: T): number { return x.name.length; }', 'result >= 0'],
  [
    'a boolean',
    'f<T extends { readonly on: boolean }>(x: T): int { return x.on ? 1 : 0; }',
    'result === (x.on ? 1 : 0)',
  ],
  ['a bigint', 'f<T extends { readonly n: bigint }>(x: T): bigint { return x.n + 1n; }', 'result > x.n'],
  [
    'a field of its own type',
    'f<T extends { readonly next: T }>(x: T): T { return x.next; }',
    'Object.is(result, x.next)',
  ],
  [
    'a field that is not readonly',
    'f<T extends { id: number }>(x: T): number { return x.id; }',
    'Object.is(result, x.id)',
  ],
  ['an interface', 'f<T extends Named>(x: T): string { return x.name; }', 'result === x.name'],
  [
    'the same field of one value',
    'f<T extends { readonly name: string }>(a: T, b: T): boolean { return a.name === b.name; }',
    'implies(a === b, result)',
  ],
  [
    'a value that can be null',
    "f<T extends { readonly name: string }>(x: T | null): string { return x === null ? '' : x.name; }",
    "result === (x === null ? '' : x.name)",
  ],
  [
    'an element',
    `f<T extends { readonly key: string }>(xs: readonly T[], key: string): number {
      /** @invariant 0 <= i && i <= xs.length */
      for (let i = 0; i < xs.length; i++) if (xs[i]!.key === key) return i;
      return -1;
    }`,
    'result === -1 || (0 <= result && result < xs.length && xs[result]!.key === key)',
  ],
  [
    'the result of find',
    'f<T extends { readonly key: string }>(xs: readonly T[], key: string): T | undefined { return xs.find((x) => x.key === key); }',
    'result === undefined || result.key === key',
  ],
])('verifies a read of %s through a constraint', async (_, code, ensures) => {
  const result = await check(`interface Named { readonly name: string }\n${fn(ensures, code)}`);
  expect(result).toMatchObject({ verified: ['f'], messages: '' });
});

test('a field stays the same over a call of a pure function parameter', async () => {
  const result = await check(
    `/** @pure test\n * @ensures Object.is(result, x.id) */
     export function f<T extends { id: number }>(x: T, test: (x: T) => boolean): number {
       const before = x.id;
       return test(x) ? x.id : before;
     }`,
  );
  expect(result).toMatchObject({ verified: ['f'], messages: '' });
});

test('reads a field of a JSDoc template', async () => {
  const result = await check(
    `/**
      * @template {{ readonly name: string }} T
      * @param {T} x
      * @returns {string}
      * @ensures result === x.name
      */
     export function f(x) { return x.name; }`,
    'js',
  );
  expect(result).toMatchObject({ verified: ['f'], messages: '' });
});

// Each wrong program breaks its contract in Node with `input`, and the twin with the correct contract verifies.
test.each([
  [
    'NaN in a field',
    fn('result === x.id', 'f<T extends { readonly id: number }>(x: T): number { return x.id; }'),
    'result === x.id',
    'Object.is(result, x.id)',
    (f: (x: { id: number }) => number) => {
      const x = { id: NaN };
      return f(x) === x.id;
    },
  ],
  [
    '-0 in a field',
    fn('Object.is(result, x.v)', 'f<T extends { readonly v: number }>(x: T): number { return x.v === 0 ? 0 : x.v; }'),
    'Object.is(result, x.v)',
    'x.v === 0 ? result === 0 : Object.is(result, x.v)',
    (f: (x: { v: number }) => number) => Object.is(f({ v: -0 }), -0),
  ],
  [
    'a fraction in a field of type number',
    fn('Number.isInteger(result)', 'f<T extends { readonly id: number }>(x: T): number { return x.id; }'),
    'id: number',
    'id: int',
    (f: (x: { id: number }) => number) => Number.isInteger(f({ id: 0.5 })),
  ],
  [
    'two objects with equal fields',
    fn(
      'result',
      'f<T extends { readonly name: string }>(a: T, b: T): boolean { return a === b; }',
      'a.name === b.name',
    ),
    '@ensures result',
    '@ensures implies(result, a.name === b.name)',
    (f: (a: object, b: object) => boolean) => f({ name: 'a' }, { name: 'a' }),
  ],
  [
    'the fields of two type parameters',
    fn(
      'result',
      'f<T extends { readonly id: bigint }, U extends { readonly id: bigint }>(a: T, b: U): boolean { return a.id === b.id; }',
    ),
    '@ensures result',
    '@ensures result === (a.id === b.id)',
    (f: (a: object, b: object) => boolean) => f({ id: 1n }, { id: 2n }),
  ],
  [
    'a search that returns another element',
    fn(
      'result === -1 || xs[result]!.key === key',
      `f<T extends { readonly key: string }>(xs: readonly T[], key: string): number {
        /** @invariant 0 <= i && i <= xs.length */
        for (let i = 0; i < xs.length; i++) if (xs[i]!.key !== key) return i;
        return -1;
      }`,
      'true',
    ),
    'xs[i]!.key !== key',
    'xs[i]!.key === key',
    (f: (xs: object[], key: string) => number) => f([{ key: 'a' }], 'b') === -1,
  ],
  [
    'a field of a caller',
    `/** @ensures result === x.name */
     export function nameOf<T extends { readonly name: string }>(x: T): string { return x.name; }
     /** @ensures result === '' */
     export function f<U extends { readonly name: string; readonly age: number }>(y: U): string { return nameOf(y); }`,
    "result === ''",
    'result === y.name',
    (f: (y: object) => string) => f({ name: 'a', age: 1 }) === '',
  ],
])('finds %s', async (_, wrong, from, to, holds) => {
  const failed = await check(wrong);
  expect(failed.verified).not.toContain('f');
  expect(failed.messages).toContain('Postcondition failed');
  expect(failed.diagnostics[0]!.counterexample).toBeDefined();
  expect(holds(run(wrong))).toBe(false);
  const twin = wrong.replace(from, to);
  expect(twin).not.toBe(wrong);
  expect(await check(twin)).toMatchObject({ messages: '' });
});

test('a value that can be null has no field', async () => {
  const code = (requires: string) =>
    fn(
      'x === null || result === x.name',
      'f<T extends { readonly name: string }>(x: T | null): string { return x!.name; }',
      requires,
    );
  const { verified, messages } = await check(code('true'));
  expect(verified).toEqual([]);
  expect(messages).toContain('x can be null');
  expect(() => run(code('true'))(null)).toThrow(TypeError);
  expect(await check(code('x !== null'))).toMatchObject({ verified: ['f'], messages: '' });
});

const optionalReader = (fallback: string) =>
  fn(
    "result === (x.id ?? '')",
    `f<T extends { readonly id?: string }>(x: T): string { return x.id ?? '${fallback}'; }`,
  );

test('optional fields can be guarded in code and contracts', async () => {
  expect(await check(optionalReader(''))).toMatchObject({ verified: ['f'], messages: '' });
  expect(await check(optionalReader('other'))).toMatchObject({ verified: [], messages: 'Postcondition failed' });
  const read = run(optionalReader(''));
  for (const x of [{}, { id: undefined }, { id: '' }, { id: 'value' }]) expect(read(x)).toBe(x.id ?? '');
  expect(run(optionalReader('other'))({})).toBe('other');
});

const patternReader = (pattern: string, ensures = "result === (x.id ?? '')") =>
  fn(ensures, `f<T extends { readonly id?: string }>(x: T): string { const ${pattern} = x; return id; }`);

test('a pattern reads a field and takes its default only for undefined', async () => {
  const inputs = [{}, { id: undefined }, { id: '' }, { id: 'x' }];
  const right = patternReader("{ id = '' }");
  expect(await check(right)).toMatchObject({ verified: ['f'], messages: '' });
  for (const x of inputs) expect(run(right)(x)).toBe(x.id ?? '');
  const wrong = await check(patternReader("{ id = 'missing' }"));
  expect(wrong).toMatchObject({ verified: [], messages: 'Postcondition failed' });
  expect(wrong.diagnostics[0]).toMatchObject({ line: 3, counterexample: expect.anything() });
  expect(run(patternReader("{ id = 'missing' }"))({})).toBe('missing');
  // An empty string is there, so the default does not replace it.
  const falsy = patternReader("{ id = 'missing' }", "result === (x.id || 'missing')");
  expect(await check(falsy)).toMatchObject({ verified: [], messages: 'Postcondition failed' });
  expect(run(falsy)({ id: '' })).toBe('');
});

test.each([
  [
    'a renamed field',
    "result === (x.id ?? 'd')",
    "f<T extends Id>(x: T): string { const { id: key = 'd' } = x; return key; }",
  ],
  ['no default', 'result === x.id', 'f<T extends Id>(x: T): string | undefined { const { id } = x; return id; }'],
  [
    'NaN and -0',
    'Object.is(result, x.n ?? 1)',
    'f<T extends { readonly n?: number }>(x: T): number { const { n = 1 } = x; return n; }',
  ],
  [
    'the field at that point',
    "result === (x.id ?? '')",
    "f<T extends Id>(x: T, y: T): string { let z = x; const { id = '' } = z; z = y; return id; }",
  ],
  [
    'a chosen value',
    "result === ((c ? x : y).id ?? '')",
    "f<T extends Id>(x: T, y: T, c: boolean): string { const { id = '' } = c ? x : y; return id; }",
  ],
  [
    'two fields with exchanged names',
    "result === (x.a ?? 'p') + (x.b ?? 'q')",
    "f<T extends { readonly a?: string; readonly b?: string }>(x: T): string { const { a: b = 'p', b: a = 'q' } = x; return b + a; }",
  ],
])('a pattern reads %s', async (_, ensures, code) => {
  const result = await check(`interface Id { readonly id?: string }\n${fn(ensures, code)}`);
  expect(result).toMatchObject({ verified: ['f'], messages: '' });
});

test('a pattern needs a value', async () => {
  const code = (requires: string) =>
    fn('true', 'f<T extends { readonly id?: string }>(x: T | null): number { const {} = x!; return 1; }', requires);
  expect(await check(code('true'))).toMatchObject({ verified: [], messages: 'x can be null' });
  expect(() => run(code('true'))(null)).toThrow(TypeError);
  expect(await check(code('x !== null'))).toMatchObject({ verified: ['f'], messages: '' });
});

const plainNames = 'Name each field in this pattern, without rest elements, nested patterns or computed keys';
test.each([
  ['a rest element', 'const { ...rest } = x;', plainNames],
  ['a computed key', "const { ['id']: id } = x;", plainNames],
  ['a nested pattern', 'const { next: { id } } = x;', plainNames],
  ['a let', "let { id = '' } = x;", 'Names for the fields of an object must be const'],
  [
    'a default that is no literal',
    'const { id = String(1) } = x;',
    'Use a literal or a constant as the default of a scalar field',
  ],
  [
    'a declared type',
    'const { id }: { id?: string } = x;',
    'Omit the type of this pattern. The constraint of the type parameter has the types of the fields',
  ],
  ['an inherited name', "const { toString: s = '' } = x;", 'an absent field can read a member of Object.prototype'],
  ['an accessor', 'const { got } = x;', 'its constraint declares it as a method, an accessor'],
  ['a field that can be null', 'const { nil } = x;', 'a value of the type string|null|undefined is unsupported there'],
])('rejects a pattern with %s', async (_, statement, message) => {
  const { verified, messages } = await check(
    `interface Node { readonly id?: string; readonly nil?: string | null; readonly next: Node; readonly toString?: string; get got(): string }
     ${fn('true', `f<T extends Node>(x: T): number { ${statement} return 1; }`)}`,
  );
  expect(verified).toEqual([]);
  expect(messages).toContain(message);
});

test('an optional number can be read after a test', async () => {
  const code = fn(
    'Object.is(result, x.id ?? 0)',
    'f<T extends { readonly id?: number | undefined }>(x: T): number { return x.id === undefined ? 0 : x.id; }',
  );
  expect(await check(code)).toMatchObject({ verified: ['f'], messages: '' });
});

test('a literal type of a field is not assumed', async () => {
  const { verified, messages } = await check(
    fn(
      'result',
      "f<T extends { readonly kind: 'a' | 'b' }>(x: T): boolean { return x.kind === 'a' || x.kind === 'b'; }",
    ),
  );
  expect(verified).toEqual([]);
  expect(messages).toContain('Postcondition failed');
});

const mapped =
  'its constraint declares it as a method, an accessor or a member of a class, a mapped type or a type with type arguments';
const because = (field: string, why: string) =>
  `Cannot read ${field} of a value of the type parameter T, because ${why}. Declare it in the constraint as a field of type number, int, bigint, boolean or string, as in T extends { readonly id: number }`;

test.each([
  [
    'an optional inherited name',
    'f<T extends { readonly toString?: string }>(x: T): string { return x.toString ?? ""; }',
    because('toString', 'an absent field can read a member of Object.prototype'),
  ],
  [
    'a nested object',
    'f<T extends { readonly at: { readonly x: number } }>(x: T): number { return x.at.x; }',
    because('at', 'its type { readonly x: number; } is not a scalar'),
  ],
  [
    'an array',
    'f<T extends { readonly tags: readonly string[] }>(x: T): number { return x.tags.length; }',
    because('tags', 'its type readonly string[] is not a scalar'),
  ],
  [
    'a narrow numeric type',
    'f<T extends { readonly id: uint8 }>(x: T): number { return x.id; }',
    because('id', 'the type uint8 is unsupported there'),
  ],
  [
    'an accessor',
    'f<T extends Reader>(x: T): number { return x.id; }',
    because(
      'id',
      'its constraint declares it as a method, an accessor or a member of a class, a mapped type or a type with type arguments',
    ),
  ],
  [
    'a member of a class',
    'f<T extends Box>(x: T): number { return x.id; }',
    because(
      'id',
      'its constraint declares it as a method, an accessor or a member of a class, a mapped type or a type with type arguments',
    ),
  ],
  [
    'a field of a union',
    'f<T extends { readonly id: number } | { readonly id: bigint }>(x: T): boolean { return x.id === 0; }',
    'Cannot read a property of a value of the type parameter T. Declare the parameter with an object type that has the fields it reads',
  ],
  ['a field of a mapped type', 'f<T extends Wide>(x: T): number { return x.id; }', because('id', mapped)],
  [
    'a field of a type with type arguments',
    'f<T extends Cell<number>>(x: T): number { return x.id; }',
    because('id', mapped),
  ],
  [
    'a method',
    'f<T extends { id(): number }>(x: T): number { return x.id(); }',
    'Cannot read a property of a value of the type parameter T. Declare the parameter with an object type that has the fields it reads',
  ],
  [
    'a write',
    'f<T extends { id: number }>(x: T): number { x.id = 1; return x.id; }',
    'Assignment only supported for let locals and parameters. Move the field write to a top-level function with a concrete object type',
  ],
])('rejects %s of a type parameter', async (_, code, message) => {
  const { verified, messages } = await check(
    `interface Reader { get id(): number }\nclass Box { id = 0; }\ntype Wide = { [K in keyof { id: int }]: number };\ninterface Cell<V> { readonly id: V }\n${fn('true', code)}`,
  );
  expect(verified).toEqual([]);
  expect(messages).toBe(message);
});

test('a class method cannot read a field of a type parameter', async () => {
  const { verified, messages } = await check(
    `export class Counter {
       n: number = 0;
       /** @ensures Object.is(result, x.n) */
       read<T extends { n: number }>(x: T): number { const before = x.n; this.n = 5; return before; }
     }`,
  );
  expect(verified).toEqual([]);
  expect(messages).not.toBe('');
});

const reader = (type: string) =>
  `${int}/** @ensures Object.is(result, x.id) */
   export function idOf<T extends { readonly id: ${type} }>(x: T): number { return x.id; }\n`;

test('a caller passes its own type parameter on', async () => {
  const result = await check(
    `${int}/** @ensures result === x.id */
     export function idOf<T extends { readonly id: int }>(x: T): int { return x.id; }
     /** @ensures result === y.id */
     export function f<U extends { readonly id: int; readonly name: string }>(y: U): int { return idOf(y); }`,
  );
  expect(result).toMatchObject({ verified: ['idOf', 'f'], messages: '' });
});

test('a caller with an integer field proves nothing from a called function that declares a number', async () => {
  const { verified, messages } = await check(
    `${reader('number')}/** @ensures Object.is(result, y.id) */
     export function f<U extends { readonly id: int }>(y: U): number { return idOf(y); }`,
  );
  expect(verified).toEqual(['idOf']);
  expect(messages).toContain('Postcondition failed');
});

test('a caller has to declare an integer field as the called function does', async () => {
  const wrong = `${reader('int')}/** @ensures Number.isSafeInteger(result) */
     export function f<U extends { readonly id: number }>(y: U): number { return idOf(y); }`;
  const { verified, messages } = await check(wrong);
  expect(verified).toEqual(['idOf']);
  expect(messages).toBe(
    'The type parameter T of idOf declares the field id as an integer, but the constraint of U does not. Declare id as int there too',
  );
  expect(Number.isSafeInteger(run(wrong.replace(int, ''))({ id: 0.5 }))).toBe(false);
});

test.each([
  [
    'a string',
    'f(s: string): number { return lengthOf(s); }',
    'A call gives the type parameter of this value the type string, and the field length of such a value is unknown. Call the function with a value of a type parameter that declares the field',
  ],
])('rejects a call with %s for a type parameter whose field is read', async (_, code, message) => {
  const { verified, messages } = await check(
    `/** @ensures Object.is(result, x.length) */
     export function lengthOf<T extends { readonly length: number }>(x: T): number { return x.length; }
     /** @ensures result >= 0 */
     export function ${code}`,
  );
  expect(verified).toEqual(['lengthOf']);
  expect(messages).toBe(message);
});

test.each([
  ['reads a field', ''],
  [
    'passes the value to a function that reads one',
    '/** @ensures Number.isSafeInteger(result) */\nexport function g<U extends { readonly id: int }>(y: U): number { return f(y); }\n',
  ],
])('no guard is written for a function that %s of a type parameter', async (_, caller) => {
  const path = join(dir, `guard${++index}.ts`);
  writeFileSync(
    path,
    `${fn('Number.isSafeInteger(result)', 'f<T extends { readonly id: int }>(x: T): number { return x.id; }')}${caller}`,
  );
  const { diagnostics, outputs } = await compile([path], { checkedExports: true });
  expect(outputs).toEqual([]);
  expect(diagnostics.map((d) => d.message)).toEqual(
    Array(caller ? 2 : 1).fill(
      'Checked exports cannot check the fields of a value of a type parameter. Declare the parameter with the object type itself',
    ),
  );
});

// The proof of the called function assumes an integer in a field of a type parameter that no argument has, so no call
// checks the constraint of the caller for it.
test.each([
  [
    'a second type parameter',
    'f<V extends { readonly id: int }, T extends { readonly v: V }>(x: T): number { return x.v.id; }',
    'g<W extends { readonly id: number }, U extends { readonly v: W }>(y: U): number { return f(y); }',
    'Cannot read v of a value of the type parameter T, because its type V is another type parameter',
    { v: { id: 0.5 } },
  ],
  [
    'the type parameter that the constraint extends',
    'f<T extends { readonly next: T; readonly id: int }, U extends T & { readonly id: number }>(x: U): number { return x.next.id; }',
    'g<A extends { readonly next: A; readonly id: number }, B extends A & { readonly id: number }>(y: B): number { return f(y); }',
    'Cannot read next of a value of the type parameter U, because its type T is another type parameter',
    { id: 1, next: { id: 0.5 } },
  ],
])('rejects a field whose type is %s', async (_, callee, caller, message, input) => {
  const wrong = `${int}/** @ensures Number.isSafeInteger(result) */\nexport function ${callee}\n/** @ensures Number.isSafeInteger(result) */\nexport function ${caller}\n`;
  const { verified, messages } = await check(wrong);
  expect(verified).toEqual([]);
  expect(messages).toContain(message);
  const g = evaluate(ts.transpileModule(wrong, { compilerOptions: { target: ts.ScriptTarget.ES2022 } }).outputText, 'g')
    .g as (y: object) => number;
  expect(Number.isSafeInteger(g(input))).toBe(false);
});

test('a field of the type of the parameter itself keeps the integer of the constraint over a call', async () => {
  const code = (type: string) =>
    `${int}/** @ensures Number.isSafeInteger(result) */
     export function f<T extends { readonly next: T; readonly id: int }>(x: T): number { return x.next.id; }
     /** @ensures Number.isSafeInteger(result) */
     export function g<A extends { readonly next: A; readonly id: ${type} }>(y: A): number { return f(y); }`;
  expect(await check(code('int'))).toMatchObject({ verified: ['f', 'g'], messages: '' });
  const { verified, messages } = await check(code('number'));
  expect(verified).toEqual(['f']);
  expect(messages).toContain('declares the field id as an integer, but the constraint of A does not');
});

// A value of a type parameter can be the object that another parameter names, so a function that reads a field of
// one cannot change an object, itself or through a function that it calls.
test.each([
  ['assigns to a field', '', 'a.id = before + 1;'],
  [
    'calls a function that assigns to a field',
    '/** @ensures a.id === 7 */\nexport function set7(a: { id: number }): void { a.id = 7; }\n',
    'set7(a);',
  ],
])('a function that reads a field of a type parameter is rejected if it %s of an object', async (_, writer, write) => {
  const code = (statement: string, before = writer) =>
    `${before}/** @ensures result */
     export function f<T extends { id: number }>(x: T, a: { id: number }): boolean {
       const before = x.id;
       ${statement}
       return Object.is(x.id, before);
     }`;
  expect((await check(code(write))).verified).not.toContain('f');
  const same = { id: 1 };
  expect(run(code(write))(same, same)).toBe(false);
  expect(await check(code('const other = a.id;', ''))).toMatchObject({ verified: ['f'], messages: '' });
});

test('a cast of a fresh record to T only exposes fields of its constraint', async () => {
  const source = `type Point = { x:number; y:number };
 /** @ensures Object.is(result.x,p.x) */
 export function clonePoint<T extends Point>(p:T):T {return {x:p.x, y:p.y} as T;}`;
  expect(await check(source)).toMatchObject({ verified: ['clonePoint'], messages: '' });
  expect((await check(source.replace('result.x', 'result.y'))).diagnostics[0]).toMatchObject({
    message: 'Postcondition failed',
    counterexample: expect.any(Object),
  });
  expect((await check(source.replace(', y:p.y', ''))).verified).toEqual([]);
  const more =
    source +
    `
 /** @ensures Object.is(result, p.z) */
 export function extra(p:{x:number;y:number;z:number}):number { return clonePoint(p).z; }`;
  expect((await check(more)).verified).not.toContain('extra');
});

test('a generic spread can drop an inherited property required by the constraint', async () => {
  const source = `type State = { a: number }
 /** @ensures Object.is(result.a, state.a) */
 export function f<T extends State>(state:T):T { const next={...state}; return next; }`;
  const state = Object.create({ a: 3 });
  expect(run(source)(state).a).toBeUndefined();
  const report = await check(source);
  expect(report.verified).toEqual([]);
  expect(report.messages).toContain('enumerable');
});

test('generic fields behind nullable receiver tests', async () => {
  const source = `type Window = { end: number }
/** @ensures window !== null || result === null */
export function current<W extends Window>(window: W | null, now: number): W | null {
  return window && window.end > now ? window : null
}
/** @ensures window !== null || result === null */
export function endOf<W extends Window | null>(window: W): number | null {
  return window?.end ?? null
}`;
  expect((await check(source)).messages).toEqual('');
  expect((await check(source.replaceAll('result === null', 'result !== null'))).verified).toEqual([]);
});

test('generic fields behind a nested null check', async () => {
  const source = `type Reading = { session: { used: number } | null }
/** @ensures reading.session !== null || result === 0 */
export function used<T extends Reading>(reading: T): number {
  return reading.session === null ? 0 : reading.session.used
}`;
  expect((await check(source)).messages).toEqual('');
  expect((await check(source.replace('result === 0', 'result === 1'))).messages).toEqual('Postcondition failed');
});

test('a generic writer proves its update through the constraint', async () => {
  const source = `interface Entry { name: string }
 /** @ensures entry.name === name */
 export const rename = <T extends Entry>(entry: T, name: string): void => {
  entry.name = name
 }`;
  expect(await check(source)).toMatchObject({ messages: '', verified: ['rename'] });
  expect((await check(source.replace('===', '!=='))).messages).toContain('Postcondition failed');

  const narrow = await check(
    source +
      `
  /** @ensures e.name === 'fixed' */
  export function unsafe(e: {name:'fixed'}):void {rename(e,'changed');}`,
  );
  expect(narrow.verified).not.toContain('unsafe');
  expect(narrow.messages).toContain('Field name is given a value of another type');
});
