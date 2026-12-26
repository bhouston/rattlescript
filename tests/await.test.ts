import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import ts from 'typescript';
import { afterAll, expect, test } from 'vitest';
import { compile, verify, verifyWithTests } from '../packages/core/src/verify.js';
import { evaluate } from './adversarial-helpers.js';

const dir = mkdtempSync(join(tmpdir(), 'rattlescript-await-'));
afterAll(() => rmSync(dir, { recursive: true, force: true }));
let id = 0;
function fixture(text: string, ext = 'ts') {
  const file = join(dir, `case${++id}.${ext}`);
  writeFileSync(file, text);
  return file;
}
async function check(text: string, ext = 'ts') {
  const { verified, mayThrow, diagnostics } = await verify([fixture(text, ext)]);
  return { verified, mayThrow, diagnostics, messages: diagnostics.map((d) => d.message) };
}
/** The functions of a module, as Node runs them. */
const run = (text: string, ...names: string[]) =>
  evaluate(ts.transpile(text, { target: ts.ScriptTarget.ES2022 }), ...names);

const balance = `
/** @ensures result >= 0n */
export async function balance(p: Promise<bigint>): Promise<bigint> {
  const raw = await p;
  return raw > 0n ? raw : 0n;
}`;

test('the contract of an async function describes the value that it is fulfilled with', async () => {
  expect(await check(balance)).toMatchObject({ verified: ['balance'], mayThrow: ['balance'], messages: [] });
  const { balance: compiled } = run(balance, 'balance');
  expect(await compiled(Promise.resolve(-5n))).toBe(0n);
  expect(await compiled(Promise.resolve(7n))).toBe(7n);
});

test('a JavaScript file declares the promise in JSDoc', async () => {
  const source = `
/**
 * @param {Promise<bigint>} p
 * @returns {Promise<bigint>}
 * @ensures result >= 0n
 */
export async function balance(p) {
  const raw = await p;
  return raw > 0n ? raw : 0n;
}`;
  expect(await check(source, 'js')).toMatchObject({ verified: ['balance'], messages: [] });
  const wrong = source.replace('raw > 0n ? raw : 0n', 'raw');
  expect(await check(wrong, 'js')).toMatchObject({ verified: [], messages: ['Postcondition failed'] });
  expect(await run(wrong, 'balance').balance(Promise.resolve(-1n))).toBe(-1n);
});

const positive = `
/** @requires x > 0n
 * @ensures result > 0n */
export async function positive(x: bigint): Promise<bigint> {
  await null;
  return x;
}`;

