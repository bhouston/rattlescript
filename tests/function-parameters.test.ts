import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, expect, test } from 'vitest';
import { compile, verify } from '../packages/core/src/verify.js';

const dir = mkdtempSync(join(tmpdir(), 'verifyscript-function-parameters-'));
afterAll(() => rmSync(dir, { recursive: true, force: true }));
let index = 0;
async function check(code: string, ext = 'ts', isolated = false) {
  const path = join(dir, `case${++index}.${ext}`);
  writeFileSync(path, code);
  const { verified, diagnostics } = await verify([path], { isolated });
  return { verified, messages: diagnostics.map((d) => d.message).join('\n') };
}
test('a pure predicate may return undefined', async () => {
  const code = `/**
 * @param {number} value
 * @param {(value: number) => boolean | undefined} predicate
 * @returns {boolean}
 * @pure predicate
 * @ensures result === true || result === false
 */
export function test(value, predicate) {
  return !!predicate(value);
}`;
  const run = (post: string) => check(code.replace('result === true || result === false', post), 'js');
  expect(await check(code, 'js')).toEqual({ verified: ['test'], messages: '' });
  expect(await run('result === (predicate(value) === true)')).toEqual({ verified: ['test'], messages: '' });
  expect(await run('predicate(value) === predicate(value)')).toEqual({ verified: ['test'], messages: '' });
  expect(await run('predicate(value) !== undefined')).toEqual({ verified: [], messages: 'Postcondition failed' });
  expect(await run('result === (predicate(value) !== false)')).toEqual({
    verified: [],
    messages: 'Postcondition failed',
  });
});

const int = "import type { int, uint8 } from '@verifyscript/core';\n";

test.each([
  ['a call', 'f(g: (n: bigint) => bigint, x: bigint): bigint { return g(x); }', 'result === g(x)'],
  ['a number', 'f(g: (n: number) => number, x: number): number { return g(x); }', 'Object.is(result, g(x))'],
  ['an integer', 'f(g: (n: int) => int): int { return g(0) + 0; }', 'Number.isSafeInteger(result)'],
  ['a fraction', 'f(g: (n: number) => number): number { return g(1.5); }', 'Object.is(result, g(1.5))'],
  ['a large number', 'f(g: (n: number) => number): number { return g(1e300); }', 'Object.is(result, g(1e300))'],
  ['a text', 'f(g: (s: string) => string): string { return g("a"); }', 'result === g("a")'],
  ['a truth value', 'f(g: (b: boolean) => boolean): boolean { return g(true); }', 'result === g(true)'],
  ['a string', 'f(g: (s: string) => string, s: string): string { return g(s + ""); }', 'result === g(s)'],
  ['a type parameter', 'f<T>(g: (x: T) => T, x: T): T { return g(g(x)); }', 'Object.is(result, g(g(x)))'],
  ['a void function', 'f<T>(g: (x: T) => void, x: T): T { g(x); return x; }', 'Object.is(result, x)'],
  [
    'a callback',
    'f(xs: readonly string[], g: (x: string) => boolean): boolean { return xs.some((x) => g(x)); }',
    'result === exists(0, xs.length, (i) => g(xs[i]!))',
  ],
  [
    'an array',
    'f(g: (xs: readonly number[]) => boolean, xs: readonly number[]): boolean { return g(xs); }',
    'result === g(xs)',
  ],
])('verifies %s of a pure function', async (_, code, ensures) => {
  const result = await check(`${int}/** @pure g\n * @ensures ${ensures} */\nexport function ${code}\n`);
  expect(result).toEqual({ verified: ['f'], messages: '' });
});

test.each([
  ['another argument', 'f(g: (n: bigint) => bigint, x: bigint): bigint { return g(x + 1n); }', 'result === g(x)'],
  [
    'another function',
    'f(h: (n: bigint) => bigint, g: (n: bigint) => bigint, x: bigint): bigint { return h(x); }',
    'result === g(x)',
  ],
  ['0 and -0', 'f(g: (n: number) => bigint, x: number): bigint { return x === 0 ? g(0) : g(x); }', 'result === g(x)'],
  [
    'the integers 0 and -0',
    'f(g: (n: int) => bigint, x: int): bigint { return x === 0 ? g(0) : g(x); }',
    'result === g(x)',
  ],
  [
    'another array',
    'f(g: (xs: readonly number[]) => boolean, xs: readonly number[], ys: readonly number[]): boolean { return g(ys); }',
    'result === g(xs)',
  ],
  ['a result of NaN', 'f(g: (n: bigint) => number): number { return g(1n); }', 'result === g(1n)'],
  ['a guess', 'f(g: (n: bigint) => bigint): bigint { return g(1n); }', 'result > 0n'],
  [
    'a literal result',
    "f(g: (n: bigint) => 'a' | 'b'): boolean { const x = g(1n); return x === 'a' || x === 'b'; }",
    'result',
  ],
])('rejects %s', async (_, code, ensures) => {
  const { verified, messages } = await check(
    `${int}/** @pure g\n * @pure h\n * @ensures ${ensures} */\nexport function ${code}\n`.replace(
      code.includes('h:') ? '\0' : ' * @pure h\n',
      '',
    ),
  );
  expect(verified).toEqual([]);
  expect(messages).toContain('Postcondition failed');
});

