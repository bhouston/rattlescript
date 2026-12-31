import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, expect, test } from 'vitest';
import { compile, verify } from '../packages/core/src/verify.js';

const dir = mkdtempSync(join(tmpdir(), 'verifyscript-typed-constants-'));
afterAll(() => rmSync(dir, { recursive: true, force: true }));
let count = 0;
async function check(text: string, ext = 'ts', library?: string) {
  const id = count++;
  const files = [join(dir, `case${id}.${ext}`)];
  writeFileSync(files[0]!, text.replaceAll('LIB', `./library${id}.js`));
  if (library) {
    files.push(join(dir, `library${id}.ts`));
    writeFileSync(files[1]!, library);
  }
  const { verified, diagnostics } = await verify(files);
  return { verified, messages: diagnostics.map((d) => d.message) };
}
const ok = (...verified: string[]) => ({ verified, messages: [] });
const cannotRead = (reason: string) => ({
  verified: [],
  messages: [expect.stringContaining(`because ${reason}. Write`)],
});

// Each function has a contract that holds and one that does not.
test.each([
  [
    'a generic array',
    'type List<T> = (xs: readonly T[]) => number;',
    'List<bigint>',
    '(xs) => xs.length',
    'result === xs.length',
    'result > xs.length',
  ],
  ['a function type', '', '(x: bigint) => bigint', '(x) => x', 'result === x', 'result > x'],
  ['an alias', 'type F = (x: bigint) => bigint;', 'F', '(y) => y', 'result === y', 'result > y'],
  ['an interface', 'interface F { (x: bigint): bigint }', 'F', '(x) => x', 'result === x', 'result > x'],
  ['an imported type', "import type { F } from 'LIB';", 'F', '(x) => x', 'result === x', 'result > x'],
  [
    'a generic alias',
    'type G<T, U> = (x: T, y: U) => U;',
    'G<string, bigint>',
    '(x, y) => y',
    'result === y',
    'result > y',
  ],
  [
    'another function',
    'function g(x: bigint): bigint { return x; }',
    'typeof g',
    '(x) => x',
    'result === x',
    'result > x',
  ],
  ['a method of the library', '', "Math['abs']", '(x) => (x > 0 ? x : 1)', 'result > 0', 'result > 1'],
  ['a parameter for this', '', '(this: Date, x: bigint) => bigint', '(x) => x', 'result === x', 'result > x'],
  ['fewer parameters', '', '(x: bigint, y: string) => bigint', '(x) => x', 'result === x', 'result > x'],
  ['a block', '', '(x: bigint) => bigint', '(x) => { return x; }', 'result === x', 'result > x'],
  [
    'an array',
    '',
    '(xs: readonly bigint[]) => number',
    '(xs) => xs.length',
    'result === xs.length',
    'result > xs.length',
  ],
  ['a pattern', 'interface P { readonly x: bigint }', '(p: P) => bigint', '({ x }) => x', 'result === x', 'result > x'],
  [
    'an optional parameter',
    '',
    '(x?: bigint) => bigint',
    '(x) => x ?? 0n',
    'x !== undefined || result === 0n',
    'x !== undefined',
  ],
  [
    'literals',
    '',
    '(x?: 0 | 1) => boolean',
    '(x) => x === 1',
    'x === 0 || x === 1 || x === undefined',
    'x === 0 || x === 1',
  ],
  ['a default', '', '(x?: bigint) => bigint', '(x = 5n) => x', 'result === x', 'result === 5n'],
  [
    'a parameter with a default',
    '',
    '(x: bigint) => bigint',
    '(x, y = 0n) => x + y',
    'result === x + y',
    'result === x',
  ],
  [
    'a result that is wider than the body',
    '',
    '() => bigint | undefined',
    '() => 1n',
    'result === 1n',
    'result === undefined',
  ],
  [
    'a result that is wider than the function says',
    '',
    '() => bigint | undefined',
    '(): bigint => 1n',
    'result === 1n',
    'result === 2n',
  ],
])('the type of a constant can be %s', async (_, before, type, arrow, right, wrong) => {
  const code = (clause: string) => `${before}\n/** @ensures ${clause} */\nexport const f: ${type} = ${arrow};`;
  const library = before.includes('LIB') ? 'export type F = (x: bigint) => bigint;' : undefined;
  expect(await check(code(right), 'ts', library)).toEqual(ok(...(type === 'typeof g' ? ['g', 'f'] : ['f'])));
  expect((await check(code(wrong), 'ts', library)).messages).toEqual(['Postcondition failed']);
});