// Each wrong program has a twin that is right. Node runs the wrong one with `args` and gets a result that is not `holds`.
test.each([
  [
    'the value of a promise is any value of its type',
    `/** @ensures result >= 0n */
    export async function f(p: Promise<bigint>): Promise<bigint> { return await p; }`,
    `/** @ensures result >= 0n */
    export async function f(p: Promise<bigint>): Promise<bigint> { const v = await p; return v < 0n ? -v : v; }`,
    'Postcondition failed',
    () => [Promise.resolve(-1n)],
    (r: bigint) => r >= 0n,
  ],
  [
    'a returned promise gives its value, like return await',
    `/** @ensures result !== 0 */
    export async function f(p: Promise<number>): Promise<number> { return p; }`,
    `/** @ensures result === 1 || result === 0 */
    export async function f(p: Promise<boolean>): Promise<number> { return (await p) ? 1 : 0; }`,
    'Postcondition failed',
    () => [Promise.resolve(0)],
    (r: number) => r !== 0,
  ],
  [
    'two promises can have different values',
    `/** @ensures result */
    export async function f(p: Promise<bigint>, q: Promise<bigint>): Promise<boolean> { return (await p) === (await q); }`,
    `/** @ensures result */
    export async function f(p: Promise<bigint>, q: Promise<bigint>): Promise<boolean> { const a = await p; await q; return a === a; }`,
    'Postcondition failed',
    () => [Promise.resolve(1n), Promise.resolve(2n)],
    (r: boolean) => r,
  ],
  [
    'await of a value that is no promise gives the value',
    `/** @ensures result === x + 1n */
    export async function f(x: bigint): Promise<bigint> { const v = await x; return v; }`,
    `/** @ensures result === x */
    export async function f(x: bigint): Promise<bigint> { const v = await x; return v; }`,
    'Postcondition failed',
    () => [1n],
    (r: bigint) => r === 2n,
  ],
  [
    'the result of an awaited call has only the guarantees of the callee',
    `${positive}
    /** @requires x > 0n
     * @ensures result > 1n */
    export async function f(x: bigint): Promise<bigint> { return await positive(x); }`,
    `${positive}
    /** @requires x > 0n
     * @ensures result > 0n */
    export async function f(x: bigint): Promise<bigint> { const v = await positive(x); return v; }`,
    'Postcondition failed',
    () => [1n],
    (r: bigint) => r > 1n,
  ],
  [
    'an awaited call has to meet the precondition of the callee',
    `${positive}
    /** @ensures result > 0n */
    export async function f(x: bigint): Promise<bigint> { return positive(x); }`,
    `${positive}
    /** @requires x > 5n
     * @ensures result > 0n */
    export async function f(x: bigint): Promise<bigint> { return positive(x); }`,
    'Precondition failed calling positive',
    () => [0n],
    (r: bigint) => r > 0n,
  ],
  [
    'a rejected promise reaches the catch',
    `/** @ensures result === 1n */
    export async function f(p: Promise<bigint>): Promise<bigint> { try { await p; return 1n; } catch { return 0n; } }`,
    `/** @ensures result === 1n || result === 0n */
    export async function f(p: Promise<bigint>): Promise<bigint> { try { await p; return 1n; } catch { return 0n; } }`,
    'Postcondition failed',
    () => [Promise.reject(new Error('no'))],
    (r: bigint) => r === 1n,
  ],
  [
    'a rejected promise skips the rest of the try block and runs finally',
    `/** @ensures result === 2 */
    export async function f(p: Promise<bigint>): Promise<number> {
      let seen = 0;
      try { try { await p; seen = 1; } finally { seen = seen + 1; } } catch { return seen; }
      return seen;
    }`,
    `/** @ensures result === 2 || result === 1 */
    export async function f(p: Promise<bigint>): Promise<number> {
      let seen = 0;
      try { try { await p; seen = 1; } finally { seen = seen + 1; } } catch { return seen; }
      return seen;
    }`,
    'Postcondition failed',
    () => [Promise.reject(new Error('no'))],
    (r: number) => r === 2,
  ],
  [
    'a rejected call reaches the catch',
    `${positive}
    /** @ensures result === 1n */
    export async function f(x: bigint): Promise<bigint> { try { await check(x); return 1n; } catch { return 0n; } }
    /** @ensures result > 0n */
    async function check(x: bigint): Promise<bigint> { await null; if (x <= 0n) throw new RangeError('x'); return x; }`,
    `${positive}
    /** @ensures result === 1n || result === 0n */
    export async function f(x: bigint): Promise<bigint> { try { await check(x); return 1n; } catch { return 0n; } }
    /** @ensures result > 0n */
    async function check(x: bigint): Promise<bigint> { await null; if (x <= 0n) throw new RangeError('x'); return x; }`,
    'Postcondition failed',
    () => [0n],
    (r: bigint) => r === 1n,
  ],
] as const)('%s', async (_, wrong, right, message, args, holds) => {
  const failed = await check(wrong);
  expect(failed.verified).not.toContain('f');
  expect(failed.messages).toEqual([message]);
  expect(failed.diagnostics[0]).toHaveProperty('counterexample');
  // Node agrees: the promise is fulfilled, and its value breaks the contract.
  const result = await run(wrong, 'f').f(...args());
  expect((holds as (r: unknown) => boolean)(result)).toBe(false);
  const passed = await check(right);
  expect(passed.messages).toEqual([]);
  expect(passed.verified).toContain('f');
});