test.each([
  ['', 'f(g: (n: number) => boolean): boolean { return g(1) === g(1); }', 'add @pure g to the contract'],
  ['@pure h', 'f(g: (n: number) => boolean): boolean { return g(1); }', 'add @pure g to the contract'],
  ['@pure g', 'f(g: (n: uint8) => boolean): boolean { return g(1); }', 'The type uint8 is unsupported'],
  [
    '@pure g',
    'f(g: (n: number | null) => boolean): boolean { return g(1); }',
    'number|null is unsupported'.replace('number', 'float64'),
  ],
  [
    '@pure g',
    'f(g: (...n: number[]) => boolean): boolean { return g(...[1]); }',
    'Pass each argument of a rest callback separately',
  ],
  [
    '@pure g',
    'f(xs: readonly number[], g: (n: number) => boolean): boolean { return xs.every(g); }',
    'one inline arrow',
  ],
  ['@pure g', 'f(g: (n: number) => boolean): boolean { return g.call(null, 1); }', 'call is unsupported on a function'],
  [
    '@pure g',
    'f(g: (n: readonly number[]) => boolean): boolean { return g([1]); }',
    'Expected the name of a parameter',
  ],
  [
    '@pure g\n * @pure h',
    'f(g: (n: number) => boolean, h: (n: number) => boolean): boolean { g = h; return g(1); }',
    'Assignment only supported',
  ],
  ['@pure g', 'f(g: (n: number) => boolean): boolean { var g = (n: number) => true; return g(1); }', 'declared again'],
])('refuses %s in %s', async (tag, code, message) => {
  const { verified, messages } = await check(`${int}/** ${tag}\n * @ensures true */\nexport function ${code}\n`);
  expect(verified).toEqual([]);
  expect(messages).toContain(message);
});

const textOf = (body: string, ensures: string) =>
  check(`/** @pure g\n * @ensures ${ensures} */\nexport function f(g: () => number)${body}\n`);

test.each([
  ['String', ': string { return String(g); }', 'result.length >= 0'],
  ['a template', ': string { return `<${g}>`; }', "result.startsWith('<')"],
  ['a stored text', ': boolean { const text = String(g); return text === text; }', 'result'],
  ['a local of its name', ": string { { const g = 'a'; return String(g); } }", "result === 'a'"],
])('gives an unknown text for a function in %s', async (_, body, ensures) => {
  expect(await textOf(body, ensures)).toEqual({ verified: ['f'], messages: '' });
});

test.each([
  ['a known text', ': string { return String(g); }', "result !== ''", 'Postcondition failed'],
  ['equal texts', ': boolean { return String(g) === String(g); }', 'result', 'Postcondition failed'],
  [
    'no error',
    ': boolean { try { const text = String(g); return text === text; } catch { return false; } }',
    'result',
    'Postcondition failed',
  ],
  [
    'its text in a contract',
    ': string { return String(g); }',
    'result === String(g)',
    'only be used in code that runs',
  ],
  ['its value', ': boolean { return g === g; }', 'result', 'g is a function. It can only be called'],
])('refuses %s for a function', async (_, body, ensures, message) => {
  const { verified, messages } = await textOf(body, ensures);
  expect(verified).toEqual([]);
  expect(messages).toContain(message);
});

test.each(['String(g)', '`${g}`', 'source(g)'])('refuses %s when a conversion can change an array', async (text) => {
  // Calling g changes nothing. Its toString can still push an element into xs.
  const result = await check(`/** @pure g */
function source(g: () => number): string { return String(g); }
/** @pure g
 * @ensures result */
export function unchanged(g: () => number, xs: number[]): boolean {
  const before = xs.length;
  const text = ${text};
  return before === xs.length;
}`);
  expect(result.verified).toEqual(['source']);
  expect(result.messages).toContain('Converting a function to text can change state');
});