test.each([
  [
    'overloads',
    `interface GetName { (first: string): string; (first: string, last: string): string }
/** @ensures short: implies(last === undefined, result === first) */
export const f: GetName = (first: string, last?: string): string => (last === undefined ? first : first + ' ' + last)`,
    "f('a')",
  ],
  [
    'a rest parameter',
    `type Merge = (...paths: string[]) => string
/** @ensures short: implies(base === undefined, result === '')
 * @ensures provided: implies(base !== undefined, result === base) */
export const f: Merge = (base?: string, ...rest: string[]): string => base ?? ''`,
    "f('a', 'b', 'c')",
  ],
])('an explicitly typed implementation of %s', async (_, code, call) => {
  expect(await check(code)).toEqual(ok('f'));
  expect((await check(code.replace('result ===', 'result !=='))).messages).toEqual(['Postcondition failed']);
  expect(
    await check(code + `\n/** @ensures result === 'a' */\nexport function g(): string { return ${call}; }`),
  ).toEqual(ok('f', 'g'));
});

test('calls use the contract', async () => {
  const code = (post: string, call: string) => `/**
 * @requires x > 0n
 * @ensures result > x
 */
const next: (x: bigint, y: bigint) => bigint = (x) => x + 1n;
/** @ensures ${post} */
export function f(): bigint { return ${call}; }`;
  const fewer = code('true', 'next(1n, 2n)');
  expect((await check(fewer)).messages).toEqual([
    'The implementation of next takes fewer arguments, although its type takes more',
  ]);
  const one = (post: string, call: string) => code(post, call).replace(', y: bigint', '');
  expect(await check(one('result > 1n', 'next(1n)'))).toEqual(ok('next', 'f'));
  expect((await check(one('result > 2n', 'next(1n)'))).messages).toEqual(['Postcondition failed']);
  expect((await check(one('true', 'next(0n)'))).messages).toEqual(['Precondition failed calling next']);
});

test('a caller sees the wider result', async () => {
  const code = (post: string, own: string) => `/** @ensures result !== undefined */
const one: () => bigint | undefined = ()${own} => 1n;
/** @ensures ${post} */
export function f(): bigint { return one() ?? 0n; }
export function g(): bigint { return one(); }`;
  for (const own of ['', ': bigint'])
    expect((await check(code('true', own))).messages).toEqual([expect.stringContaining('TS2322')]);
  const correct = (post: string, own: string) => code(post, own).split('\n').slice(0, -1).join('\n');
  for (const own of ['', ': bigint']) {
    expect(await check(correct('true', own))).toEqual(ok('one', 'f'));
    expect((await check(correct('result === 0n', own))).messages).toEqual(['Postcondition failed']);
  }
});

const names = "import type { int, uint8 } from '@verifyscript/core';\n";
test('numeric types keep their meaning', async () => {
  const code = (type: string, arrow: string) => `${names}type T<A> = (x: A) => A;\nexport const f: ${type} = ${arrow};`;
  for (const type of ['(x: uint8) => uint8', '(this: void, x: uint8) => uint8', 'T<uint8>']) {
    expect(await check(code(type, '(x) => x'))).toEqual(ok('f'));
    expect((await check(code(type, '(x) => x + 1'))).messages).toEqual(['Return type invariant failed: uint8']);
    const caller = '\nexport function g(y: number): number { return f(y); }';
    expect((await check(code(type, '(x) => x') + caller)).verified).toEqual(['f']);
    // The function takes and returns any number, so nothing would check the type.
    for (const own of ['(x: number): uint8 => 1', '(x: uint8): number => x'])
      expect((await check(code(type, own))).messages).toEqual([
        'The function does not state this type, so uint8 has no effect here. Write it on the function',
      ]);
  }
  const pair = (type: string, own: string) =>
    `${names}type P<A = uint8> = (x: readonly A[], y: [A, uint8] | A) => number;
export const f: ${type} = (x: readonly ${own}[]) => x.length;`;
  expect((await check(pair('P<int>', 'int'))).messages).toEqual([
    'The function does not state this type, so uint8 has no effect here. Write it on the function',
  ]);
  expect((await check(pair('P', 'number'))).messages).toEqual([
    'The function does not state this type, so uint8 has no effect here. Write it on the function',
  ]);
  // The function never reads the value of a parameter that it does not have.
  expect(await check(code('(x: number, y: int) => number', '(x) => x'))).toEqual(ok('f'));
  expect((await check(code('(x: number, y: int) => number', '(x, ...rest: number[]) => x'))).verified).toEqual([]);
});