test('each await of one promise gives a value of its own', async () => {
  const same = `
/** @ensures result === 0n */
export async function f(p: Promise<bigint>): Promise<bigint> { const a = await p; const b = await p; return a - b; }`;
  const failed = await check(same);
  expect(failed).toMatchObject({ verified: [], messages: ['Postcondition failed'] });
  expect(failed.diagnostics[0]).toHaveProperty('counterexample');
  // Node agrees: a subclass of Promise can have a then that answers differently each time.
  class Counting extends Promise<bigint> {
    count = 0n;
    // oxlint-disable-next-line unicorn/no-thenable -- the test needs an object that replaces then
    override then<A, B>(done?: ((value: bigint) => A | PromiseLike<A>) | null): Promise<A | B> {
      return Promise.resolve(this.count++).then(done);
    }
  }
  expect(await run(same, 'f').f(new Counting(() => {}))).toBe(-1n);
  const once = same.replace('const b = await p;', 'const b = a;');
  expect(await check(once)).toMatchObject({ verified: ['f'], messages: [] });
  // In a loop, each iteration reads a value of its own too.
  const loop = `
/** @ensures result */
export async function f(p: Promise<bigint>): Promise<boolean> {
  const first = await p;
  let i = 0;
  let same = true;
  /** @invariant same */
  while (i < 2) { const next = await p; same = same && next === first; i++; }
  return same;
}`;
  expect((await check(loop)).verified).toEqual([]);
  expect(await run(loop, 'f').f(new Counting(() => {}))).toBe(false);
});

test('only a function that can be rejected is listed as one that may throw', async () => {
  const report = await check(`${positive}
/** @ensures result > 0n */
export async function waits(p: Promise<bigint>): Promise<bigint> { const v = await p; return v > 0n ? v : 1n; }
/** @ensures result > 0n */
export async function calls(): Promise<bigint> { return await positive(1n); }`);
  expect(report).toMatchObject({ verified: ['positive', 'waits', 'calls'], mayThrow: ['waits'], messages: [] });
});

test('a loop in an async function needs a measure that decreases', async () => {
  const loop = `
/** @ensures result === 3 */
export async function f(p: Promise<number>): Promise<number> {
  let i = 0;
  while (i < 3) { await p; i++; }
  return i;
}`;
  expect(await check(loop)).toMatchObject({ verified: ['f'], messages: [] });
  const { messages } = await check(loop.replace(' i++;', ''));
  expect(messages).toEqual([expect.stringContaining('Loop measure did not strictly decrease')]);
});

test('a module variable read before and after an await is not known to be the same', async () => {
  const source = `
let counter = 0;
export function bump(): void { counter++; }
/** @ensures result */
export async function f(p: Promise<number>): Promise<boolean> {
  const before = counter;
  await p;
  return counter === before;
}`;
  const report = await check(source);
  expect(report.verified).toEqual([]);
  expect(report.messages).toContain(
    'counter is a module variable that can change. Declare it with const, or pass its value as a parameter',
  );
  // Node agrees: other code runs while the function waits.
  const { f, bump } = run(source, 'f', 'bump');
  const result = f(Promise.resolve(1));
  bump();
  expect(await result).toBe(false);
});

test.each([
  ['an object', 'o: { n: number }', 'o.n', (o: { n: number }) => o.n++, { n: 1 }, 'o'],
  ['an array', 'xs: number[]', 'xs.length', (xs: number[]) => xs.push(1), [1], 'xs'],
])('%s read before and after an await is not known to be the same', async (_, param, read, change, value, name) => {
  const source = `
/** @ensures result */
export async function f(${param}): Promise<boolean> {
  const before = ${read};
  await null;
  return ${read} === before;
}`;
  const report = await check(source);
  expect(report.verified).toEqual([]);
  expect(report.messages).toEqual([
    `Other code can change an object or an array while an async function waits, so ${name} is unsupported here. Its parameters and locals can be numbers, bigints, booleans and strings, which can be null or undefined, and a parameter can be a promise of one`,
  ]);
  const result = run(source, 'f').f(value);
  (change as (v: unknown) => void)(value);
  expect(await result).toBe(false);
});

test('a call that is not awaited has none of the guarantees of the callee', async () => {
  const source = `
/** @ensures result === x && result > 5n */
export async function big(x: bigint): Promise<bigint> { await null; if (x <= 5n) throw new RangeError('x'); return x; }
/** @ensures result > 5n */
export async function f(x: bigint): Promise<bigint> { big(x); return x; }`;
  const report = await check(source);
  expect(report.verified).toEqual(['big']);
  expect(report.messages).toEqual([
    'big is an async function, so this call gives a promise. Read its value with await big(x)',
  ]);
  // Node agrees: the caller goes on although the callee is rejected.
  const { f } = run(source.replace('big(x); return', 'big(x).catch(() => 0n); return'), 'f');
  expect(await f(0n)).toBe(0n);
  // With await, the rejection ends the caller too.
  expect(await check(source.replace('big(x); return', 'await big(x); return'))).toMatchObject({
    verified: ['big', 'f'],
    mayThrow: ['big', 'f'],
    messages: [],
  });
});