test('checks what a call passes to a function that takes a function', async () => {
  const source = (argument: string) => `/** @pure g
 * @ensures result === g(1) */
export function inner(g: (n: number) => boolean): boolean { return g(1); }
let calls = 0;
/** @ensures result === false */
export function outer(): boolean { return inner(${argument}); }
`;
  expect(await check(source('(n) => n > 1'))).toEqual({ verified: ['inner', 'outer'], messages: '' });
  // A function that counts its calls is not the same function at each call. See tests/local-functions.test.ts.
  const counting = await check(source('(n) => n > calls++'));
  expect(counting.verified).toEqual(['inner']);
  expect(counting.messages).toContain('A function inside a function cannot assign');
});

const every = (argument: string) => `/**
 * @template T
 * @param {readonly T[]} array
 * @param {(value: T, index: number, array: readonly T[]) => boolean} predicate
 * @returns {boolean}
 * @pure predicate
 * @ensures result === array.every((v, i) => predicate(v, i, array))
 */
export function arrayEvery(array, predicate) {
  var index = -1,
    length = array == null ? 0 : array.length;
  /** @invariant index >= 0 && index <= length
   * @invariant forall(0, index, (k) => predicate(array[k], k, array)) */
  while (++index < length) {
    if (!predicate(array[index], ${argument}, array)) {
      return false;
    }
  }
  return true;
}
`;
test.each([false, true])('checks a loop that calls a function, isolated: %s', async (isolated) => {
  expect(await check(every('index'), 'js', isolated)).toEqual({ verified: ['arrayEvery'], messages: '' });
  expect((await check(every('0'), 'js', isolated)).verified).toEqual([]);
});

test('a contract function keeps its meaning beside a parameter of its name', async () => {
  const code = `/** @param {(a: number, b: number, c: (i: number) => boolean) => boolean} forall
 * @pure forall
 * @ensures forall(0, 1, (i) => i === 5) */
export function f(forall) {}
`;
  expect((await check(code, 'js', true)).verified).toEqual([]);
  expect((await check(code, 'js')).verified).toEqual([]);
});

test('a loop counter can only be -0 if it starts as one', async () => {
  const code = (start: string, step: string) => `${int}/** @requires n >= 0 && n < 100
 * @ensures !Object.is(result, -0) */
export function f(n: int, from: int): int {
  let i: int = ${start};
  /** @invariant i >= -100 && i <= 100 */
  while (i < n) i = ${step};
  return i;
}
`;
  expect((await check(code('0', 'i + 1'))).verified).toEqual(['f']);
  expect((await check(code('from > 0 ? 0 : from < 0 ? 0 : from', 'i + 1'))).verified).toEqual([]);
  expect((await check(code('-1', '-i - 0 > 0 ? -0 : i + 1'))).verified).toEqual([]);
});

test('a union of function types has no single result type', async () => {
  const union = '((x: number) => int) | ((x: number) => number)';
  const { verified, messages } = await check(
    `${int}/** @pure g\n * @ensures Number.isInteger(result) */\nexport function f(g: ${union}): number { return g(1); }`,
  );
  expect(verified).toEqual([]);
  expect(messages).toContain('needs one signature');
});

test('words can follow the name of a pure function', async () => {
  const code = `/** @pure g has no effects
 * @ensures result === g(x) */
export function f(g: (x: bigint) => bigint, x: bigint): bigint { return g(x); }`;
  expect(await check(code)).toEqual({ verified: ['f'], messages: '' });
});

test('a function with its own contract is passed by its body', async () => {
  const code = `/** @ensures Object.is(result, value) */
export function identity(value: number): number { return value; }
/** @ensures result > k */
export const weak = (k: bigint): bigint => { return k + 1n; };
/** @ensures result === k + 1n */
export function wrong(k: bigint): bigint { return k; }
/** @ensures result > k && result < k */
export function never(k: bigint): bigint { return k; }
/** @requires k > 0n */
export function positive(k: bigint): bigint { return k; }
/** @ensures result >= k */
export function steps(k: bigint): bigint { if (k > 3n) return k + 1n; return k; }
/** @pure f
 * @ensures Object.is(result, f(x)) */
export function apply(f: (x: number) => number, x: number): number { return f(x); }
/** @pure f
 * @ensures result === f(x) */
export function big(f: (x: bigint) => bigint, x: bigint): bigint { return f(x); }
/** @ensures Object.is(result, x) */
export function user(x: number): number { return apply(identity, x); }
`;
  const calls: [string, string, string][] = [
    // The body says more than the contract, and a contract that does not hold says nothing.
    ['weak', 'result === x + 1n', ''],
    ['wrong', 'result === x', ''],
    ['wrong', 'result === x + 1n', 'Postcondition failed'],
    ['never', 'false', 'Postcondition failed'],
    ['positive', 'result === x', 'positive has a @requires, and nothing proves it for the calls in the function'],
    ['steps', 'result >= x', 'so its body has to be one expression, or one return of an expression'],
  ];
  const uses = calls.map(
    ([name, claim], i) =>
      `/** @ensures ${claim} */\nexport function f${i}(x: bigint): bigint { return big(${name}, x); }\n`,
  );
  const { verified, messages } = await check(code + uses.join(''));
  expect(verified).toContain('user');
  for (const [i, [name, claim, problem]] of calls.entries()) {
    expect(verified.includes(`f${i}`), `${name}: ${claim}`).toBe(!problem);
    expect(messages).toContain(problem);
  }
});