// The range holds for the values that are there.
test.each([
  ['x: readonly uint8[] | null', 'x !== null && x.length > 0 ? x[0]! : 0', 'x!.length', 'null', 'x can be null'],
  ['x?: readonly uint8[]', 'x?.length ? x[0]! : 0', 'x!.length', 'undefined', 'x can be undefined'],
  [
    'x: readonly (uint8 | null)[]',
    'x.length > 0 ? (x[0] ?? 0) : 0',
    'x.length > 0 ? x[0]! : 0',
    '[null]',
    'can be null',
  ],
])('a range in an array with missing values: (%s) => number', async (param, body, unsafe, none, message) => {
  const code = (post: string, own = `(x) => (${body})`, more = '') =>
    `${names}/** @ensures ${post} */\nexport const f: (${param}) => number = ${own};\n${more}`;
  const inside = 'result >= 0 && result <= 255 && Number.isInteger(result)';
  const type = param.slice(param.indexOf(':') + 2);
  // The range belongs to f's parameter. Keep the local wide to exercise the check at the call.
  const call = (arg: string, local = type.replace('uint8', 'int')) =>
    code(inside, undefined, `export function g(n: int): number { const k: ${local} = ${arg}; return f(k); }`);
  expect(await check(call('[n]', type))).toEqual({
    verified: ['f'],
    messages: [expect.stringContaining('cannot enforce the range of uint8')],
  });
  expect(await check(call(none === '[null]' ? none : '[7]'))).toEqual(ok('f', 'g'));
  expect(await check(call('[n]'))).toMatchObject({ verified: ['f'], messages: ['Precondition failed calling f'] });
  if (none !== '[null]') expect(await check(call('[7]').replace('f(k)', `f(${none})`))).toEqual(ok('f', 'g'));
  expect(await check(code('result <= 254'))).toEqual({ verified: [], messages: ['Postcondition failed'] });
  expect(await check(code('true', `(x) => (${unsafe})`))).toEqual({
    verified: [],
    messages: [expect.stringContaining(message)],
  });
  // The function takes any number, so nothing would check the type.
  expect((await check(code('true', `(x?: readonly (number | null)[] | null): number => 0`))).messages).toEqual([
    'The function does not state this type, so uint8 has no effect here. Write it on the function',
  ]);
});

const numeric = "import type { uint8 } from '@verifyscript/core';\n";
const makers = `${numeric}type F<T> = (x: number) => T;\ninterface B<T> { (x: number): T }\n`;
test.each([
  ['an alias', 'type G = F<uint8>;'],
  ['two aliases', 'type H<T> = F<T>;\ntype G = H<uint8>;'],
  ['an alias of a type argument', 'type U = uint8;\ntype G = F<U>;'],
  ['a base interface', 'interface G extends B<uint8> {}'],
  ['a member', "interface M<T> { a: (x: number) => T }\ntype G = M<uint8>['a'];"],
  ['a method', "declare class M<T> { a(x: number): T }\ntype G = M<uint8>['a'];"],
  ['a type that is calculated', 'type G = NonNullable<F<uint8> | null>;'],
  ['a result of a function', 'declare function make(): F<uint8>;\ntype G = ReturnType<typeof make>;'],
  ['a constant', 'declare const g: F<uint8>;\ntype G = typeof g;'],
])('a numeric type behind %s is not ignored', async (_, before) => {
  const hidden = 'The function does not state this type, so uint8 has no effect here. Write it on the function';
  const code = (result: string) => `${makers}${before}\nexport const f: G = (x): ${result} => x;`;
  expect(await check(code('number'))).toEqual({ verified: [], messages: [hidden] });
  expect((await check(code('number').replaceAll('uint8>', 'number>').replace('= uint8', '= number'))).verified).toEqual(
    ['f'],
  );
  expect((await check(code('uint8'))).messages).toEqual(['Conversion to int requires a safe integer']);
  const library = `${makers}${before}`.replaceAll(/^(?=type|interface|declare)/gm, 'export ');
  expect(await check("import type { G } from 'LIB';\nexport const f: G = (x): number => x;", 'ts', library)).toEqual({
    verified: [],
    messages: [hidden],
  });
});