test('a returned promise in a try statement is unsupported, because no catch sees its rejection', async () => {
  const source = `
/** @ensures result >= 0n */
export async function g(x: bigint): Promise<bigint> { await null; if (x < 0n) throw new RangeError('x'); return x; }
/** @ensures result >= 0n */
export async function f(x: bigint): Promise<bigint> { try { return g(x); } catch { return 0n; } }`;
  const report = await check(source);
  expect(report.verified).toEqual(['g']);
  expect(report.messages).toEqual([
    'return g(x) in a try statement does not wait for the promise, so a catch does not see its rejection. Write return await g(x)',
  ]);
  // Node agrees: the block is left before the promise is rejected, so the catch does not run and f is rejected.
  // As a call that reaches the catch, f would be verified and not listed as a function that may throw.
  await expect(run(source, 'f').f(-1n)).rejects.toThrow('x');
  // With await the catch runs, and the function cannot be rejected.
  const right = source.replace('return g(x)', 'return await g(x)');
  expect(await check(right)).toMatchObject({ verified: ['g', 'f'], mayThrow: ['g'], messages: [] });
  expect(await run(right, 'f').f(-1n)).toBe(0n);

  // The same holds for a parameter, and for a try statement that has only a finally block.
  const parameter = `
/** @ensures result >= 0n */
export async function f(p: Promise<bigint>): Promise<bigint> { try { return p; } catch { return 0n; } }`;
  expect(await check(parameter)).toMatchObject({
    verified: [],
    messages: [
      'return p in a try statement does not wait for the promise, so a catch does not see its rejection. Write return await p',
    ],
  });
  await expect(run(parameter, 'f').f(Promise.reject(new Error('no')))).rejects.toThrow('no');
  const awaitedParameter = parameter.replace('return p;', 'const v = await p; return v < 0n ? 0n : v;');
  expect(await check(awaitedParameter)).toMatchObject({ verified: ['f'], messages: [] });
  expect(await run(awaitedParameter, 'f').f(Promise.reject(new Error('no')))).toBe(0n);
  const last = source.replace('catch { return 0n; }', 'finally { }');
  expect((await check(last)).messages).toEqual([expect.stringContaining('return g(x) in a try statement')]);
});

const wrap = (body: string, params = 'p: Promise<number>') => `
/** @ensures result === 1 */
export async function f(${params}): Promise<number> { ${body} }`;
const one = `
/** @ensures result === 1 */
export async function one(): Promise<number> { return 1; }`;