const takers = `import type { float32, int, uint8 } from '@verifyscript/core';
interface Methods { any(k: number): number }
/** @pure f
 * @ensures Object.is(result, f(x)) */
export function ap(f: (k: number) => number, x: number): number { return f(x); }
/** @pure f
 * @ensures Object.is(result, f(x)) */
export function on(f: (k: number) => number, x: number): number { return ap(f, x); }
/** @pure f
 * @ensures Object.is(result, f(x)) */
export function whole(f: (k: int) => number, x: int): number { return f(x); }
/** @pure f
 * @ensures Object.is(result, f(x)) */
export function loose(f: Methods['any'], x: number): number { return f(x); }
/** @pure f
 * @ensures Object.is(result, f(x)) */
export function gen<T>(f: (k: T) => number, x: T): number { return f(x); }
/** @ensures result <= 255 */
export function low(k: uint8): number { return k; }
export function bare(k: uint8): number { return k; }
export function lowInt(k: int): number { return k; }
export function single(k: float32): number { return k; }
export function bit(k: 0 | 1): number { return k; }
/** @numeric int
 * @ensures Number.isInteger(result) */
export function integers(k: number): number { return k; }
export function num(k: number): number { return k; }
export function maybe(k: number | null): number { return k ?? 1; }
export function other(k: number = 3): number { return k; }
export function poly<T>(k: T): T { return k; }
`;

test('a passed function takes every argument that the function type allows', async () => {
  const narrow = (type: string, all: string) =>
    `k has the type ${type} here, and the parameter f of CALLEE allows every ${all}`;
  const calls: [string, string, string?][] = [
    ['ap(low, 300)', 'result === 300', narrow('uint8', 'number')],
    ['ap(bare, 300)', 'result === 300', narrow('uint8', 'number')],
    ['on(low, 300)', 'result === 300', narrow('uint8', 'number')],
    ['whole(low, 300)', 'result === 300', narrow('uint8', 'int')],
    ['gen(low, 300)', 'result === 300', 'k has the type uint8 here, and the parameter f of gen allows 300'],
    ['ap(lowInt, 0.5)', 'result === 0.5', narrow('int', 'number')],
    ['ap(integers, 0.5)', 'result === 0.5', narrow('int', 'number')],
    ['ap(single, 0.1)', 'result === 0.1', narrow('float32', 'number')],
    // TypeScript compares the parameters of a method in both directions.
    ['loose(bit, 300)', 'result === 300', narrow('0 | 1', 'number')],
    ['ap((k: uint8) => k, 300)', 'result === 300', narrow('uint8', 'number')],
    ['ap((k: uint8 | null) => k ?? 1, 300)', 'result === 300', narrow('uint8', 'number')],
    ['ap((k: number): uint8 => k, 300)', 'result === 300', 'Conversion to int requires a safe integer'],
    ['ap(other, 300)', 'result === 300', 'needs simple required parameters, and k is optional'],
    ['ap(poly, 300)', 'result === 300', 'passed to a checked function cannot have type parameters'],
    ['ap(num, 300)', 'result === 300'],
    ['ap(maybe, 300)', 'result === 300'],
    ['whole(num, 300)', 'result === 300'],
    ['whole(lowInt, 300)', 'result === 300'],
    ['ap((k: number) => k, 300)', 'result === 300'],
  ];
  // One file for each call, because equal messages on one line of the callee would hide each other.
  for (const [call, claim, problem] of calls) {
    const { verified, messages } = await check(
      `${takers}/** @ensures ${claim} */\nexport function use(): number { return ${call}; }\n`,
    );
    expect(verified.includes('use'), call).toBe(!problem);
    if (problem) expect(messages).toContain(problem.replace('CALLEE', call.split('(')[0]!));
  }
});