test('a numeric type of a JavaScript function', async () => {
  const code = (result: string) =>
    `/** @param {number} x @returns {uint8} */\nfunction g(x) { return 1; }\n/**\n * @type {typeof g}${result} */\nexport const f = (x) => x;`;
  expect((await check(code(''), 'js')).verified).toEqual(['g']);
  expect(await check(code('\n * @param {number} x\n * @returns {number}'), 'js')).toEqual({
    verified: ['g'],
    messages: ['The function does not state this type, so uint8 has no effect here. Write it on the function'],
  });
});

test('a function type of Closure', async () => {
  const code = (type: string, post: string) =>
    `/**\n * @type {${type}}\n * @ensures ${post}\n */\nexport const f = (x) => x;`;
  for (const type of ['function(number): number', 'function(this:string, number): number']) {
    expect(await check(code(type, 'Object.is(result, x)'), 'js')).toEqual(ok('f'));
    expect((await check(code(type, 'result === 1'), 'js')).messages).toEqual(['Postcondition failed']);
  }
});

test('an error for a type in another file is at the function', async () => {
  const files = ['numeric-user.ts', 'numeric-type.ts'].map((name) => join(dir, name));
  writeFileSync(files[1]!, `${names}\n\nexport type F = (x: uint8) => uint8;`);
  writeFileSync(files[0]!, "import type { F } from './numeric-type.js';\nexport const f: F = (x) => x + 1;");
  const { diagnostics } = await verify(files);
  expect(diagnostics).toMatchObject([{ file: files[0], line: 2, message: 'Return type invariant failed: uint8' }]);

  writeFileSync(files[0]!, "import type { F } from './numeric-type.js';\nexport const f: F = (x) => x;");
  const { outputs } = await compile([files[0]!], { checkedExports: true });
  expect(outputs[0]!.javascript).toContain('numeric-user.ts:2:22 f precondition failed');
});

const oneSignature = 'it does not have exactly one call signature';
test.each([
  ['overloads', '{ (x: string): string; (x: number): number }', '(x: any): any => x', oneSignature],
  ['a union', '((x: bigint) => bigint) | undefined', '(x) => x', oneSignature],
  ['any', 'any', '(x: bigint): bigint => x', oneSignature],
  ['type parameters', '<T>(x: T) => T', '(x) => x', 'its signature has type parameters'],
  [
    'a predicate',
    '(x: unknown) => x is string',
    "(x): x is string => typeof x === 'string'",
    'its result is a type predicate',
  ],
  // TypeScript accepts any function here.
  ['an assertion', '(x: unknown) => asserts x is string', '(x) => {}', 'its result is a type predicate'],
  ['a rest parameter', '(...xs: bigint[]) => bigint', '(x, y) => y', 'its rest parameter covers x'],
  ['a nested array', 'List<bigint>', '(xs) => xs.length', 'it does not write the type of xs out'],
  ['a void result', '(x: bigint) => void', '(x) => x', 'its result is void, but the function returns a value'],
  // The parameter of a method can take less than the type says.
  [
    'a narrower parameter',
    "{ m(x: string | bigint): boolean }['m']",
    "(x: string) => x === 'a'",
    'it lets callers pass a value to x that the function does not take',
  ],
])('%s', async (_, type, arrow, reason) => {
  const before = 'type List<T> = (xs: readonly T[][]) => number;\n';
  expect(await check(`${before}export const f: ${type} = ${arrow};`)).toEqual(cannotRead(reason));
});

test('types on the function make up for a type that is not written out', async () => {
  const code = (post: string) =>
    `type List<T> = (xs: readonly T[]) => number;\n/** @ensures ${post} */\nexport const f: List<bigint> = (xs: readonly bigint[]) => xs.length;`;
  expect(await check(code('result === xs.length'))).toEqual(ok('f'));
  expect((await check(code('result > xs.length'))).messages).toEqual(['Postcondition failed']);
});