test.each([
  [
    'Promise.all',
    wrap('const [x] = await Promise.all([p]); return 1;'),
    'Other code can change an object or an array while an async function waits, so [x] is unsupported here',
  ],
  [
    'Promise.all as a value',
    wrap('await Promise.all([p]); return 1;'),
    'Unsupported await of Promise.all([p]). Await a parameter of the type Promise<T>, a call of a checked async function, or a value that is not an object',
  ],
  ['then', wrap('return await p.then(() => 1);'), 'Unsupported await of p.then(() => 1)'],
  ['then in a return', wrap('return p.then(() => 1);'), 'Unsupported library method Promise.then'],
  ['for await', wrap('for await (const x of [p]) return 1; return 1;'), 'for await is unsupported'],
  [
    'an async arrow function',
    'export const f = async (x: number): Promise<number> => x;',
    'Unsupported top-level statement: an async arrow function. Declare it as async function with a name',
  ],
  [
    'an async function inside a function',
    wrap('return [1].map(async (y) => y).length;'),
    'An async function inside a checked function is unsupported. Declare it at the top level',
  ],
  [
    'an async method',
    'export class C {\n/** @returns {Promise<number>}\n * @ensures result === 1 */\nasync m() { return 1; } }',
    'Expected a unique synchronous instance method C.m',
  ],
  [
    'await at the top level',
    one + '\nawait one();',
    'Unsupported top-level statement: await at the top level. It runs when the module loads and is not checked. Move it to another file',
  ],
  ['a thenable', wrap('await p; return 1;', 'p: PromiseLike<number>'), 'so p is unsupported here'],
  [
    'an object with then',
    wrap('await { then(r: (v: number) => void) { r(1); } }; return 1;', 'x: number'),
    'so r is unsupported here',
  ],
  ['a value of any type', wrap('await p; return 1;', 'p: unknown'), 'so p is unsupported here'],
  [
    'a type parameter',
    wrap('await p; return 1;', 'p: number').replace('f(', 'f<T>('),
    'Type parameters are unsupported in an async function, because a value of such a type can be a promise',
  ],
  ['a promise of a promise', wrap('await p; return 1;', 'p: Promise<Promise<number>>'), 'found Promise'],
  [
    'a promise that can be null',
    wrap('await p; return 1;', 'p: Promise<number | null>'),
    'A promise of a value of the type float64|null is unsupported. Use number, bigint, boolean or string',
  ],
  [
    'a promise in a local',
    one + wrap('const q = one(); return await q;', 'x: number'),
    'Only a parameter can hold a promise. Read the value with await, as in const q = await ...',
  ],
  ['a promise as a value', wrap('return p === p ? 1 : 1;'), 'p is a promise. Read its value with await p'],
  [
    'await in a loop test',
    wrap('while ((await p) > 0) return 1; return 1;'),
    'A promise can be read only in a statement of the async function itself, not in a contract, a loop test or a callback',
  ],
  [
    'a call of an async function in a function that is not async',
    one + '\n/** @ensures result === 1 */\nexport function f(): number { one(); return 1; }',
    'one is an async function, so this call gives a promise. Read its value with await one()',
  ],
  [
    'a call of a function that takes a promise',
    wrap('return await p;') + wrap('return await f(p);').replace('f(p:', 'g(p:'),
    'Calls to functions with a promise parameter are unsupported',
  ],
  [
    'an async function that returns an object',
    '/** @ensures true */\nexport async function f(x: number): Promise<{ x: number }> { return { x }; }',
    'An async function can only return a number, a bigint, a boolean, a string, null, undefined or nothing',
  ],
  [
    '@trusted on an async function',
    '/** @trusted\n * @ensures result > 0 */\nexport async function f(x: number): Promise<number> { return x; }',
    'Cannot trust f: @trusted is unsupported on an async function',
  ],
  [
    'overloads of an async function',
    'export async function f(x: number): Promise<number>;\nexport async function f(x: string): Promise<string>;\n/** @ensures true */\nexport async function f(x: number | string): Promise<number | string> { return x; }',
    'Overloads are unsupported on an async function. Write one signature',
  ],
  [
    'a result type that is an alias of a promise',
    'type Later = Promise<number>;\n/** @ensures result === 1 */\nexport async function f(): Later { return 1; }',
    'Write the result type of an async function as Promise<T>',
  ],
] as const)('%s is unsupported', async (_, source, message) => {
  const report = await check(source, source.includes('class C') ? 'js' : 'ts');
  expect(report.verified.filter((name) => name !== 'one')).toEqual([]);
  expect(report.messages.join('\n')).toContain(message);
});

test('an async function in a .rts file is unsupported', async () => {
  const report = await check('export async function f(x: bigint): Promise<bigint> { return x; }', 'rts');
  expect(report.verified).toEqual([]);
  expect(report.messages).toEqual([
    'Unsupported top-level statement: an async function in a .rts file. Declare it in a .ts or .js file',
  ]);
});

test('a counterexample of an async function gives no regression test, and no export is guarded', async () => {
  const wrong =
    '/** @ensures result > x */\nexport async function f(x: bigint): Promise<bigint> { await null; return x; }';
  const { tests, generation } = await verifyWithTests([fixture(wrong)], join(dir, 'generated.test.js'));
  expect(tests).toBeUndefined();
  expect(generation.reasons.map(({ reason }) => reason)).toEqual(['unsupported-declaration']);
  const { diagnostics } = await compile([fixture(balance)], { checkedExports: true });
  expect(diagnostics.map((d) => d.message)).toEqual([
    'Checked exports do not support async functions. Check it without --checked-exports',
  ]);
});