test('a function type gives its callers the range that it names', async () => {
  const { verified, messages } = await check(`${int}
/** @pure f */
export function byte(f: (k: uint8) => number, x: number): number { return f(x); }
/** @pure f */
export function whole(f: (k: int) => number, x: number): number { return f(x); }
/** @pure f */
export function bytes(f: (k: number) => uint8, x: number): number { return f(x); }
/** @pure f
 * @ensures Number.isInteger(result) */
export function ints(f: (k: number) => int, x: number): number { return f(x); }
/** @ensures result === 0.5 */
export function use(): number { return ints((k) => k, 0.5); }
`);
  expect(verified).toEqual(['ints']);
  expect(messages.split('The type uint8 is unsupported in the type of a function parameter')).toHaveLength(3);
  expect(messages.split('Conversion to int requires a safe integer')).toHaveLength(3);
});

test('narrower parameters are refused in JavaScript and in safe-integer mode', async () => {
  const js = `/** @pure f
 * @param {(k: number) => number} f
 * @param {number} x
 * @returns {number}
 * @ensures result === f(x) */
export function ap(f, x) { return f(x); }
/** @param {import('@verifyscript/core').uint8} k
 * @returns {number}
 * @ensures result <= 255 */
export function low(k) { return k; }
/** @returns {number}
 * @ensures result === 300 */
export function use() { return ap(low, 300); }
`;
  const path = join(dir, 'narrow.js');
  writeFileSync(path, js);
  const { verified, diagnostics } = await verify([path], { numericMode: 'safe-integer' });
  expect(verified.toSorted()).toEqual(['ap', 'low']);
  expect(diagnostics.map((d) => d.message).join()).toContain('the parameter f of ap allows every int');
  const mixed = await check(js.replace('result === f(x)', 'Object.is(result, f(x))'), 'js');
  expect(mixed.verified.toSorted()).toEqual(['ap', 'low']);
  expect(mixed.messages).toContain('the parameter f of ap allows every number');
  // The type of k stands in a comment on the whole function, where the parameter does not show it.
  const cast = await check(
    js
      .replace('result === f(x)', 'Object.is(result, f(x))')
      .replace('ap(low, 300)', 'ap(/** @type {Low} */ ((k) => k), 300)')
      .concat("/** @callback Low\n * @param {import('@verifyscript/core').uint8} k\n * @returns {number} */\n"),
    'js',
  );
  expect(cast.verified.toSorted()).toEqual(['ap', 'low']);
  expect(cast.messages).toContain('Write the type of k on the parameter itself');
});

test('a function parameter is passed on only where it takes every argument', async () => {
  const code = `interface M { any(k: number): number; bit(k: 0 | 1): number; str(k: string): number; ab(k: 'a' | 'b'): number }
/** @pure f
 * @ensures Object.is(result, f(x)) */
export function m(f: M['any'], x: number): number { return f(x); }
/** @pure f
 * @ensures Object.is(result, f(x)) */
export function ms(f: M['str'], x: string): number { return f(x); }
/** @pure f
 * @ensures Object.is(result, f(x)) */
export function gen<T>(f: (k: T) => number, x: T): number { return f(x); }
/** @pure f
 * @ensures Object.is(result, f(x)) */
export function same(f: M['any'], x: number): number { return m(f, x); }
/** @pure f
 * @ensures Object.is(result, f(x)) */
export function sameT<T>(f: (k: T) => number, x: T): number { return gen(f, x); }
/** @pure f */
export function wider(f: (k: number) => number): number { return bits(f); }
/** @pure f */
export function bits(f: (k: 0 | 1) => number): number { return f(1); }
/** @pure f */
export function method(f: M['bit']): number { return m(f, 300); }
/** @pure f */
export function plain(f: (k: 0 | 1) => number): number { return m(f, 300); }
/** @pure f */
export function text(f: (k: 'a' | 'b') => number): number { return ms(f, 'zz'); }
/** @pure f */
export function param<T extends number>(f: (k: T) => number, x: T): number { return m(f, 300); }
/** @pure f */
export function big(f: (k: bigint) => number): number { return gen(f, 1n); }
`;
  const { verified, messages } = await check(code);
  expect(verified.toSorted()).toEqual(['big', 'bits', 'gen', 'm', 'ms', 'same', 'sameT', 'wider']);
  expect(messages.split('k has the type 0 | 1 here, and the parameter f of m allows every number')).toHaveLength(3);
  expect(messages).toContain('k has the type "a" | "b" here, and the parameter f of ms allows every string');
  expect(messages).toContain('k has the type T here, and the parameter f of m allows every number');
  const other = await check(`${int}/** @pure f */
export function m(f: (k: number) => number, x: number): number { return f(x); }
/** @pure f */
export function whole(f: (k: int) => number): number { return m(f, 300); }
`);
  expect(other.verified).toEqual(['m']);
  expect(other.messages).toContain('its type is the type of the parameter f of m');
});