test('a type in a comment of a JavaScript file', async () => {
  const code = (arrow: string) =>
    `/** @typedef {(x: bigint) => bigint} F */\n/**\n * @type {F}\n * @ensures result === x\n */\nexport const f = ${arrow};`;
  expect(await check(code('(x) => x'), 'js')).toEqual(ok('f'));
  expect((await check(code('(x) => x + 1n'), 'js')).messages).toEqual(['Postcondition failed']);
});

test.each([
  ['function(...bigint): bigint', 'its rest parameter covers x'],
  ['Several', 'it does not write its parameters out'],
])('a comment cannot give a value of a rest parameter with %s', async (type, reason) => {
  const callback = '/** @callback Several\n * @param {...bigint} x\n * @returns {bigint} */\n';
  for (const own of ['', ' * @param {bigint} x\n']) {
    const code = `${callback}/**\n * @type {${type}}\n${own} */\nexport const f = (x) => 1n;`;
    expect(await check(code, 'js')).toEqual(cannotRead(reason));
  }
});

test('contracts on the type, let and satisfies', async () => {
  const beside = '\nexport function g(): bigint { return 1n; }';
  const alias = '/** @ensures result > x */\ntype F = (x: bigint) => bigint;\nexport const f: F = (x) => x;';
  expect((await check(alias)).messages).toEqual([
    'Expected a contract tag on a top-level function or const arrow function',
  ]);
  const f = (type: string) => `import type { F } from 'LIB';\nexport const f: ${type} = (x) => x;`;
  for (const library of [
    '/** @ensures result > x */\nexport type F = (x: bigint) => bigint;',
    'export type F = /** @ensures result > x */ (x: bigint) => bigint;',
    'export interface F {\n  /** @ensures result > x */\n  (x: bigint): bigint;\n}',
    '/** @ensures result > x */\ntype G = (x: bigint) => bigint;\nexport type F = G;',
  ])
    expect((await check(f('F'), 'ts', library)).messages).toContainEqual(
      expect.stringMatching(/^The contract on the type [FG] has no effect here\. Write it on the function$/),
    );
  // The contract of a type that a parameter has is not one of the function.
  const record =
    '/** @ensures result > x */\ntype G = (x: bigint) => bigint;\nexport type F = (x: bigint, g?: G) => bigint;';
  expect((await check(f('F'), 'ts', record)).verified).toEqual(['f']);
  const mutable = `/** @ensures result === x */\nexport let f: (x: bigint) => bigint = (x) => x;${beside}`;
  expect(await check(mutable)).toEqual(ok('f', 'g'));
  expect((await check(mutable.replace('result === x', 'result > x'))).messages).toEqual(['Postcondition failed']);
  const replaced = await check(`${mutable}\nexport function set(): void { f = (x) => x + 1n; }`);
  expect(replaced.verified).toEqual(['g']);
  expect(replaced.messages).toContainEqual(expect.stringContaining('The top-level let f is assigned again'));
  const satisfies = `/** @satisfies {(x: bigint) => bigint} */\nexport const f = (x) => x;${beside}`;
  expect(await check(satisfies.replace('g(): bigint', 'g()'), 'js')).toEqual({
    verified: ['g'],
    messages: ['Unsupported top-level arrow declaration'],
  });
});

test('inside a function, the types stay on the function', async () => {
  for (const body of ['k', '{ if (k > 0n) return k; return k; }']) {
    const code = (type: string, arrow: string) =>
      `export function g(x: bigint): bigint { const f${type} = ${arrow} => ${body}; return f(x); }`;
    expect(await check(code('', '(k: bigint): bigint'))).toEqual(ok('g'));
    expect((await check(code(': (k: bigint) => bigint', '(k)'))).verified).toEqual([]);
  }
});

test('a generic alias instantiates an array of records', async () => {
  const code = `type Interpolate<T> = (items: ReadonlyArray<T>, t: number) => ReadonlyArray<T>;
interface Item { readonly x: number }
/** @ensures same: result.length === items.length */
export const keep: Interpolate<Item> = (items, t) => (t === 0 ? items : items.slice());`;
  expect(await check(code)).toEqual(ok('keep'));
  expect((await check(code.replace('length ===', 'length !=='))).messages).toEqual(['Postcondition failed']);
});