// TypeScript compares the function with the type that callers see, and the body passes what its own type allows.
const seen = `interface M { any(k: number): number; bit(k: 0 | 1): number }
interface P { (k: 0 | 1): number; tag?: 1 }
interface Two { (k: 0 | 1): number; (k: 0 | 1, z: 1): number }
/** @ensures result <= 1 */
export function bit(k: 0 | 1): number { return k; }
export function num(k: number): number { return k; }
`;
const contract = '/** @pure f\n * @ensures Object.is(result, f(300)) */\n';
const body = `(f: M['any']): number { return f(300); }`;
const narrowBit = 'k has the type 0 | 1 here, and the parameter f of run allows every number';
test.each([
  ['any', `export function run(f: any): number;\n${contract}export function run${body}`],
  ['an interface', `export function run(f: P): number;\n${contract}export function run${body}`],
  ['a union', `export function run(f: P | M['bit']): number;\n${contract}export function run${body}`],
  ['a type parameter', `export function run<F>(f: F): number;\n${contract}export function run${body}`],
  [
    'a type parameter with a constraint',
    `export function run<F extends M['bit']>(f: F): number;\n${contract}export function run${body}`,
  ],
  ['several signatures', `export function run(f: Two): number;\n${contract}export function run${body}`],
  ['a constant with a type', `${contract}export const run: (f: P) => number = (f: M['any']) => f(300);`],
  ['a constant that takes any', `${contract}export const run: (f: any) => number = (f: M['any']) => f(300);`],
])('compares a passed function with the implementation behind %s', async (_, run) => {
  const uses = `
/** @ensures result === 300 */
export function use(): number { return run(bit); }
/** @ensures result === 300 */
export function wide(): number { return run(num); }
/** @pure f */
export function on(f: (k: 0 | 1) => number): number { return run(f); }
/** @pure f
 * @ensures Object.is(result, f(300)) */
export function onWide(f: (k: number) => number): number { return run(f); }
`;
  const { verified, messages } = await check(seen + run + uses);
  expect(verified.toSorted()).toEqual(['bit', 'num', 'onWide', 'run', 'wide']);
  expect(messages.split(narrowBit)).toHaveLength(3);
});

test('compares a passed function with the implementation behind an @overload', async () => {
  const { verified, messages } = await check(
    `/** @typedef {{ any(k: number): number }} M */
/** @param {0 | 1} k
 * @returns {number}
 * @ensures result <= 1 */
export function bit(k) { return k; }
/** @param {number} k
 * @returns {number} */
export function num(k) { return k; }
/** @overload
 * @param {any} f
 * @returns {number} */
/** @pure f
 * @param {M['any']} f
 * @returns {number}
 * @ensures Object.is(result, f(300)) */
export function run(f) { return f(300); }
/** @returns {number}
 * @ensures result === 300 */
export function use() { return run(bit); }
/** @returns {number}
 * @ensures result === 300 */
export function wide() { return run(num); }
/** @pure f
 * @param {(k: 0 | 1) => number} f
 * @returns {number} */
export function on(f) { return run(f); }
`,
    'js',
  );
  expect(verified.toSorted()).toEqual(['bit', 'num', 'run', 'wide']);
  expect(messages.split(narrowBit)).toHaveLength(3);
});

test('a type parameter behind an overload can be any type that it allows', async () => {
  const { verified, messages } = await check(`${seen}
export function gen(f: (k: 0 | 1) => number, x: number): number;
/** @pure f
 * @ensures Object.is(result, f(x)) */
export function gen<T>(f: (k: T) => number, x: T): number { return f(x); }
export function some(f: any, x: number): number;
/** @pure f
 * @ensures Object.is(result, f(x)) */
export function some<T extends number>(f: (k: T) => number, x: T): number { return f(x); }
/** @ensures result === 300 */
export function a(): number { return gen(bit, 300); }
/** @ensures result === 300 */
export function b(): number { return some(bit, 300); }
/** @ensures result === 300 */
export function c(): number { return some(num, 300); }
`);
  expect(verified.toSorted()).toEqual(['bit', 'c', 'gen', 'num', 'some']);
  expect(messages.split('does not say what T is in the type of f')).toHaveLength(3);
});

test('a generic callback must take every input that contributes to the same type parameter', async () => {
  const shared = `${int}
  export function low(k: uint8): number { return k; }
  /** @pure f
   * @ensures Object.is(result, f(x)) */
  export function gen<T>(f: (k: T) => number, x: T): number { return f(x); }
  /** @pure f
   * @ensures Object.is(result, f(y)) */
  export function gen2<T>(f: (k: T) => number, x: T, y: T): number { return f(y); }`;
  const good = await check(`${shared}
  /** @ensures result === x */
  export function use(x: uint8): number { return gen(low, x); }
  /** @ensures result === x */
  export function arrow(x: uint8): number { return gen((k: uint8) => k, x); }
  /** @ensures result === y */
  export function both(x: uint8, y: uint8): number { return gen2(low, x, y); }
  /** @ensures result === 255 */
  export function literal(x: uint8): number { return gen2(low, x, 255); }`);
  expect(good.messages).toBe('');
  expect(good.verified).toEqual(expect.arrayContaining(['use', 'arrow', 'both', 'literal']));
  for (const args of ['x, y', 'y, x', 'x, 256']) {
    const bad = await check(
      shared +
        `
    /** @ensures true */
    export function wide(x: uint8, y: int): number { return gen2(low, ${args}); }`,
    );
    expect(bad.verified, args).not.toContain('wide');
    expect(bad.messages, args).toContain('k has the type uint8 here');
  }
});

test('pure callback pair projections keep each item distinct', async () => {
  const source = `/**
 * @param {(x: number) => readonly [number, number]} fn
 * @param {number} seed
 * @returns {number}
 * @pure fn
 * @ensures Object.is(result, fn(seed)[0])
 */
export function first(fn, seed) {
  const pair = fn(seed);
  return pair[0];
}`;
  expect(await check(source, 'js')).toEqual({ verified: ['first'], messages: '' });
  expect((await check(source.replace('pair[0]', 'pair[1]'), 'js')).verified).toEqual([]);
});

test('pure callback pair items can have different sorts', async () => {
  expect(
    await check(`/** @pure fn
    * @ensures result === fn(seed)[1] */
    export function second(fn:(x:string)=>readonly [boolean,string],seed:string):string {
      const pair = fn(seed);
      return pair[1];
    }`),
  ).toEqual({ verified: ['second'], messages: '' });
});

test.each([
  'isMissing(iteratee?: ((value: number) => unknown) | [string, number])',
  'isMissing<T extends object>(iteratee?: ((value: T) => boolean) | keyof T)',
])('a callback or a key or tuple can be absent in %s', async (signature) => {
  const code = `/** @ensures result === (iteratee === undefined) */
export function ${signature}: boolean { return iteratee === undefined; }`;
  expect(await check(code)).toEqual({ verified: ['isMissing'], messages: '' });
  expect(await check(code.replace('result ===', 'result !=='))).toEqual({
    verified: [],
    messages: 'Postcondition failed',
  });
});

test('a tuple alternative does not grant a callable contract', async () => {
  const code = `/** @ensures true */
export function run(f: (() => boolean) | [string, number]): boolean {
  return typeof f === 'function' ? f() : false;
}`;
  expect((await check(code)).messages).toContain('Only direct calls');
});

test.each([
  [
    'a result',
    'iteratee',
    'same(a: number, b: number, iteratee: (value: number) => unknown): boolean { return iteratee(a) === iteratee(b); }',
    'iteratee(a) === iteratee(b)',
  ],
  [
    'two arguments',
    'compare',
    'equal(a: any, b: any, compare: (x: any, y: any) => boolean): boolean { return compare(a, b); }',
    'compare(a, b)',
  ],
])('a pure callback takes unknown values for %s', async (_, name, fn, expected) => {
  const code = `/** @pure ${name}
 * @ensures result === (${expected}) */
export function ${fn}`;
  expect(await check(code)).toEqual({ verified: [fn.split('(')[0]], messages: '' });
  expect(await check(code.replace('result ===', 'result !=='))).toEqual({
    verified: [],
    messages: 'Postcondition failed',
  });
});

test('unknown callback arguments can be distinct and unknown results can be NaN', async () => {
  const code = `/** @pure f
 * @ensures result */
export function same(a: any, b: any, f: (x: any) => unknown): boolean { return f(a) === f(b); }`;
  expect(await check(code)).toEqual({ verified: [], messages: 'Postcondition failed' });
  expect(await check(code.replace('f(a) === f(b)', 'Object.is(f(a), f(a))'))).toEqual({
    verified: ['same'],
    messages: '',
  });
  expect(await check(code.replace('f(b)', 'f(a)'))).toEqual({ verified: [], messages: 'Postcondition failed' });
});

test('read function metadata as declared scalar fields', async () => {
  const code = `/** @ensures result === fn.name */
export const nameOf = (fn: Function): string => fn.name
/** @ensures result === (handler.length > 1) */
export const isMiddleware = (handler: (...args: unknown[]) => unknown): boolean => handler.length > 1`;
  expect(await check(code)).toEqual({ verified: ['nameOf', 'isMiddleware'], messages: '' });
  expect((await check(code.replaceAll('result ===', 'result !=='))).verified).toEqual([]);
});

test('get a string or Function in a class', async () => {
  const source = `export class Node {
  tag: string | Function = 'a'
  /** @ensures true */
  get type(): string | Function { return this.tag }
}`;
  expect(await check(source)).toMatchObject({ messages: '' });
  expect((await check(source.replace('@ensures true', '@ensures false'))).verified).toEqual([]);
});

test('reading metadata does not authorize calling an unchecked handler', async () => {
  expect(
    (
      await check(`/** @ensures true */
export function invoke(handler:()=>number):number {return handler.length>1?1:handler();}`)
    ).verified,
  ).toEqual([]);
});

test('calls omit trailing optional arguments of a pure function', async () => {
  const code = `type Translate = (key: string, fallback: string, options?: object) => string
/** @pure translate
 * @ensures implies(ready, result === null)
 */
export function note(ready: boolean, translate: Translate): string | null {
  return ready ? null : translate('note', 'Not ready')
}`;
  expect(await check(code)).toEqual({ verified: ['note'], messages: '' });
  expect(await check(code.replace('=== null', '!== null'))).toEqual({ verified: [], messages: 'Postcondition failed' });
  expect((await check(code.replace("'Not ready'", "'Not ready', {}"))).messages).toContain('Pass exactly the 2');
  expect(
    await check(
      code +
        `
/** @pure t
 * @ensures result === null */
export function caller(t: Translate): string | null { return note(true, t); }`,
    ),
  ).toEqual({ verified: ['note', 'caller'], messages: '' });
});

test('a generic handler is a value without a proof of its calls', async () => {
  const code = `type Handler = <T>(value: T) => T
/** @ensures result === text */
export const apply = (text: string, handler: Handler): string => (handler === undefined ? text : text)`;
  expect(await check(code)).toEqual({ verified: ['apply'], messages: '' });
  expect(await check(code.replace('result === text', 'result !== text'))).toEqual({
    verified: [],
    messages: 'Postcondition failed',
  });
  expect(await check(code.replace('result === text', "typeof handler === 'function'"))).toEqual({
    verified: ['apply'],
    messages: '',
  });
  expect(await check(code.replace('result === text', 'handler === undefined'))).toEqual({
    verified: [],
    messages: 'Postcondition failed',
  });
  expect((await check(code.replace('? text : text', '? text : handler(text)'))).messages).toContain(
    'Only direct calls',
  );
});

const holder = `/**
 * @param {((value: number) => number) & { placeholder: string }} func
 * @returns {string}
 * @ensures field: result === func.placeholder
 */
export function getHolder(func) {
  return func.placeholder;
}`;

test('a function with a declared property can supply a record field', async () => {
  expect(await check(holder, 'js')).toEqual({ verified: ['getHolder'], messages: '' });
  const path = join(dir, 'function-field.js');
  writeFileSync(path, holder.replace('===', '!=='));
  const bad = await verify([path]);
  expect(bad.verified).toEqual([]);
  expect(bad.diagnostics).toMatchObject([
    { message: 'Postcondition failed', line: 4, clause: 'field', counterexample: expect.any(Object) },
  ]);
});

test.each(['func(1);', 'func.placeholder = "other";'])(
  'a function whose data is read does not permit %s',
  async (statement) => {
    const code = holder.replace('return func.placeholder;', statement + ' return func.placeholder;');
    const report = await check(code, 'js');
    expect(report.verified).toEqual([]);
    expect(report.messages).toContain('needs one signature');
  },
);

test('a checked export requires data properties on a callable value', async () => {
  const path = join(dir, 'checked-function-field.js');
  writeFileSync(path, holder);
  const report = await compile([path], { checkedExports: true });
  expect(report.diagnostics).toEqual([]);
  const { getHolder } = await import(
    /* @vite-ignore */ 'data:text/javascript,' + encodeURIComponent(report.outputs[0]!.javascript)
  );
  expect(getHolder(Object.assign(() => 0, { placeholder: 'here' }))).toBe('here');
  for (const bad of [
    { placeholder: 'here' },
    () => 0,
    Object.defineProperty(() => 0, 'placeholder', { get: () => 'here' }),
  ])
    expect(() => getHolder(bad)).toThrow('invalid argument');
});
