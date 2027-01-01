import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import ts from 'typescript';
import { afterAll, expect, test } from 'vitest';
import { compile, verify, verifyWithTests } from '../packages/core/src/verify.js';
import { evaluate } from './adversarial-helpers.js';

const dir = mkdtempSync(join(tmpdir(), 'verifyscript-await-'));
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

test.each([
  ['an expression', '=> next(x)', 2n],
  ['an expression with await', '=> (await next(x)) + 1n', 3n],
  ['a block', '=> { const y = await next(x); return y + 1n; }', 3n],
] as const)('an async arrow function with %s is checked', async (_, body, value) => {
  const source = (answer: string) => `
/** @requires x > 0n
 * @ensures result === x + 1n */
const next = async (x: bigint): Promise<bigint> => { await null; return x + 1n; };
/** @requires x > 0n
 * @ensures result === x + ${answer} */
export const f = async (x: bigint): Promise<bigint> ${body};`;
  expect(await check(source(`${value - 1n}n`))).toMatchObject({ verified: ['next', 'f'], messages: [] });
  expect(await check(source(`${value}n`))).toMatchObject({ verified: ['next'], messages: ['Postcondition failed'] });
  expect(await run(source('0n'), 'f').f(1n)).toBe(value);
});

test('an async arrow function without a contract returns a promise from an expression', async () => {
  const source = `
/** @requires x > 0n */
const next = async (x: bigint): Promise<bigint> => x + 1n;
export const p = async (q: Promise<bigint>): Promise<bigint> => q;
export const one = async (): Promise<bigint> => next(1n);
export const all = async (): Promise<bigint[]> => Promise.all([1n, 2n].map((x) => next(x)));
export const none = async (): Promise<bigint> => next(0n);`;
  const { verified, messages } = await check(source);
  expect(verified).toEqual(['next', 'p', 'one', 'all']);
  expect(messages).toEqual(['Precondition failed calling next']);
});

test('an async function that returns nothing can return the promise of a call that gives nothing', async () => {
  const step = `
/** @requires x > 0n */
export async function step(x: bigint): Promise<void> { await null; }
/** @requires x > 0n */
export const later = async (x: bigint): Promise<void> => step(x);
export const waits = async (): Promise<void> => await later(1n);
export async function returns(x: bigint): Promise<void> {
  if (x > 0n) return step(x);
  try { return await later(2n); } catch { return; }
}
/** @requires o.x > 0n
 * @ensures old(o.x) > 0n */
export async function held(o: { x: bigint }): Promise<void> { return step(o.x); }`;
  const good = await check(step);
  expect(good.messages).toEqual([]);
  expect(good.verified).toEqual(['step', 'later', 'waits', 'returns', 'held']);
  const wrong = await check(`${step}
export const zero = async (): Promise<void> => step(0n);
export async function none(x: bigint): Promise<void> { return await later(x); }
/** @requires o.x > 0n */
export async function changed(o: { x: bigint }): Promise<void> { await null; return step(o.x); }`);
  expect(wrong.verified).toEqual(good.verified);
  expect(wrong.messages).toEqual(['step', 'later', 'step'].map((name) => `Precondition failed calling ${name}`));
});

test.each([
  [
    'export async function f(): Promise<void> { try { return g(); } catch { return; } }',
    'return g() in a try statement does not wait for the promise, so a catch does not see its rejection. Write return await g()',
  ],
  ['export const f = async (): Promise<void> => log();', 'Return value does not match the function return type'],
  ['export const f = async (): Promise<void> => void g();', 'Return value does not match the function return type'],
])('a returned value that is no awaited promise is refused where nothing is returned: %s', async (code, message) => {
  const source = `export async function g(): Promise<void> { await null; }\nexport function log(): void {}\n${code}`;
  expect(await check(source)).toMatchObject({ verified: ['g', 'log'], messages: [message] });
});

test('an async arrow function forgets the objects of its caller at an await', async () => {
  const source = (value: string) => `
/** @ensures result === old(o.x) */
export const f = async (o: { x: bigint }): Promise<bigint> => { const x = o.x; await null; return ${value}; };`;
  expect(await check(source('x'))).toMatchObject({ verified: ['f'], messages: [] });
  expect(await check(source('o.x'))).toMatchObject({ verified: [], messages: ['Postcondition failed'] });
  const o = { x: 1n };
  const result = run(source('o.x'), 'f').f(o);
  o.x = 2n;
  expect(await result).toBe(2n);
  const mixed = 'export const f = async (o: { x: bigint }): Promise<bigint> => (await 1n) + o.x;';
  expect((await check(mixed)).messages).toEqual([expect.stringContaining('Other code can change o during this await')]);
});

test('a JavaScript file can have an async arrow function', async () => {
  const source = (result: string) => `
/**
 * @param {bigint} x
 * @returns {Promise<bigint>}
 * @ensures result === x
 */
export const f = async (x) => ${result};`;
  for (const isolated of [false, true]) {
    const right = await verify([fixture(source('x'), 'js')], { isolated });
    expect(right).toMatchObject({ verified: ['f'], diagnostics: [] });
    const wrong = await verify([fixture(source('x + 1n'), 'js')], { isolated });
    expect(wrong).toMatchObject({ verified: [], diagnostics: [{ message: 'Postcondition failed' }] });
  }
});

test('an async arrow function can take its types from the constant', async () => {
  const source = (type: string, ensures: string) => `
type F = ${type};
/** @ensures ${ensures} */
export const f: F = async (x) => x + 1n;
/** @ensures result === 2n */
export async function g(): Promise<bigint> { return await f(1n); }`;
  const type = '(x: bigint) => Promise<bigint>';
  expect(await check(source(type, 'result === x + 1n'))).toMatchObject({ verified: ['f', 'g'], messages: [] });
  const wrong = await check(source(type, 'result === x + 2n'));
  expect(wrong.verified).not.toContain('f');
  expect(wrong.messages).toContain('Postcondition failed');
  expect(await run(source(type, 'true'), 'f').f(1n)).toBe(2n);
  const js = (ensures: string) => `/** @type {${type}}\n * @ensures ${ensures} */\nexport const f = async (x) => x;`;
  expect(await check(js('result === x'), 'js')).toMatchObject({ verified: ['f'], messages: [] });
  expect(await check(js('result > x'), 'js')).toMatchObject({ verified: [], messages: ['Postcondition failed'] });
});

test('the numeric type of a promise in the type of a constant is checked', async () => {
  const f = (fn: string) =>
    `import type { uint8 } from '@verifyscript/core';\nexport const f: (x: number) => Promise<uint8> = ${fn};`;
  expect(await check(f('async (x) => 255'))).toMatchObject({ verified: ['f'], messages: [] });
  expect((await check(f('async (x) => 256'))).messages).toEqual(['Return type invariant failed: uint8']);
  expect((await check(f('async (x: number): Promise<number> => 256'))).messages).toEqual([
    'The function does not state this type, so uint8 has no effect here. Write it on the function',
  ]);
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
  expect(report.verified).not.toContain('f');
  expect(report.messages).toContain('Postcondition failed');
  // Node agrees: other code runs while the function waits.
  const { f, bump } = run(source, 'f', 'bump');
  const result = f(Promise.resolve(1));
  bump();
  expect(await result).toBe(false);
});

const load = `
/** @ensures result === x */
export async function load(x: bigint): Promise<bigint> { await null; return x; }
/** @ensures result >= 0n */
export async function check(x: bigint): Promise<bigint> { await null; if (x < 0n) throw new RangeError('x'); return x; }
type P = { x: bigint };
`;
type Case = [
  name: string,
  /** The parameters, the result type and the body, with the contract before them if it is not `result`. */
  wrong: string,
  right: string,
  message: string,
  args: () => unknown[],
  /** What other code does while the function waits. */
  change: (...args: never[]) => void,
  result?: unknown,
];
const source = (text: string) =>
  load +
  (text.startsWith('/**') ? text : `/** @ensures result */ ${text}`).replace('*/ ', '*/\nexport async function f');
const failed = 'Postcondition failed';
const next = (o: { x: bigint }) => {
  o.x++;
};

// Node runs each wrong program, and what other code does while it waits breaks the contract. Its twin is verified.
test.each<Case>([
  [
    'a field',
    '(o: P): Promise<boolean> { const a = o.x; await load(1n); return a === o.x; }',
    '(o: P): Promise<boolean> { const a = o.x; await load(1n); return a === a; }',
    failed,
    () => [{ x: 1n }],
    next,
  ],
  [
    'a readonly field',
    '(o: { readonly x: bigint }): Promise<boolean> { const a = o.x; await load(1n); return a === o.x; }',
    '(o: { readonly x: bigint }): Promise<boolean> { await load(1n); const a = o.x; return a === o.x; }',
    failed,
    () => [{ x: 1n }],
    next,
  ],
  [
    'the length of an array',
    '(xs: bigint[]): Promise<boolean> { const n = xs.length; await null; return n === xs.length; }',
    '(xs: bigint[]): Promise<boolean> { const n = xs.length; await null; return n <= 4294967295 && xs.length >= 0; }',
    failed,
    () => [[1n]],
    (xs: bigint[]) => void xs.push(1n),
  ],
  [
    'an element of a readonly array',
    '/** @requires xs.length > 0\n * @ensures result */ (xs: readonly bigint[]): Promise<boolean> { const a = xs[0]; await null; return xs.length === 0 || a === xs[0]; }',
    '/** @requires xs.length > 0\n * @ensures result */ (xs: readonly bigint[]): Promise<boolean> { const a = xs[0]; const ys = [...xs]; await null; return a === ys[0]; }',
    failed,
    () => [[1n]],
    (xs: bigint[]) => void (xs[0] = 2n),
  ],
  [
    'an index that was in an array',
    '/** @requires xs.length > 0\n * @ensures result === result */ (xs: readonly bigint[]): Promise<bigint> { await null; return xs[0]! + 1n; }',
    '/** @requires xs.length > 0\n * @ensures result === result */ (xs: readonly bigint[]): Promise<bigint> { await null; return xs.length > 0 ? xs[0]! + 1n : 0n; }',
    'Array index out of bounds',
    () => [[1n]],
    (xs: bigint[]) => void xs.pop(),
    TypeError,
  ],
  [
    'a field that a function inside reads',
    '(o: P): Promise<boolean> { function x(): bigint { return o.x; } const a = x(); await null; return a === x(); }',
    '(o: P): Promise<boolean> { function x(): bigint { return o.x; } await null; const a = x(); return a === x(); }',
    failed,
    () => [{ x: 1n }],
    next,
  ],
  [
    'an entry of a Map',
    "(m: ReadonlyMap<string, bigint>): Promise<boolean> { const had = m.has('a'); await null; return had === m.has('a'); }",
    "(m: ReadonlyMap<string, bigint>): Promise<boolean> { await null; const had = m.has('a'); return had === m.has('a'); }",
    failed,
    () => [new Map()],
    (m: Map<string, bigint>) => void m.set('a', 1n),
  ],
  [
    'a value of a Set',
    '(s: ReadonlySet<bigint>): Promise<boolean> { const had = s.has(1n); await null; return had === s.has(1n); }',
    '(s: ReadonlySet<bigint>): Promise<boolean> { await null; const had = s.has(1n); return had === s.has(1n); }',
    failed,
    () => [new Set()],
    (s: Set<bigint>) => void s.add(1n),
  ],
  [
    'a field of a nested object',
    '(o: { p: P }): Promise<boolean> { const a = o.p.x; await null; return a === o.p.x; }',
    '(o: { p: P }): Promise<boolean> { const a = o.p.x; await null; const b = o.p.x; return a === a && b === o.p.x; }',
    failed,
    () => [{ p: { x: 1n } }],
    (o: { p: { x: bigint } }) => next(o.p),
  ],
  [
    'a field of an object in an array',
    '(xs: readonly P[]): Promise<boolean> { if (xs.length === 0) return true; const a = xs[0].x; await null; return xs.length === 0 || a === xs[0].x; }',
    '(xs: readonly P[]): Promise<boolean> { if (xs.length === 0) return true; await null; if (xs.length === 0) return true; const a = xs[0].x; return a === xs[0].x; }',
    failed,
    () => [[{ x: 1n }]],
    (xs: { x: bigint }[]) => next(xs[0]!),
  ],
  [
    'an object with two names',
    '(o: P, p: P): Promise<boolean> { const a = p.x; await load(o.x); return a === p.x; }',
    '(o: P, p: P): Promise<boolean> { const a = p.x; const b = await load(o.x); return a === a && b === b; }',
    failed,
    () => {
      const o = { x: 1n };
      return [o, o];
    },
    next,
  ],
  [
    'an object that can be null',
    '(o: P | null): Promise<boolean> { if (o === null) return true; const a = o.x; await null; return a === o.x; }',
    '(o: P | null): Promise<boolean> { if (o === null) return true; await null; const a = o.x; return a === o.x; }',
    failed,
    () => [{ x: 1n }],
    next,
  ],
  [
    'a field in a branch that waits',
    '(o: P, c: boolean): Promise<boolean> { const a = o.x; if (c) { await 1; } return a === o.x; }',
    '(o: P, c: boolean): Promise<boolean> { const a = o.x; if (c) { await 1; return true; } return a === o.x; }',
    failed,
    () => [{ x: 1n }, true],
    next,
  ],
  [
    'an array in a branch that waits',
    '(xs: readonly bigint[], c: boolean): Promise<boolean> { const n = xs.length; if (c) { await 1; } else { return n === xs.length; } return n === xs.length; }',
    '(xs: readonly bigint[], c: boolean): Promise<boolean> { const n = xs.length; if (c) { await 1; } else { return n === xs.length; } return n >= 0; }',
    failed,
    () => [[], true],
    (xs: bigint[]) => void xs.push(1n),
  ],
  [
    'a field in a loop that waits',
    '(o: P): Promise<boolean> { const a = o.x; for (let i = 0; i < 2; i++) { if (a !== o.x) return false; await load(1n); } return true; }',
    '(o: P): Promise<boolean> { const a = o.x; for (let i = 0; i < 2; i++) { if (a !== o.x) return true; await load(1n); } return true; }',
    failed,
    () => [{ x: 1n }],
    next,
  ],
  [
    'an invariant about an object',
    '(o: P): Promise<boolean> { const a = o.x; let i = 0;\n/** @invariant i >= 0 && a === o.x */\nwhile (i < 2) { await null; i++; } return a === o.x; }',
    '(o: P): Promise<boolean> { const a = o.x; let i = 0;\n/** @invariant i >= 0 */\nwhile (i < 2) { await null; i++; } return a === a; }',
    'Loop invariant not preserved',
    () => [{ x: 1n }],
    next,
  ],
  [
    'an array that a loop fills while it waits',
    '(xs: readonly bigint[]): Promise<boolean> { let i = 0;\n/** @invariant i >= 0 && i <= xs.length */\nwhile (i < xs.length) { await null; i++; } return i === xs.length; }',
    '(xs: readonly bigint[]): Promise<boolean> { const ys = [...xs]; let i = 0;\n/** @invariant i >= 0 && i <= ys.length */\nwhile (i < ys.length) { await null; i++; } return i === ys.length; }',
    'Loop invariant not preserved',
    () => [[1n]],
    (xs: bigint[]) => void xs.pop(),
  ],
  [
    'a field after a try block that waits',
    '(o: P): Promise<boolean> { const a = o.x; try { await load(1n); } catch { return true; } return a === o.x; }',
    '(o: P): Promise<boolean> { const a = o.x; try { await load(1n); } catch { return true; } return a === a; }',
    failed,
    () => [{ x: 1n }],
    next,
  ],
  [
    'a field in a catch after a rejection',
    '(o: P): Promise<boolean> { const a = o.x; try { await check(-1n); } catch { return a === o.x; } return true; }',
    '(o: P): Promise<boolean> { const a = o.x; try { if (a < 0n) throw new RangeError("x"); } catch { return a === o.x; } await check(-1n); return true; }',
    failed,
    () => [{ x: 1n }],
    next,
  ],
  [
    'an array in a catch after a rejection',
    '(xs: readonly bigint[]): Promise<boolean> { const n = xs.length; try { await check(-1n); } catch { return n === xs.length; } return true; }',
    '(xs: readonly bigint[]): Promise<boolean> { const n = xs.length; try { await check(-1n); } catch { return n >= 0; } return true; }',
    failed,
    () => [[]],
    (xs: bigint[]) => void xs.push(1n),
  ],
  [
    'a field in a finally after a rejection',
    '(o: P): Promise<boolean> { const a = o.x; let same = true; try { try { await check(-1n); } finally { same = a === o.x; } } catch { return same; } return true; }',
    '(o: P): Promise<boolean> { const a = o.x; let same = true; try { try { await check(-1n); } finally { same = a === a; } } catch { return same; } return true; }',
    failed,
    () => [{ x: 1n }],
    next,
  ],
  [
    'a field after a finally block that waits',
    '(o: P): Promise<boolean> { const a = o.x; let n = 0n; try { n = a; } finally { await load(n); } return a === o.x; }',
    '(o: P): Promise<boolean> { const a = o.x; let n = 0n; try { n = a; } finally { await load(n); } return a === n; }',
    failed,
    () => [{ x: 1n }],
    next,
  ],
  [
    'a null check',
    '/** @ensures result === result */ (o: { x: bigint | null }): Promise<bigint> { if (o.x === null) return 0n; await load(1n); return o.x + 1n; }',
    '/** @ensures result === result */ (o: { x: bigint | null }): Promise<bigint> { await load(1n); if (o.x === null) return 0n; return o.x + 1n; }',
    'can be null',
    () => [{ x: 1n }],
    (o: { x: bigint | null }) => void (o.x = null),
    TypeError,
  ],
  [
    'a field that gave a local its value',
    '(o: { x: bigint | null }): Promise<boolean> { let v = o.x; if (v === null) v = await load(1n); return o.x === null || v === o.x; }',
    '(o: { x: bigint | null }): Promise<boolean> { let v = o.x; if (v === null) v = await load(1n); return v !== null; }',
    failed,
    () => [{ x: null }],
    (o: { x: bigint | null }) => void (o.x = 5n),
  ],
  [
    'the tag of a union',
    "/** @ensures result === result */ (s: { kind: 'a'; r: bigint } | { kind: 'b'; w: bigint }): Promise<bigint> { if (s.kind === 'a') { await null; return s.r + 1n; } return 0n; }",
    "/** @ensures result === result */ (s: { kind: 'a'; r: bigint } | { kind: 'b'; w: bigint }): Promise<bigint> { await null; switch (s.kind) { case 'a': return s.r + 1n; case 'b': return s.w; } }",
    'kind',
    () => [{ kind: 'a', r: 1n }],
    (s: { kind: string; r?: bigint }) => {
      s.kind = 'b';
      delete s.r;
    },
    TypeError,
  ],
  [
    'a field during Promise.all',
    '(o: P): Promise<boolean> { const [a] = await Promise.all([load(o.x), load(1n)]); return a === o.x; }',
    '(o: P): Promise<boolean> { const v = o.x; const [a, b] = await Promise.all([load(o.x), load(1n)]); return a === v && b === 1n; }',
    failed,
    () => [{ x: 1n }],
    next,
  ],
  [
    'a field during an empty Promise.all',
    '(o: P): Promise<boolean> { const a = o.x; await Promise.all([]); return a === o.x; }',
    '(o: P): Promise<boolean> { const a = o.x; await Promise.all([]); return a === a; }',
    failed,
    () => [{ x: 1n }],
    next,
  ],
  [
    'a field where a call in Promise.all is rejected',
    '(o: P): Promise<boolean> { const a = o.x; try { await Promise.all([check(-1n), load(1n)]); } catch { return a === o.x; } return true; }',
    '(o: P): Promise<boolean> { const a = o.x; try { await Promise.all([check(-1n), load(1n)]); } catch { return a === a; } return true; }',
    failed,
    () => [{ x: 1n }],
    next,
  ],
  [
    'the length of an array that Promise.all maps',
    '(xs: readonly bigint[]): Promise<boolean> { const ys = await Promise.all(xs.map((x) => load(x))); return ys.length === xs.length; }',
    '(xs: readonly bigint[]): Promise<boolean> { const n = xs.length; const ys = await Promise.all(xs.map((x) => load(x))); return ys.length === n; }',
    failed,
    () => [[1n]],
    (xs: bigint[]) => void xs.push(1n),
  ],
  [
    'an element of an array that Promise.all maps',
    '(xs: readonly bigint[]): Promise<boolean> { const ys = await Promise.all(xs.map((x) => load(x))); return ys.length === 0 || xs.length === 0 || ys[0] === xs[0]; }',
    '(xs: readonly bigint[]): Promise<boolean> { const a = xs.length > 0 ? xs[0]! : 0n; const ys = await Promise.all(xs.map((x) => load(x))); return ys.length === 0 || ys[0] === a; }',
    failed,
    () => [[1n]],
    (xs: bigint[]) => void (xs[0] = 2n),
  ],
  [
    'an object that can be null during Promise.all',
    '(r: { p: P | null }): Promise<boolean> { if (r.p === null) return true; await Promise.all([load(r.p.x)]); return r.p !== null; }',
    '(r: { p: P | null }): Promise<boolean> { if (r.p === null) return true; const v = r.p.x; const [a] = await Promise.all([load(r.p.x)]); return a === v && (r.p === null || r.p.x === r.p.x); }',
    failed,
    () => [{ p: { x: 1n } }],
    (r: { p: unknown }) => void (r.p = null),
  ],
  [
    'an optional read that Promise.all gets',
    '(r: { p: P | null }): Promise<boolean> { const [a, b] = await Promise.all([load(r.p?.x ?? 0n), r.p?.x]); return a === (r.p?.x ?? 0n) && b === b; }',
    '(r: { p: P | null }): Promise<boolean> { const v = r.p?.x; const [a, b] = await Promise.all([load(r.p?.x ?? 0n), r.p?.x]); return a === (v ?? 0n) && b === v; }',
    failed,
    () => [{ p: { x: 1n } }],
    (r: { p: unknown }) => void (r.p = null),
  ],
  [
    'an optional read of each object that Promise.all maps',
    '(rs: readonly { p: P | null }[]): Promise<boolean> { const ys = await Promise.all(rs.map((r) => load(r.p?.x ?? 0n))); return ys.length === 0 || rs.length === 0 || ys[0] === (rs[0]!.p?.x ?? 0n); }',
    '(rs: readonly { p: P | null }[]): Promise<boolean> { const v = rs.length > 0 ? rs[0]!.p?.x ?? 0n : 0n; const ys = await Promise.all(rs.map((r) => load(r.p?.x ?? 0n))); return ys.length === 0 || ys[0] === v; }',
    failed,
    () => [[{ p: { x: 1n } }]],
    (rs: { p: unknown }[]) => void (rs[0]!.p = null),
  ],
  [
    'what an inner function reads during Promise.all',
    '(o: P): Promise<boolean> { function twice(k: bigint): bigint { return o.x * k; } const [a] = await Promise.all([load(twice(2n))]); return a === twice(2n); }',
    '(o: P): Promise<boolean> { function twice(k: bigint): bigint { return o.x * k; } const v = o.x; const [a] = await Promise.all([load(twice(2n))]); return a === v * 2n; }',
    failed,
    () => [{ x: 1n }],
    next,
  ],
  [
    'the type of a field with two types',
    "(o: { v: number | string }): Promise<boolean> { const was = typeof o.v === 'number'; await null; return was === (typeof o.v === 'number'); }",
    "(o: { v: number | string }): Promise<boolean> { const was = typeof o.v === 'number'; await null; return was === was && (typeof o.v === 'number' || typeof o.v === 'string'); }",
    failed,
    () => [{ v: 1 }],
    (o: { v: unknown }) => void (o.v = 'a'),
  ],
  [
    'the value of a field with two types',
    "(o: { v: number | string }): Promise<boolean> { const was = o.v === 'a'; await null; return was === (o.v === 'a'); }",
    "(o: { v: number | string }): Promise<boolean> { const was = o.v; const is = o.v === 'a'; await null; return is === (was === 'a'); }",
    failed,
    () => [{ v: 1 }],
    (o: { v: unknown }) => void (o.v = 'a'),
  ],
  [
    'a field with two types that can be null',
    '(o: { v: number | string | null } | null): Promise<boolean> { if (o === null) return true; const was = o.v === null; await null; return was === (o.v === null); }',
    '(o: { v: number | string | null } | null): Promise<boolean> { if (o === null) return true; await null; const was = o.v === null; return was === (o.v === null) && o !== null; }',
    failed,
    () => [{ v: 1 }],
    (o: { v: unknown }) => void (o.v = null),
  ],
  [
    'a field with another type in each member of a union',
    "(o: { kind: 'a'; v: number } | { kind: 'b'; v: string }): Promise<boolean> { const was = o.v === 1; await null; return was === (o.v === 1); }",
    "(o: { kind: 'a'; v: number } | { kind: 'b'; v: string }): Promise<boolean> { await null; const was = o.v === 1; return was === (o.v === 1); }",
    failed,
    () => [{ kind: 'a', v: 1 }],
    (o: { v: unknown }) => void (o.v = 2),
  ],
  [
    'an array that can be null',
    '(xs: readonly bigint[] | null): Promise<boolean> { if (xs === null) return true; const n = xs.length; await load(1n); return xs.length === n; }',
    '(xs: readonly bigint[] | null): Promise<boolean> { const none = xs === null; if (xs === null) return true; await load(1n); return xs.length >= 0 && none === (xs === null); }',
    failed,
    () => [[1n]],
    (xs: bigint[]) => void xs.push(1n),
  ],
  [
    'an object between a test for null and a read',
    '(r: { p: P | null }): Promise<boolean> { if (r.p !== null) { await load(1n); return r.p.x === r.p.x; } return true; }',
    '(p: P | null): Promise<boolean> { if (p !== null) { await load(1n); return p.x === p.x; } return true; }',
    'r.p can be null',
    () => [{ p: { x: 1n } }],
    (r: { p: unknown }) => void (r.p = null),
    TypeError,
  ],
])('%s can change during an await', async (_, wrong, right, message, args, change, result = false) => {
  const report = await check(source(wrong));
  expect(report.verified).not.toContain('f');
  expect(report.messages.join('\n')).toContain(message);
  const given = args();
  const pending = run(source(wrong), 'f').f(...given);
  (change as (...args: unknown[]) => void)(...given);
  if (result === TypeError) await expect(pending).rejects.toThrow(TypeError);
  else expect(await pending).toBe(result);
  expect(await check(source(right))).toMatchObject({
    messages: [],
    verified: expect.arrayContaining(['f']) as string[],
  });
});

test('an array, a Map or a Set that the function makes stays as it is during an await', async () => {
  const own = `${load}
/** @ensures result.length === 2 */
export async function fill(): Promise<bigint[]> {
  const r: bigint[] = [];
  /** @invariant i === r.length && i <= 2 */
  for (let i = 0; i < 2; i++) r.push(await load(1n));
  return r;
}
/** @ensures result === 2 */
export async function calls(): Promise<number> {
  const ys = await fill();
  await null;
  return ys.length;
}
/** @ensures result.length === 2 */
export async function returns(): Promise<bigint[]> { return await fill(); }
/** @ensures result */
export async function collections(): Promise<boolean> {
  const m = new Map<string, bigint>();
  const s = new Set<bigint>();
  m.set('a', await load(3n));
  s.add(1n);
  await null;
  return m.get('a') === 3n && s.has(1n);
}
/** @ensures result === old(xs.length) */
export async function size(xs: readonly bigint[]): Promise<number> { const n = xs.length; await null; return n; }
/** @ensures result */
export async function given(): Promise<boolean> {
  const r = [1n];
  const n = await size(r);
  r.push(2n);
  await null;
  return n === 1 && r.length === 2 && r[0] === 1n;
}
/** @requires xs.length > 0
 * @ensures result */
export async function derived(xs: readonly bigint[], o: P): Promise<boolean> {
  const first = xs[0]!;
  const d = o.x;
  const ys = xs.map((x) => x + o.x);
  const zs = xs.slice();
  await load(1n);
  return ys[0] === first + d && zs[0] === first && ys.length === zs.length;
}
/** @ensures result === 0n */
export async function visits(xs: readonly bigint[]): Promise<bigint> {
  const ys = [...xs];
  let last = 0n;
  /** @invariant last === 0n */
  for (const y of ys) { const v = await load(y); last = v - y; }
  return last;
}`;
  expect(await check(own)).toMatchObject({
    messages: [],
    verified: ['load', 'check', 'fill', 'calls', 'returns', 'collections', 'size', 'given', 'derived', 'visits'],
  });
  const xs = [1n, 2n];
  const o = { x: 1n };
  const { derived } = run(own, 'derived');
  const pending = derived(xs, o);
  xs[0] = 9n;
  o.x = 9n;
  expect(await pending).toBe(true);
  // The map read the field before the await, so the field has another value after it.
  const wrong = own.replace('ys[0] === first + d &&', 'ys[0] === first + o.x &&');
  expect(await check(wrong)).toMatchObject({ messages: ['Postcondition failed'] });
});

test('a postcondition says what an object was at the call', async () => {
  const text = `${load}
/** @ensures result === old(o.x) */
export async function first(o: P): Promise<bigint> { const x = o.x; await null; return x; }
/** @ensures result === old(xs.length) */
export async function size(xs: readonly bigint[]): Promise<number> { const n = xs.length; await null; return n; }
/** @ensures result */
export async function f(o: P): Promise<boolean> { const a = o.x; const b = await first(o); return a === b; }`;
  expect(await check(text)).toMatchObject({
    messages: [],
    verified: ['load', 'check', 'first', 'size', 'f'],
  });
  // The callee gives the value at the call, and the field can have another one when the caller goes on.
  const late = text.replace('return a === b', 'return o.x === b');
  expect(await check(late)).toMatchObject({ messages: ['Postcondition failed'] });
  const after = text.replace('const x = o.x; await null; return x;', 'await null; return o.x;');
  expect((await check(after)).messages).toContain('Postcondition failed');
  const { f } = run(late, 'f');
  const o = { x: 1n };
  const pending = f(o);
  o.x = 2n;
  expect(await pending).toBe(false);
  for (const part of ['o.x', 'xs.length'])
    expect((await check(text.replace(`old(${part})`, part))).messages).toContainEqual(
      expect.stringContaining('before the caller of an async function goes on. Write old(...) around'),
    );
  // Without an await in it, an async function still gives its caller the result later.
  expect(
    (
      await check(
        'type P = { x: bigint };\n/** @ensures result === o.x */\nexport async function f(o: P): Promise<bigint> { return o.x; }',
      )
    ).messages,
  ).toEqual([expect.stringContaining('Write old(...) around')]);
});

test.each([
  [
    'an int field after an await',
    `import type { int } from '@verifyscript/core';
     /** @ensures result */ (o: { n: int }): Promise<boolean> { await null; return Number.isInteger(o.n); }`,
    'o.n has the type int, but TypeScript does not stop other code from storing another value there while the function waits. Read it into a constant before the first await',
  ],
  [
    'a uint8 array after an await',
    `import type { uint8 } from '@verifyscript/core';
     /** @ensures result */ (xs: readonly uint8[]): Promise<boolean> { await null; return xs.length === 0 || xs[0]! <= 255; }`,
    'xs has the type uint8[], but TypeScript does not stop',
  ],
  [
    'an int field in a loop that waits',
    `import type { int } from '@verifyscript/core';
     /** @ensures result */ (o: { n: int }): Promise<boolean> { for (let i = 0; i < 2; i++) { const n = o.n; await null; } return true; }`,
    'o.n has the type int',
  ],
  [
    'an instance of a class',
    'class C { x = 1n; }\n/** @ensures result */ (o: C): Promise<boolean> { await null; return true; }',
    'so o is unsupported here',
  ],
  [
    'a Date',
    '/** @ensures result */ (o: Date): Promise<boolean> { const t = o.getTime(); await null; return t === o.getTime(); }',
    'so o is unsupported here',
  ],
  [
    'a typed array',
    '/** @ensures result */ (o: Float64Array): Promise<boolean> { await null; return true; }',
    'so o is unsupported here',
  ],
  [
    'a function',
    '/** @ensures result */ (o: (x: bigint) => bigint): Promise<boolean> { await null; return true; }',
    'so o is unsupported here',
  ],
  [
    'a second name for an array',
    '/** @ensures result */ (xs: readonly bigint[]): Promise<boolean> { const ys = xs; const n = ys.length; await null; return n === ys.length; }',
    'so ys is unsupported here',
  ],
  [
    'a second name for an object in an array',
    '/** @requires xs.length > 0\n * @ensures result */ (xs: readonly P[]): Promise<boolean> { const p = xs[0]!; const a = p.x; await null; return a === p.x; }',
    'so p is unsupported here',
  ],
  [
    'a pattern for the fields of an object',
    '/** @ensures result */ (o: P): Promise<boolean> { const { x } = o; await null; return x === o.x; }',
    'Declare each field on its own, as in const x = value.x',
  ],
  [
    'an array of the objects of the caller',
    '/** @ensures result */ (xs: readonly P[]): Promise<boolean> { const ys = xs.slice(); await null; return ys.length >= 0; }',
    'so ys is unsupported here',
  ],
  [
    'a parameter with a pattern that names an object',
    '/** @ensures result */ ({ p }: { p: P }): Promise<boolean> { await null; return true; }',
    'so p is unsupported here',
  ],
  [
    'a loop over an array of the caller that waits',
    '/** @ensures result */ (xs: readonly bigint[]): Promise<boolean> { for (const x of xs) { await load(x); } return true; }',
    'Other code can change xs while this loop waits. Make an array of its values before the loop, and use that one',
  ],
  [
    'an await inside an expression',
    '/** @ensures result */ (o: P): Promise<boolean> { return o.x === (await load(o.x)); }',
    'Other code can change o during this await',
  ],
  [
    'an await inside the operand of another one',
    '/** @ensures result */ (o: P): Promise<boolean> { await load(await load(o.x)); return true; }',
    'Other code can change o during this await',
  ],
  [
    'a computed field write across an await',
    '/** @ensures result */ (o: P): Promise<boolean> { o["x"] += await load(1n); return true; }',
    'Give the awaited value a name',
  ],
  [
    'a push to an array of the caller',
    '/** @ensures result */ (xs: bigint[]): Promise<boolean> { xs.push(await load(1n)); return true; }',
    'Other code can change xs during this await',
  ],
  [
    'an array of the function in an object of the caller',
    '/** @ensures result */ (o: { r: bigint[] }): Promise<boolean> { const r = [1n]; o.r = r; await null; return r.length === 1; }',
    'instead of replacing the whole array',
  ],
  [
    'an array that a function inside reads',
    '/** @ensures result */ (): Promise<boolean> { const r = [1n]; const size = () => r.length; await null; r.push(2n); return size() === 1; }',
    'so size is unsupported here',
  ],
  [
    'an array of the caller as the result',
    '/** @ensures result.length >= 0 */ (xs: bigint[]): Promise<bigint[]> { return xs; }',
    'Array parameter xs can only be read here',
  ],
  [
    'a readonly array as the result',
    '/** @ensures result.length >= 0 */ (xs: readonly bigint[]): Promise<readonly bigint[]> { return xs; }',
    'An async function can only return',
  ],
] as const)('%s is unsupported, because other code can change it', async (_, text, message) => {
  const report = await check(load + text.replace('*/ (', '*/\nexport async function f('));
  expect(report.verified).not.toContain('f');
  expect(report.messages.join('\n')).toContain(message);
});

test('a call that is not awaited has none of the guarantees of the callee', async () => {
  const source = `
/** @ensures result === x && result > 5n */
export async function big(x: bigint): Promise<bigint> { await null; if (x <= 5n) throw new RangeError('x'); return x; }
/** @ensures result > 5n */
export async function f(x: bigint): Promise<bigint> { big(x); return x; }`;
  const report = await check(source);
  expect(report.verified).toEqual(['big']);
  expect(report.messages).toEqual(['big gives a promise. Read its value with await big(x)']);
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

const group = `${load}
/** @ensures result === x && x > 0n */
export async function gives(x: bigint): Promise<bigint> { await null; if (x <= 0n) throw new RangeError('x'); return x; }
/** @requires x > 0n
 * @ensures result === x */
export async function needs(x: bigint): Promise<bigint> { await null; return x; }
/** @requires x > 0n
 * @ensures result === x */
export function positive(x: bigint): bigint { return x; }
export async function drop(x: bigint): Promise<void> { await null; }
/** @ensures result === s */
export async function text(s: string): Promise<string> { await null; return s; }
/** @ensures result.length === 2 && result[0] === x */
export async function pair(x: bigint): Promise<bigint[]> { return [x, x]; }
/** @ensures result === old(o.x) */
export async function first(o: P): Promise<bigint> { return o.x; }
`;
const inGroup = (body: string) =>
  `${group}/** @ensures result */
export async function f(x: bigint, y: bigint, xs: readonly bigint[], ss: readonly string[], ps: readonly P[], p: Promise<bigint>): Promise<boolean> { ${body} }`;

test.each([
  ['the values in order', 'const [a, , b] = await Promise.all([load(x), p, load(y)]); return a === x && b === y;'],
  ['a value that is no promise', 'const [a, b, c] = await Promise.all([x, "s", p]); return a === x && b === "s";'],
  ['what all calls guarantee', 'await Promise.all([gives(x), gives(y)]); return x > 0n && y > 0n;'],
  [
    'calls without a value',
    'await Promise.all([drop(x), drop(y)]); await Promise.all(xs.map((v) => drop(v))); return true;',
  ],
  [
    'a call in an argument',
    'if (x <= 0n) return true; const [a] = await Promise.all([needs(positive(x))]); return a === x;',
  ],
  ['arrays', 'const [a, b] = await Promise.all([pair(x), pair(y)]); await null; return a.length === 2 && b[0] === y;'],
  [
    'new names',
    'const [a] = await Promise.all([load(x)]); { const [a] = await Promise.all([load(y)]); if (a !== y) return false; } return a === x;',
  ],
  [
    'a map with a precondition',
    'if (!xs.every((v) => v > 0n)) return true; const ys = await Promise.all(xs.map((v) => needs(v))); return ys.every((v) => v > 0n);',
  ],
  [
    'a map of strings',
    'const n = ss.length; const a = n > 0 ? ss[0]! : ""; const ys = await Promise.all(ss.map((s) => text(s))); return ys.length === n && (n === 0 || ys[0] === a);',
  ],
  [
    'a map of objects',
    'const n = ps.length; const a = n > 0 ? ps[0]!.x : 0n; const ys = await Promise.all(ps.map((q) => first(q))); return n === 0 || ys[0] === a;',
  ],
  [
    'a map of an array of the function',
    'const r = [x]; r.push(y); const ys = await Promise.all(r.map((v) => load(v))); r.push(x); await null; return ys.length === 2 && ys[1] === y && r.length === 3;',
  ],
])('Promise.all gives %s', async (_, body) => {
  expect(await check(inGroup(body))).toMatchObject({
    messages: [],
    verified: expect.arrayContaining(['f']) as string[],
  });
});

// Node runs each wrong program. There, `needs` rejects a wrong argument.
test.each([
  ['the order of the values', 'const [a, b] = await Promise.all([load(x), load(y)]); return b === x;', failed],
  ['two values of one promise', 'const [a, b] = await Promise.all([p, p]); return a === b && a === x;', failed],
  [
    'what a call guarantees where a later one starts',
    'await Promise.all([gives(x), needs(x)]); return true;',
    'Precondition failed calling needs',
  ],
  [
    'what a later call guarantees where an earlier one starts',
    'await Promise.all([needs(x), gives(x)]); return true;',
    'Precondition failed calling needs',
  ],
  [
    'what a call guarantees where a value is computed',
    'await Promise.all([gives(x), positive(x)]); return true;',
    'Precondition failed calling positive',
  ],
  [
    'that every call finished where one is rejected',
    'try { await Promise.all([gives(x), gives(y)]); } catch { return y <= 0n; } return true;',
    failed,
  ],
  [
    'the precondition for each element of a map',
    'await Promise.all(xs.map((v) => needs(v))); return true;',
    'Precondition failed calling needs',
  ],
  [
    'that a map calls the function at all',
    'const ys = await Promise.all(xs.slice(0, 0).map((v) => load(v))); return ys.length > 0;',
    failed,
  ],
  [
    'what a call guarantees where an inner function computes an argument',
    'function same(v: bigint): bigint { const w = v; return w; } await Promise.all([gives(x), needs(same(x))]); return true;',
    'Precondition failed calling needs',
  ],
  ['that a map has a value', 'const ys = await Promise.all(ss.map((s) => text(s))); return ys.length > 0;', failed],
])('Promise.all does not give %s', async (_, body, message) => {
  const { verified, messages } = await check(inGroup(body));
  expect(verified).not.toContain('f');
  expect(messages.join('\n')).toContain(message);
  const noted = inGroup(body).replace(/(function needs\(.*\{)/g, '$1 if (x <= 0n) throw new TypeError("requires");');
  const result: unknown = await run(noted, 'f')
    .f(0n, 1n, [0n], [], [], Promise.resolve(1n))
    .catch((error: unknown) => (error instanceof Error ? error.message : error));
  expect([false, 'requires', 'x']).toContain(result);
});

test('an async function can return the array of Promise.all, and call itself in one', async () => {
  const text = `${load}
/** @ensures result.length === old(xs.length)
 * @ensures forall(0, result.length, (i) => result[i] === old(xs[i])) */
export async function all(xs: readonly bigint[]): Promise<bigint[]> { return Promise.all(xs.map((x) => load(x))); }
/** @requires n >= 0n
 * @decreases n
 * @ensures result >= n - 1n */
export async function fib(n: bigint): Promise<bigint> {
  if (n < 2n) return n;
  const [a, b] = await Promise.all([fib(n - 1n), fib(n - 2n)]);
  return n < 4n ? n : a + b;
}`;
  expect((await check(text)).messages).toEqual([]);
  // The second call starts before the first is done, so it cannot rely on the measure of a value that is not there.
  const wrong = text.replace('fib(n - 2n)', 'fib(n)');
  expect((await check(wrong)).messages).toContain('Recursive call did not strictly decrease');
});

test('the values of Promise.all can get a wider type', async () => {
  const text = `import type { int } from '@verifyscript/core';
/** @ensures result === x */
export async function same(x: int): Promise<int> { return x; }
/** @ensures result.length === old(xs.length) */
export async function f(xs: readonly int[]): Promise<number[]> { return await Promise.all(xs.map((x) => same(x))); }`;
  expect((await check(text)).messages).toEqual([]);
  expect((await check(text.replace('=== old(xs.length)', '> old(xs.length)'))).messages).toEqual([failed]);
});

test('a value of Promise.all can be undefined with noUncheckedIndexedAccess', async () => {
  const body =
    'const ys = await Promise.all(ss.map((s) => text(s))); if (ys.length < 2) return true; return ys[1] === undefined || ys[1] === ys[1];';
  const { verified, diagnostics } = await verify([fixture(inGroup(body))], {
    compilerOptions: { target: ts.ScriptTarget.ES2022, strict: true, noUncheckedIndexedAccess: true },
  });
  expect(diagnostics).toEqual([]);
  expect(verified).toContain('f');
});

const wrap = (body: string, params = 'p: Promise<number>') => `
/** @ensures result === 1 */
export async function f(${params}): Promise<number> { ${body} }`;
const one = `
/** @ensures result === 1 */
export async function one(): Promise<number> { return 1; }`;

test.each([
  [
    'Promise.all as an array',
    wrap('const r = await Promise.all([p, 1]); return 1;'),
    'Give each value of this Promise.all a name, as in const [a, b] = await Promise.all([p, 1])',
  ],
  ['Promise.all without await', wrap('Promise.all([p]); return 1;'), 'Promise.all gives a promise. Read its values'],
  [
    'the promise of Promise.all',
    wrap('const q = Promise.all([p]); return 1;'),
    'A local promise needs a direct async call in a const and one await in the same block',
  ],
  ...['allSettled', 'race', 'any'].map(
    (name) =>
      [
        `Promise.${name}`,
        wrap(`const r = await Promise.${name}([p]); return 1;`),
        `Promise.${name} is unsupported, because its result depends on which promise settles first or on a rejection`,
      ] as const,
  ),
  ['a returned race', wrap('return Promise.race([p, 1]);'), 'Promise.race is unsupported'],
  [
    'a rest in Promise.all',
    wrap('const [a, ...r] = await Promise.all([p, p]); return 1;'),
    'Only a name can stand for',
  ],
  ['let with Promise.all', wrap('let [a] = await Promise.all([p]); return 1;'), 'Declare a constant for each value'],
  ...['Promise.resolve(1)', 'p.then((v) => v)', 'c ? p : 1', 'Promise.all([p])', '...[p]', '{ a: 1 }'].map(
    (value) =>
      [
        `the value ${value} in Promise.all`,
        wrap(`await Promise.all([${value}]); return 1;`, 'p: Promise<number>, c: boolean'),
        'Unsupported value of Promise.all: ',
      ] as const,
  ),
  ...['xs', 'xs.map(id)', 'xs.map((x) => x)', 'xs.map((x) => { return id(x); })', 'xs.slice()'].map(
    (value) =>
      [
        `${value} in Promise.all`,
        'async function id(x: bigint): Promise<bigint> { return x; }' +
          wrap(`await Promise.all(${value}); return 1;`, 'xs: readonly bigint[]'),
        'Write an array literal of calls of checked async functions, promise parameters and values that are not objects, or xs.map((x) => f(x))',
      ] as const,
  ),
  [
    'an inner function as the callback in Promise.all',
    'async function id(x: bigint): Promise<bigint> { return x; }' +
      wrap('function g(x: bigint) { return id(x); } await Promise.all(xs.map(g)); return 1;', 'xs: readonly bigint[]'),
    'or xs.map((x) => f(x)) with a checked async function',
  ],
  [
    'a map of an async arrow function in Promise.all',
    wrap('await Promise.all(xs.map(async (x) => { await null; return x; })); return 1;', 'xs: readonly bigint[]'),
    'Declare it at the top level, and pass a call of it, as in xs.map((x) => f(x))',
  ],
  [
    'a map to arrays in Promise.all',
    'async function pair(x: bigint): Promise<bigint[]> { return [x, x]; }' +
      wrap('await Promise.all(xs.map((x) => pair(x))); return 1;', 'xs: readonly bigint[]'),
    'pair returns an array, and an array of arrays is unsupported',
  ],
  [
    'another Promise',
    'const Promise = { all: (v: readonly number[]): readonly number[] => v };\n' +
      '/** @ensures result === 1 */\nexport async function f(x: number) { const [a] = await Promise.all([x]); return 1; }',
    '',
  ],
  [
    'a replaced Promise.all',
    'Promise.all = (async () => [2]) as unknown as typeof Promise.all;' +
      wrap('const [a] = await Promise.all([1]); return a;'),
    'Promise',
  ],
  ['then', wrap('return await p.then(() => 1);'), 'Unsupported await of p.then(() => 1)'],
  ['then in a return', wrap('return p.then(() => 1);'), 'Unsupported library method Promise.then'],
  ['for await', wrap('for await (const x of [p]) return 1; return 1;'), 'for await is unsupported'],
  [
    'an async arrow function in a constant whose type gives another result',
    'export const f: (x: number) => PromiseLike<number> = async (x) => x;',
    'Write the result type of an async function as Promise<T>',
  ],
  [
    'an async function inside a function',
    wrap('return [1].map(async (y) => y).length;'),
    'An async function inside a checked function is unsupported. Declare it at the top level',
  ],
  [
    'an async generator method',
    'export class C {\n/** @returns {AsyncGenerator<number>}\n * @ensures true */\nasync *m() { yield 1; } }',
    'Expected a unique instance method C.m',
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
    'Unsupported await of { then(r: (v: number) => void) { r(1); } }',
  ],
  ['a value of the type any', wrap('await 1; return 1;', 'p: any'), 'so p is unsupported here'],
  ['a value of any type', wrap('await p; return 1;', 'p: unknown'), 'Unsupported await of p'],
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
    'a promise in a local used twice',
    one + wrap('const q = one(); await q; return await q;', 'x: number'),
    'A local promise needs a direct async call in a const and one await in the same block. Only constants computed from numbers, bigints, booleans and strings can be between them, and then the arguments have to be such values too. Read the value with await, as in const q = await ...',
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
    'one gives a promise. Read its value with await one()',
  ],
  [
    'a call of a function that takes a promise',
    wrap('return await p;') + wrap('return await f(p);').replace('f(p:', 'g(p:'),
    'Calls to functions with a promise parameter are unsupported',
  ],
  [
    'an async function that returns an object',
    '/** @ensures true */\nexport async function f(x: number): Promise<{ x: number }> { return { x }; }',
    'An async function can only return a number, a bigint, a boolean, a string, null, undefined, nothing, or a new array of such values, as in Promise<number[]>',
  ],
  [
    'an @overload tag of an async arrow function',
    '/**\n * @overload\n * @param {number} x\n * @returns {Promise<number>}\n */\n/** @param {number} x\n * @returns {Promise<number>}\n * @ensures true */\nexport const f = async (x) => x; // class C',
    'Overloads are unsupported on an async function. Write one signature',
  ],
  [
    'a result type that is an alias of a promise',
    'type Later = Promise<number>;\n/** @ensures result === 1 */\nexport async function f(): Later { return 1; }',
    'Write the result type of an async function as Promise<T>',
  ],
] as const)('%s is unsupported', async (_, source, message) => {
  const report = await check(source, source.includes('class C') ? 'js' : 'ts');
  expect(report.verified.filter((name) => !['one', 'id', 'pair'].includes(name))).toEqual([]);
  expect(report.messages.join('\n')).toContain(message);
});

test('an async function in a .vts file is unsupported', async () => {
  const report = await check('export async function f(x: bigint): Promise<bigint> { return x; }', 'vts');
  expect(report.verified).toEqual([]);
  expect(report.messages).toEqual([
    'Unsupported top-level statement: an async function in a .vts file. Declare it in a .ts or .js file',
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

test('an object that can be missing is forgotten at an await', async () => {
  const { verified, messages } = await check(
    `interface P { x: bigint; q?: { y: bigint } | null }
    interface R { p: P | null; m?: P }
    async function load(x: bigint): Promise<bigint> { return x; }
    /** @ensures result */
    export async function same(r: R): Promise<boolean> { const was = r.p === null; await load(1n); return was === (r.p === null); }
    /** @requires r.p !== null\n * @ensures result */
    export async function still(r: R): Promise<boolean> { await load(1n); return r.p !== null; }
    /** @ensures result */
    export async function deep(r: R): Promise<boolean> { const v = r.p?.q?.y; await load(1n); return v === r.p?.q?.y; }
    /** @ensures result */
    export async function after(r: R): Promise<boolean> { await load(1n); const v = r.p?.q?.y; return v === r.p?.q?.y; }
    /** @ensures result === old(r.p === null) */
    export async function before(r: R): Promise<boolean> { const was = r.p === null; await load(1n); return was; }`,
  );
  expect(verified).toEqual(expect.arrayContaining(['after', 'before']));
  for (const name of ['same', 'still', 'deep']) expect(verified).not.toContain(name);
  expect(messages).toHaveLength(3);
});

const trusted = `
/** @trusted
 * @requires x > 0n
 * @ensures result === x + 1n */
async function next(x: bigint): Promise<bigint> { return BigInt(JSON.parse(String(x))) + 1n; }
/** @trusted
 * @ensures result === old(o.x) */
export function read(o: { readonly x: bigint }): Promise<bigint> { return Promise.resolve(o.x); }
/** @trusted
 * @ensures result.length === 2 */
const pair = async (x: bigint): Promise<readonly bigint[]> => [x, x];
/** @trusted
 * @ensures result.status >= 0 */
async function get(url: string): Promise<{ readonly status: number }> { return { status: url.length }; }
/** @trusted
 * @requires true */
export async function save(o: { readonly x: bigint }): Promise<void> { Reflect.set(o, 'x', 0n); }
/** @trusted
 * @ensures result === null || result === x */
async function find(x: bigint): Promise<bigint | null> { return x === 1n ? null : x; }
/** @trusted
 * @ensures x === null || result === x */
async function orZero(x: bigint | null): Promise<bigint> { return x ?? 0n; }
/** @trusted
 * @ensures result.length === 1 */
async function list(x: bigint): Promise<readonly (bigint | null)[]> { return x === 1n ? [null] : [x]; }
`;

test.each([
  ['x: bigint', 'bigint', 'const y = await next(x); return y;', ['result === x + 1n', 'result === x + 2n'], [1n]],
  ['x: bigint', 'bigint', 'return next(x);', ['result === x + 1n', 'result === x + 2n'], [1n]],
  ['x: bigint', 'bigint', 'try { return await next(x); } catch { return 0n; }', ['result >= 0n', 'result < 0n'], [1n]],
  [
    'x: bigint',
    'bigint',
    'const [a, b] = await Promise.all([next(x), next(1n)]); return b;',
    ['result === 2n', 'result === 3n'],
    [1n],
  ],
  [
    'x: bigint',
    'bigint[]',
    'const ys = [x, 1n]; return await Promise.all(ys.map((y) => next(y)));',
    ['result.length === 2', 'result.length === 3'],
    [1n],
  ],
  ['x: bigint', 'number', 'const ys = await pair(x); return ys.length;', ['result === 2', 'result === 3'], [1n]],
  ['x: bigint', 'number', "const r = await get('a'); return r.status;", ['result >= 0', 'result < 0'], [1n]],
  [
    'x: bigint',
    'bigint',
    'const y = await find(x); return y ?? 0n;',
    ['result === x || result === 0n', 'result === x'],
    [1n],
  ],
  [
    'x: bigint',
    'bigint',
    'const y: bigint | null = x > 5n ? null : x; return await orZero(y);',
    ['x > 5n || result === x', 'result === x'],
    [9n],
  ],
  [
    'x: bigint',
    'number',
    'const ys = await list(x); return ys[0] === null ? 0 : ys.length;',
    ['result <= 1', 'result === 1'],
    [1n],
  ],
] as const)('a trusted async function has a contract, %#', async (params, result, body, [right, wrong], args) => {
  const source = (ensures: string) =>
    `${trusted}/** @requires x > 0n\n * @ensures ${ensures} */\nexport async function f(${params}): Promise<${result}> { ${body} }`;
  expect(await check(source(right))).toMatchObject({ verified: ['f'], messages: [] });
  expect(await check(source(wrong))).toMatchObject({ verified: [], messages: ['Postcondition failed'] });
  const value = await run(source(right), 'f').f(...args);
  const holds = (ensures: string) => new Function('x', 'result', `return ${ensures}`)(...args, value);
  expect([holds(right), holds(wrong)]).toEqual([true, false]);
});

test('a call of a trusted async function can be rejected, needs its precondition and forgets the objects of the caller', async () => {
  const { verified, mayThrow, messages } = await check(`${trusted}
/** @ensures result */
export async function before(o: { x: bigint }): Promise<boolean> { const x = o.x; const y = await read(o); return x === y; }
/** @ensures result */
export async function after(o: { x: bigint }): Promise<boolean> { const x = o.x; await save(o); return x === o.x; }
export async function unmet(x: bigint): Promise<bigint> { return await next(x); }
/** @ensures result */
export async function twice(x: bigint): Promise<boolean> { const a = await get('a'); const b = a.status; return b === b; }`);
  expect(verified).toEqual(['before', 'twice']);
  expect(mayThrow).toEqual(['before', 'twice']);
  expect(messages).toEqual(['Postcondition failed', 'Precondition failed calling next']);
  const { after } = run(
    `${trusted}\nexport async function after(o) { const x = o.x; await save(o); return x === o.x; }`,
    'after',
  );
  expect(await after({ x: 1n })).toBe(false);
});

test('a call of an async function can pass an object or an array that is null', async () => {
  const text = (count: number) => `
/** @ensures result === (old(o === null) ? 0 : 1) */
export async function there(o: { v: bigint } | null): Promise<number> { return o === null ? 0 : 1; }
/** @ensures result === (old(xs === null) ? 0 : 1) */
export async function some(xs: readonly bigint[] | null): Promise<number> { return xs === null ? 0 : 1; }
/** @ensures result === (old(o === null) ? ${count} : 1) */
export async function f(o: { v: bigint } | null): Promise<number> {
  const a = await there(o);
  const b = await some(null);
  return a + b;
}`;
  expect(await check(text(0))).toMatchObject({ verified: ['there', 'some', 'f'], messages: [] });
  expect(await check(text(1))).toMatchObject({ verified: ['there', 'some'], messages: ['Postcondition failed'] });
  expect(await run(text(1), 'f').f(null)).toBe(0);
});

test('two calls of a trusted async function can give different values', async () => {
  const source = `/** @trusted
 * @ensures result >= 0 */
async function random(): Promise<number> { return Math.random(); }
/** @ensures result */
export async function same(): Promise<boolean> { const a = await random(); const b = await random(); return a === b; }`;
  expect(await check(source)).toMatchObject({ verified: [], messages: ['Postcondition failed'] });
  expect(await run(source, 'same').same()).toBe(false);
});

test('a trusted function can change an object while Promise.all starts the rest', async () => {
  const source = (values: string) => `
/** @trusted
 * @requires true */
async function touch(o: { readonly x: bigint }): Promise<void> { Reflect.set(o, 'x', 0n); }
async function id(x: bigint): Promise<bigint> { return x; }
/** @ensures result */
export async function f(o: { x: bigint }): Promise<boolean> { const x = o.x; await Promise.all([${values}]); return true; }`;
  const refused = 'touch is trusted, and it could change o before Promise.all reads it here';
  for (const second of ['id(o.x)', 'o.x', 'touch(o)'])
    expect((await check(source(`touch(o), ${second}`))).messages).toEqual([expect.stringContaining(refused)]);
  expect(await check(source('id(o.x), touch(o)'))).toMatchObject({ verified: ['id', 'f'], messages: [] });
  expect(await check(source('touch(o), id(x)'))).toMatchObject({ verified: ['id', 'f'], messages: [] });
  const { f } = run(
    source('touch(o), id(o.x)').replace('await Promise', 'const [, b] = await Promise').replace('true;', 'b === x;'),
    'f',
  );
  expect(await f({ x: 1n })).toBe(false);
  const all = `${trusted}/** @requires xs.every((x) => x > 0n) */
export async function f(xs: readonly bigint[]): Promise<bigint[]> { return await Promise.all(xs.map((x) => next(x))); }`;
  expect((await check(all)).messages).toEqual([
    expect.stringContaining('next is trusted, and it could change xs before Promise.all reads it here'),
  ]);
});

test('an async arrow function can have rest parameters and a default that reads an earlier parameter', async () => {
  const source = (wrong: boolean) => `import type { uint8 } from '@verifyscript/core';
/** @requires a < 255
 * @ensures result === a + b */
export const add = async (a: uint8, b: uint8 = a + 1): Promise<number> => { await null; return a + b; };
/** @ensures result === old(xs.length) */
export const count = async (...xs: bigint[]): Promise<number> => { const n = xs.length; await null; return n; };
/** @ensures result === ${wrong ? 14 : 15} */
export const sum = async (): Promise<number> => { const [x, y] = await Promise.all([add(7), count(1n, 2n)]); return ${wrong ? 'x + y - 2' : 'x'}; };
/** @ensures result === ${wrong ? 1 : 2} */
export const two = async (): Promise<number> => count(1n, 2n);`;
  expect(await check(source(false))).toMatchObject({ verified: ['add', 'count', 'sum', 'two'], messages: [] });
  const { verified, messages } = await check(source(true));
  expect(verified).toEqual(['add', 'count']);
  expect(messages).toEqual(['Postcondition failed', 'Postcondition failed']);
  const { sum, two } = run(source(false), 'sum', 'two');
  expect([await sum(), await two()]).toEqual([15, 2]);
  const unmet = source(false).replace('@requires a < 255\n * ', '');
  expect((await check(unmet)).verified).not.toContain('add');
});

test('a checked function that calls a trusted one can change an object while Promise.all starts the rest', async () => {
  const base = `/** @trusted
 * @requires true */
async function touch(o: { readonly x: bigint }): Promise<void> { Reflect.set(o, 'x', 0n); }
async function id(x: bigint): Promise<bigint> { return x; }
async function calm(o: { x: bigint }): Promise<void> { await id(o.x); }
async function mid(o: { x: bigint }): Promise<void> { if (o.x > 0n) { await touch(o); } }
async function far(o: { x: bigint }): Promise<void> { try { return await mid(o); } catch { return; } }
async function both(o: { x: bigint }): Promise<void> { const [y] = await Promise.all([1, mid(o)]); }
`;
  const source = (values: string) => `${base}/** @ensures result */
export async function f(o: { x: bigint }): Promise<boolean> { const x = o.x; const [, b] = await Promise.all([${values}]); return b === x; }`;
  const names = ['id', 'calm', 'mid', 'far', 'both'];
  const refused = 'touch is trusted, and it could change o before Promise.all reads it here';
  for (const call of ['mid(o)', 'far(o)', 'both(o)'])
    expect(await check(source(`${call}, id(o.x)`))).toMatchObject({
      verified: names,
      messages: [expect.stringContaining(refused)],
    });
  expect((await check(source('mid(o), o.x'))).messages).toEqual([expect.stringContaining(refused)]);
  for (const values of ['calm(o), id(o.x)', 'mid(o), id(x)'])
    expect(await check(source(values))).toMatchObject({ verified: [...names, 'f'], messages: [] });
  expect(await run(source('mid(o), id(o.x)'), 'f').f({ x: 1n })).toBe(false);
});

test('a function inside an async function reads an object where it is called', async () => {
  const source = (first: string, values: string, rest = 'return b === x;') => `/** @trusted
 * @requires true */
async function touch(o: { readonly x: bigint }): Promise<void> { Reflect.set(o, 'x', 0n); }
/** @ensures result === x */
async function id(x: bigint): Promise<bigint> { return x; }
/** @ensures result */
export async function f(o: { x: bigint }): Promise<boolean> {
  function s(y: bigint): bigint { return r() + y; }
  function r(): bigint { return o.x; }
  ${first} const [, b] = await Promise.all([${values}]); ${rest}
}`;
  const refused = expect.stringContaining('touch is trusted, and it could change o before Promise.all reads it here');
  for (const value of ['id(r())', 'r()', 'id(s(0n))'])
    expect(await check(source('const x = o.x;', `touch(o), ${value}`))).toMatchObject({
      verified: ['id'],
      messages: [refused],
    });
  for (const good of [
    source('const x = r();', 'touch(o), id(x)'),
    source('const x = o.x;', '1n, id(r()), touch(o)'),
    source('const x = o.x; function c(): bigint { return x; }', 'touch(o), id(c())'),
  ])
    expect(await check(good)).toMatchObject({ verified: ['id', 'f'], messages: [] });
  expect(await check(source('const x = r();', '1n, 1n', 'return r() === x;'))).toMatchObject({
    verified: ['id'],
    messages: ['Postcondition failed'],
  });
  expect(await run(source('const x = o.x;', 'touch(o), id(r())'), 'f').f({ x: 1n })).toBe(false);
  const map = (value: string) => `/** @trusted
 * @requires true */
async function pay(x: bigint): Promise<void> { JSON.stringify(String(x)); }
export async function f(o: { x: bigint }): Promise<void> { const ys = [1n]; const x = o.x; function r(): bigint { return o.x; } await Promise.all(ys.map((y) => pay(y + ${value}))); }`;
  expect(await check(map('x'))).toMatchObject({ verified: ['f'], messages: [] });
  expect((await check(map('r()'))).messages).toEqual([
    expect.stringContaining('pay is trusted, and it could change o'),
  ]);
});

test('a shorthand property reads an object after a trusted function has started', async () => {
  const names = ['id', 'g', 'gs', 'k', 'mid'];
  const source = (values: string, first = '') => `/** @trusted
 * @requires true */
async function touch(o: { readonly x: bigint }): Promise<void> { Reflect.set(o, 'x', 0n); }
/** @ensures result === x */
async function id(x: bigint): Promise<bigint> { return x; }
/** @ensures result === old(p.o.x) */
async function g(p: { o: { readonly x: bigint } }): Promise<bigint> { return p.o.x; }
/** @ensures result === p.o.x */
function gs(p: { o: { readonly x: bigint } }): bigint { return p.o.x; }
/** @ensures result === p.x */
function k(p: { x: bigint }): bigint { return p.x; }
async function mid(o: { readonly x: bigint }): Promise<void> { await touch(o); }
/** @ensures result */
export async function f(o: { readonly x: bigint }): Promise<boolean> {
  ${first} const x = o.x; const [${values.startsWith('touch') || values.startsWith('mid') ? ', ' : ''}b] = await Promise.all([${values}]); return b === x;
}`;
  const inner = 'function r(): bigint { return gs({ o }); }';
  for (const [values, first] of [
    ['touch(o), g({ o })'],
    ['touch(o), gs({ o })'],
    ['touch(o), id(gs({ o }))'],
    ['touch(o), id(r())', inner],
    ['mid(o), id(gs({ o }))'],
  ] as const) {
    const wrong = source(values, first);
    expect(await check(wrong), values).toMatchObject({
      verified: names,
      messages: [expect.stringContaining('touch is trusted, and it could change o before Promise.all reads it here')],
    });
    expect(await run(wrong, 'f').f({ x: 1n }), values).toBe(false);
  }
  for (const [values, first] of [
    ['g({ o }), touch(o)'],
    ['id(r()), touch(o)', inner],
    ['touch(o), id(k({ x }))'],
  ] as const) {
    const good = source(values, first);
    expect(await check(good), values).toMatchObject({ verified: [...names, 'f'], messages: [] });
    expect(await run(good, 'f').f({ x: 1n }), values).toBe(true);
  }
});

test('a returned Promise.all reads no object of the caller under another name', async () => {
  const source = (first: string, from: string) => `/** @trusted
 * @requires x > 0n
 * @ensures result === x */
export async function drain(x: bigint): Promise<bigint> { if (x <= 0n) throw new Error('unmet'); held.length = 0; held.push(0n, 0n); return x; }
/** @requires xs.every((x) => x > 0n) */
export async function f(xs: readonly bigint[]): Promise<bigint[]> { ${first} return Promise.all(${from}.map((x) => drain(x))); }`;
  const wrong = source('const zs = xs;', 'zs');
  const { verified, messages } = await check(wrong.replace('held.length = 0; held.push(0n, 0n);', ''));
  expect(verified).toEqual([]);
  expect(messages).toEqual([expect.stringContaining('zs is unsupported here')]);
  for (const own of ['xs.slice()', 'xs.map((x) => x)'])
    expect(await check(source(`const zs = ${own};`, 'zs').replace(/held[^;]*;/g, ''))).toMatchObject({
      verified: ['f'],
      messages: [],
    });
  const held = [1n, 2n];
  // `map` goes by the elements that are there when it reaches them.
  const { f } = run(wrong.replaceAll('held', '(globalThis as unknown as { held: bigint[] }).held'), 'f');
  Object.assign(globalThis, { held });
  await expect(f(held)).rejects.toThrow('unmet');
  Reflect.deleteProperty(globalThis, 'held');
});

test('a contract of a trusted function that no result satisfies is reported in Promise.all over a map', async () => {
  const source = (ensures: string) => `/** @trusted
 * @ensures ${ensures} */
async function odd(x: bigint): Promise<bigint> { return x; }
/** @ensures result.length === old(xs.length) */
export async function f(xs: readonly bigint[]): Promise<bigint[]> { const ys = xs.slice(); return await Promise.all(ys.map((y) => odd(y))); }`;
  expect(await check(source('result === x'))).toMatchObject({ verified: ['f'], messages: [] });
  const { verified, messages } = await check(source('result > x && result < x'));
  expect(verified).toEqual([]);
  expect(messages).toEqual(['No result can satisfy the contract of odd for this call']);
});

test.each([
  [
    'an array in use after another await',
    'const ys = await pair(1n); await null; return ys.length;',
    'ys is unsupported here',
  ],
  [
    'an object in use after another await',
    "const r = await get('a'); await null; return r.status;",
    'r is unsupported here',
  ],
  [
    'an array in Promise.all',
    'const [ys, y] = await Promise.all([pair(1n), next(1n)]); return ys.length;',
    'Other code can change the array that pair gives while Promise.all waits for the rest',
  ],
  ['a call without await', 'next(1n); return 1;', 'next gives a promise. Read its value with await next(1n)'],
])('%s of a trusted async function is unsupported', async (_, body, message) => {
  const report = await check(`${trusted}export async function f(): Promise<number> { ${body} }`);
  expect(report.verified).toEqual([]);
  expect(report.messages).toEqual([expect.stringContaining(message)]);
});

test.each([
  ['export async function f(): Promise<number[]> { return []; }', 'a readonly array of such values'],
  ['export async function f(): Promise<Date> { return new Date(); }', 'an object whose type is written in place'],
  ['export async function f(): Promise<{ a: number }> { return { a: 1 }; }', 'Expected a readonly data field'],
  ['export function f(): Promise<number> | null { return null; }', 'found Promise'],
])('the result of the trusted %s is unsupported', async (code, message) => {
  const { verified, messages } = await check(`/** @trusted\n * @requires true */\n${code}`);
  expect(verified).toEqual([]);
  expect(messages).toEqual([expect.stringContaining(message)]);
});

test('no export of a trusted function that gives a promise is guarded', async () => {
  const code =
    '/** @trusted\n * @ensures result === x */\nexport function f(x: bigint): Promise<bigint> { return Promise.resolve(x); }';
  const { diagnostics } = await compile([fixture(code)], { checkedExports: true });
  expect(diagnostics.map((d) => d.message)).toEqual([
    'Checked exports do not support async functions. Check it without --checked-exports',
  ]);
});

test('the result type of a function says what each value of Promise.all can be', async () => {
  const source = (ensures: string) => `
export async function sign(x: bigint): Promise<-1 | 0 | 1> { return x > 0n ? 1 : x < 0n ? -1 : 0; }
/** @ensures ${ensures} */
export async function f(xs: readonly bigint[]): Promise<number> {
  const signs = await Promise.all(xs.map((x) => sign(x)));
  return signs.length > 0 ? signs[0]! : 0;
}`;
  expect(await check(source('result <= 1'))).toMatchObject({ verified: ['sign', 'f'], messages: [] });
  expect(await check(source('result <= 0'))).toMatchObject({ verified: ['sign'], messages: ['Postcondition failed'] });
  expect(await run(source('true'), 'f').f([2n])).toBe(1);
});

const unknown = (body: string) =>
  `/** @ensures result */\nexport async function f(x: unknown): Promise<boolean> { ${body} }`;

test.each([
  ['typeof', "if (typeof x !== 'string') return true; await null; return typeof x === 'string';"],
  [
    'a number',
    "if (typeof x !== 'number' || !(x > 3)) return true; await null; return typeof x === 'number' && x > 3;",
  ],
  ['a loop', 'if (x !== null) return true; for (let i = 0; i < 2; i++) { await null; } return x === null;'],
])('an unknown value keeps what no other code can change after an await: %s', async (_, body) => {
  expect(await check(unknown(body))).toMatchObject({ verified: ['f'], messages: [] });
});

test.each([
  [
    'the length',
    'if (x === null || x === undefined) return true; const whole = Number.isSafeInteger((x as { length: unknown }).length); WAIT return Number.isSafeInteger((x as { length: unknown }).length) === whole;',
    () => ({ length: 1 }),
    (x: { length: number }) => void (x.length = 0.5),
  ],
  [
    'the time of a Date',
    'if (!(x instanceof Date)) return true; const t = x.getTime(); WAIT return x instanceof Date && Object.is(x.getTime(), t);',
    () => new Date(0),
    (x: Date) => void x.setTime(1),
  ],
] as const)('an await forgets %s in an unknown value', async (_, body, make, change) => {
  expect(await check(unknown(body.replace('WAIT', '')))).toMatchObject({ verified: ['f'], messages: [] });
  const source = unknown(body.replace('WAIT', 'await null;'));
  const { verified, messages } = await check(source);
  expect(verified).toEqual([]);
  expect(messages).toContain('Postcondition failed');
  const x = make();
  const result = run(source, 'f').f(x);
  (change as (x: unknown) => void)(x);
  expect(await result).toBe(false);
});

test('an unknown value gets no more after an await than was known before it', async () => {
  const text = (least: number) =>
    unknown(
      `if (typeof x !== 'number' || !(x > 3)) return true; await null; return typeof x === 'number' && x > ${least};`,
    );
  expect(await check(text(3))).toMatchObject({ verified: ['f'], messages: [] });
  const { verified, messages } = await check(text(4));
  expect(verified).toEqual([]);
  expect(messages).toContain('Postcondition failed');
  expect(await run(text(4), 'f').f(3.5)).toBe(false);
});

const nullable = (param: string, body: string) => `
type S = { readonly kind: 'a'; readonly v: bigint } | { readonly kind: 'b'; readonly w: string };
/** @ensures result */
export async function f(${param}): Promise<boolean> { ${body} }`;
test.each([
  [
    'x: ReadonlyMap<string, bigint> | null',
    'x?.size',
    () => new Map(),
    (x: Map<string, bigint>) => void x.set('a', 1n),
  ],
  [
    'x?: ReadonlyMap<string, bigint>',
    "x?.get('a')",
    () => new Map([['a', 0n]]),
    (x: Map<string, bigint>) => void x.set('a', 1n),
  ],
  ['x?: ReadonlySet<string>', "x?.has('a')", () => new Set(['a']), (x: Set<string>) => x.clear()],
  ['x: S | null', 'x?.kind', () => ({ kind: 'a', v: 1n }), (x: { kind: string }) => void (x.kind = 'b')],
  ['x?: readonly bigint[] | null', 'x?.length', () => [], (x: bigint[]) => void x.push(1n)],
  ['x?: readonly S[]', 'x?.length', () => [], (x: unknown[]) => void x.push({ kind: 'b', w: '' })],
  ['x: { readonly id: bigint } | null', 'x?.id', () => ({ id: 0n }), (x: { id: bigint }) => void (x.id = 1n)],
] as const)('an await forgets the contents of %s, not whether it is there', async (param, read, make, change) => {
  const text = (value: string, wait = 'await null;') =>
    nullable(param, `const before = ${value}; ${wait} return ${value} === before;`);
  expect(await check(text(read, ''))).toMatchObject({ verified: ['f'], messages: [] });
  expect(await check(text('(x == null)'))).toMatchObject({ verified: ['f'], messages: [] });
  expect(await check(text(read))).toMatchObject({ verified: [], messages: ['Postcondition failed'] });
  const x = make();
  const [contents, presence] = [run(text(read), 'f').f(x), run(text('(x == null)'), 'f').f(x)];
  (change as (x: unknown) => void)(x);
  expect(await contents).toBe(false);
  expect(await presence).toBe(true);
});

test('a copy of an array that can be missing keeps its values while the function waits', async () => {
  const text = (body: string) => nullable('xs?: readonly bigint[]', body);
  const own = 'const ys = xs?.slice(0); const n = ys?.length; await null;';
  expect(await check(text(`${own} return ys?.length === n;`))).toMatchObject({ verified: ['f'], messages: [] });
  const wrong = text(`${own} return ys?.length === xs?.length;`);
  expect(await check(wrong)).toMatchObject({ verified: [], messages: ['Postcondition failed'] });
  const xs = [1n];
  const result = run(wrong, 'f').f(xs);
  xs.push(2n);
  expect(await result).toBe(false);
  // The caller has these arrays too.
  for (const value of ['xs', 'xs ?? []']) {
    const { verified, messages } = await check(
      text(`const ys = ${value}; const n = ys?.length; await null; return ys?.length === n;`),
    );
    expect(verified).toEqual([]);
    expect(messages.join('\n')).toContain('Other code can run while an async function waits, so ys is unsupported');
  }
});

test.each(['Context', 'Request', 'CryptoKey'])(
  'a %s can be passed on across waits without reading its fields',
  async (type) => {
    const inspect = async (code: string) => {
      const report = await verify([fixture(code)], { contractsOnly: true });
      return { verified: report.verified, messages: report.diagnostics.map((d) => d.message) };
    };
    const source = `/// <reference lib="dom" />
${type === 'Context' ? 'class Context { id = 1; get(key: string): string { return key; } }' : ''}
/** @trusted
 * @ensures result >= 0n */
async function amount(c: ${type}): Promise<bigint> { return 0n; }
/** @ensures result >= 1n */
export async function f(c: ${type}): Promise<bigint> {
  const value = await amount(c);
  const [a,b] = await Promise.all([amount(c), amount(c)]);
  return value + a + b + 1n;
}`;
    expect(await inspect(source)).toMatchObject({ verified: ['f'], messages: [] });
    const wrong = source.replace('>= 1n', '>= 2n');
    expect(await inspect(wrong)).toMatchObject({ verified: [], messages: ['Postcondition failed'] });
    expect(await run(wrong, 'f').f({})).toBe(1n);
  },
);

test('a synchronous function can forward a Request, but a read still needs a model of its fields', async () => {
  const code = `/// <reference lib="dom" />
/** @trusted
 * @ensures result */
function accepts(c: Request): boolean { return true; }
/** @ensures result */
export function f(c: Request): boolean { return accepts(c); }`;
  expect(await check(code)).toMatchObject({ verified: ['f'], messages: [] });
  expect(
    (await check(code.replace('return accepts(c);', 'return c.url !== "" && accepts(c);'))).messages.join(),
  ).toContain('Request is a built-in object');
  expect(
    (
      await check(
        code.replace('@ensures result */\nfunction accepts', '@ensures result === (c.url !== "") */\nfunction accepts'),
      )
    ).verified,
  ).not.toContain('f');
});

test('a shared field is fresh after waiting, including through an alias', async () => {
  const source = `
type Account = { balance: bigint };
function save(a: Account): void { a.balance = 1n; }
/** @ensures result */
export async function right(a: Account, p: Promise<bigint>): Promise<boolean> {
  save(a);
  const amount = await p;
  const before = a.balance;
  a.balance += amount;
  return a.balance === before + amount;
}
/** @ensures result */
export async function wrong(a: Account, p: Promise<bigint>): Promise<boolean> {
  const b = a;
  b.balance = 1n;
  const amount = await p;
  a.balance += amount;
  return a.balance === 1n + amount;
}`;
  const report = await check(source);
  expect(report.messages).toEqual(['Postcondition failed']);
  expect(report.verified).toEqual(['save', 'right']);
  const { right, wrong } = run(source, 'right', 'wrong');
  for (const fn of [right, wrong]) {
    const account = { balance: 0n };
    const pending = fn(account, Promise.resolve(2n));
    expect(account.balance).toBe(1n);
    account.balance = 8n;
    expect(await pending).toBe(fn === right);
    expect(account.balance).toBe(10n);
  }
});

test('awaited assignment writes after the wait, and an awaited caller forgets that write', async () => {
  const source = `
type A = { x: bigint };
/** @ensures result === x */
async function load(x: bigint): Promise<bigint> { return x; }
/** @ensures result === old(a.x) */
export async function reset(a: A): Promise<bigint> {
  const before = a.x;
  a.x = await load(1n);
  return before + a.x - 1n;
}
/** @ensures result */
export async function wrong(a: A): Promise<boolean> {
  await reset(a);
  return a.x === 1n;
}`;
  const report = await check(source);
  expect(report.messages).toEqual(['Postcondition failed']);
  expect(report.verified).toEqual(['load', 'reset']);
  const account = { x: 3n };
  const pending = run(source, 'wrong').wrong(account);
  await Promise.resolve();
  account.x = 4n;
  expect(await pending).toBe(false);
});

test.each([
  ['await Promise.all([set(a), set(a)]);', 'Await each call separately'],
  ['set(a);', 'Read its value with await'],
  ['a.x = 1n; await null;', 'Other code can change a before the caller'],
])('checks shared writes in %s', async (body, message) => {
  const source = `
type A = { x: bigint };
/** @ensures true */
async function set(a: A): Promise<void> { a.x = 1n; }
/** @ensures ${body.startsWith('a.x') ? 'a.x === 1n' : 'true'} */
export async function caller(a: A): Promise<void> { ${body} }`;
  expect((await check(source)).messages.join('\n')).toContain(message);
});

test('async writes cannot rely on a narrow number type after waiting', async () => {
  const source = `import type {uint8} from '@verifyscript/core';
/** @ensures result <= 255 */
export async function read(a: { x: uint8 }): Promise<number> { a.x = 0; await null; return a.x; }`;
  expect((await check(source)).messages.join('\n')).toContain('Other code can store any number');
});

test('a compound assignment keeps its owner and value from before the awaited call', async () => {
  const source = `
type Box = { x: bigint };
type Outer = { child: Box };
/** @ensures result === 2n */
async function change(box: Box): Promise<bigint> {
  box.x = 5n;
  return 2n;
}
/** @ensures result === old(a.child.x) + 2n */
export async function right(a: Outer): Promise<bigint> {
  const original = a.child;
  a.child.x += await change(a.child);
  return original.x;
}
/** @ensures result === old(a.child.x) + 2n */
export async function wrong(a: Outer): Promise<bigint> {
  a.child.x += await change(a.child);
  return a.child.x;
}`;
  const report = await check(source);
  expect(report.messages).toEqual(['Postcondition failed']);
  expect(report.verified).toEqual(['change', 'right']);
  const { right, wrong } = run(source, 'right', 'wrong');
  for (const fn of [right, wrong]) {
    const box = { x: 1n };
    const outer = { child: box };
    const pending = fn(outer);
    expect(box.x).toBe(5n);
    outer.child = { x: 10n };
    expect(await pending).toBe(fn === right ? 3n : 10n);
    expect(box.x).toBe(3n);
  }
});

test('waiting on a compound assignment retains only the value about to be stored', async () => {
  const source = `
type Pair = { x: bigint; y: bigint };
/** @ensures result === 3n */
async function load(): Promise<bigint> { return 3n; }
/** @ensures result */
export async function right(a: Pair): Promise<boolean> {
  a.x = 1n;
  a.x += await load();
  return a.x === 4n;
}
/** @ensures result */
export async function wrong(a: Pair): Promise<boolean> {
  a.y = 1n;
  a.x += await load();
  return a.y === 1n;
}`;
  const report = await check(source);
  expect(report.messages).toEqual(['Postcondition failed']);
  expect(report.verified).toEqual(['load', 'right']);
  const { right, wrong } = run(source, 'right', 'wrong');
  for (const fn of [right, wrong]) {
    const pair = { x: 1n, y: 1n };
    const pending = fn(pair);
    pair.x = 8n;
    pair.y = 8n;
    expect(await pending).toBe(fn === right);
    expect(pair.x).toBe(4n);
  }
});

test('a shared array can change before and after suspension, including its length', async () => {
  const source = `
/** @ensures result */
export async function right(xs: bigint[]): Promise<boolean> {
  if (xs.length) xs[0] = 3n;
  await null;
  if (xs.length >= 4294967295) return true;
  const end = xs.length;
  xs.push(7n);
  return xs.length === end+1 && xs[end] === 7n;
}
/** @ensures result */
export async function wrong(xs: bigint[]): Promise<boolean> {
  if (xs.length === 0) return true;
  xs[0] = 3n;
  await null;
  return xs.length > 0 && xs[0] === 3n;
}
/** @ensures result */
export async function stale(xs: bigint[]): Promise<boolean> {
  await right(xs);
  return xs.length > 0;
}`;
  const report = await check(source);
  expect(report.messages).toEqual(['Postcondition failed', 'Postcondition failed']);
  expect(report.verified).toEqual(['right']);
  const { right, wrong, stale } = run(source, 'right', 'wrong', 'stale');
  for (const fn of [right, wrong, stale]) {
    const xs = [1n];
    const pending = fn(xs);
    expect(xs[0]).toBe(3n);
    if (fn === stale) await Promise.resolve();
    xs.length = 0;
    expect(await pending).toBe(fn === right);
    if (fn === right) expect(xs).toEqual([7n]);
  }
});

test('shared array writes reject a promise group and stale index bounds', async () => {
  const source = `async function change(xs: bigint[]): Promise<void> { if(xs.length>0)xs[0]=2n; }
/** @ensures true */
export async function group(xs: bigint[]): Promise<void> { await Promise.all([change(xs),change(xs)]); }
/** @requires xs.length > 0 */
export async function stale(xs: bigint[]): Promise<void> { await null; xs[0] = 4n; }`;
  const report = await check(source);
  expect(report.verified).toEqual(['change']);
  expect(report.messages.join()).toContain('Await each call separately');
  expect(report.messages.join()).toContain('array index in bounds');
  const xs: bigint[] = [1n];
  const pending = run(source, 'stale').stale(xs);
  xs.length = 0;
  await pending;
  expect(xs.length).toBe(1);
});

test.each([
  ['xs:uint8[]', 'without a refinement'],
  ['xs:(1|2)[]', 'without a refinement'],
  ['xs:number[], other:string[]', 'one element type'],
])('a shared array needs one plain element type in %s', async (params, reason) => {
  const report = await check(`import type {uint8} from '@verifyscript/core';
/** @ensures true */
export async function change(${params}):Promise<void> {
  if(xs.length < 4294967295) xs.push(1);
}`);
  expect(report.verified).toEqual([]);
  expect(report.messages.join()).toContain(reason);
});

test('an immediately awaited call keeps its preconditions and postconditions', async () => {
  const example = `
/** @requires x >= 0n
 * @ensures result === x */
export async function step(x: bigint): Promise<bigint> { return x; }
/** @requires x >= 0n
 * @ensures result === x */
export async function wait(x: bigint): Promise<bigint> {
  const p = step(x);
  return await p;
}`;
  expect(await check(example)).toMatchObject({ verified: ['step', 'wait'], messages: [] });
  expect((await check(example.replace('step(x);', 'step(-1n);'))).messages).toContain(
    'Precondition failed calling step',
  );
  expect((await check(example.replace('step(x);', 'step(x + 1n);'))).messages).toContain('Postcondition failed');
  for (const code of ['return p;', 'return x;', 'await null; return await p;'])
    expect((await check(example.replace('return await p;', code))).messages[0]).toContain('A local promise needs');
});

const gap = `
let shared = 0n;
/** @requires x >= 0n
 * @ensures result === x */
export async function step(x: bigint): Promise<bigint> { return x; }
/** @requires x >= 0n
 * @ensures result */
export async function wait(x: bigint, o: { x: bigint }): Promise<boolean> {
  let i = x;
  const p = step(x);
  const before = x;
  const value = await p;
  return value === before;
}`;

test('constants of scalars can be between a call and its await', async () => {
  const verified = ['step', 'wait'];
  expect(await check(gap)).toMatchObject({ verified, messages: [] });
  for (const between of [
    'const before = i;',
    'const twice = x * 2n, before = twice - x;',
    'const big = x > 5n && !(x === 7n); const before = big ? x : i;',
  ])
    expect(await check(gap.replace('const before = x;', between))).toMatchObject({ verified, messages: [] });
  const swapped = gap.replace('const p = step(x);\n  const before = x;', 'const before = x;\n  const p = step(x);');
  expect(await check(swapped)).toMatchObject({ verified, messages: [] });
  expect((await check(gap.replace('step(x);', 'step(-1n);'))).messages).toEqual(['Precondition failed calling step']);
  const wrong = gap.replace('step(x);', 'step(x + 1n);');
  expect((await check(wrong)).messages).toEqual(['Postcondition failed']);
  expect(await run(wrong, 'wait').wait(1n, { x: 1n })).toBe(false);
});

test.each([
  ['a write to the argument', 'step(i)', 'i++; const before = i;', false],
  ['a write in an initializer', 'step(i)', 'const before = ++i;', false],
  ['a field', 'step(x)', 'const before = o.x;', false],
  ['a variable of the module', 'step(x)', 'const before = shared;', false],
  ['a call', 'step(x)', 'const before = BigInt(1);', true],
  ['a division that can throw', 'step(x)', 'const before = x / x;', true],
  ['a second suspension', 'step(x)', 'const before = x; await null;', true],
  ['an alias of the promise', 'step(x)', 'const before = x; const q = p;', true],
  ['a closure with the promise', 'step(x)', 'const before = x; const q = () => p;', true],
  ['a return without the await', 'step(x)', 'const before = x; if (x > 5n) return true;', true],
  ['an argument from a field', 'step(o.x)', 'const before = x;', false],
  ['an argument with an effect', 'step(i++)', 'const before = i;', false],
  ['an argument declared later', 'step(y)', 'const y = x; const before = x;', undefined],
])('%s is unsupported between a call and its await', async (_, call, between, value) => {
  const source = gap.replace('step(x);', `${call};`).replace('const before = x;', between);
  const report = await check(source);
  expect(report.verified).not.toContain('wait');
  expect(report.messages.join()).toContain(
    value === undefined ? 'used before its declaration' : 'A local promise needs',
  );
  const result = run(source, 'wait').wait(1n, { x: 2n });
  if (value === undefined) await expect(result).rejects.toThrow(ReferenceError);
  else expect(await result).toBe(value);
});

test('a call does not get the value of a constant declared after it in a JavaScript file', async () => {
  const source = `
/** @param {bigint} x
 * @returns {Promise<bigint>}
 * @ensures result === x */
export async function step(x) { return x; }
/** @param {bigint} x
 * @returns {Promise<bigint>}
 * @ensures result === x */
export async function wait(x) {
  const p = step(y);
  const y = x;
  return await p;
}`;
  const report = await check(source, 'js');
  expect(report.verified).not.toContain('wait');
  await expect(run(source, 'wait').wait(1n)).rejects.toThrow(ReferenceError);
  expect(report.messages.join()).toMatch(/A local promise needs|used before its declaration/);
});

test('a rejection after other constants reaches the catch around the await', async () => {
  const example = `
/** @ensures result === x */
export async function step(x: bigint): Promise<bigint> {
  if (x < 0n) throw new Error('negative');
  return x;
}
/** @ensures result */
export async function wait(o: { x: bigint }): Promise<boolean> {
  const before = o.x;
  try {
    const p = step(before);
    const same = before;
    const value = await p;
    return value === same;
  } catch { return true; }
}`;
  expect((await check(example)).messages).toEqual([]);
  expect((await check(example.replace('return true;', 'return false;'))).messages).toEqual(['Postcondition failed']);
  expect((await check(example.replace('=== same', '=== o.x'))).messages).toEqual(['Postcondition failed']);
  expect(await run(example, 'wait').wait({ x: -1n })).toBe(true);
});

test('an immediately awaited rejection reaches catch and a fulfilled call forgets shared fields', async () => {
  const example = `
/** @ensures result === x */
export async function step(x: bigint): Promise<bigint> {
  if (x < 0n) throw new Error('negative');
  return x;
}
/** @ensures result */
export async function wait(o: { x: bigint }): Promise<boolean> {
  const before = o.x;
  try {
    const p = step(before);
    const resultOfStep = await p;
    return resultOfStep === before;
  } catch { return true; }
}`;
  expect((await check(example)).messages).toEqual([]);
  expect((await check(example.replace('return true;', 'return false;'))).messages).toContain('Postcondition failed');
  expect((await check(example.replace('=== before', '=== o.x'))).messages).toContain('Postcondition failed');
  expect(await run(example, 'wait').wait({ x: -1n })).toBe(true);
});

const bounded = `
/** @ensures result >= 0n */
export async function collect(events: AsyncIterable<bigint>): Promise<bigint> {
  let total = 0n;
  let left = 3n;
  /** @invariant total >= 0n && left >= 0n
   * @decreases left */
  for await (const event of events) {
    left--;
    if (event > 0n) total += event;
    if (left <= 0n) break;
  }
  return total;
}`;

test('for await checks the consumer bound and invariant even if the source never ends', async () => {
  expect(await check(bounded)).toMatchObject({ verified: ['collect'], messages: [], mayThrow: ['collect'] });
  const wrong = bounded.replace('+= event', '-= event');
  expect((await check(wrong)).messages.join()).toContain('Loop invariant not preserved');
  expect((await check(bounded.replace('left--;', ''))).messages.join()).toContain(
    'Loop measure did not strictly decrease',
  );
  let closed = false;
  async function* values() {
    try {
      yield 3n;
      yield -1n;
      yield 4n;
      throw new Error('one read too many');
    } finally {
      closed = true;
    }
  }
  expect(await run(bounded, 'collect').collect(values())).toBe(7n);
  expect(closed).toBe(true);
  expect(await run(wrong, 'collect').collect(values())).toBe(-7n);
});

test('for await handles rejection of next and of close after break', async () => {
  const caught = bounded
    .replace('  let total', '  try { let total')
    .replace('return total;', 'return total; } catch { return 0n; }');
  expect((await check(caught)).messages).toEqual([]);
  const wrong = caught.replace('return 0n;', 'return -1n;');
  expect((await check(wrong)).messages).toContain('Postcondition failed');
  async function* rejected(close: boolean) {
    try {
      if (close) {
        yield 1n;
        yield 2n;
        yield 3n;
      }
    } finally {
      await Promise.reject(new Error('rejected'));
    }
  }
  const { collect } = run(wrong, 'collect');
  expect(await collect(rejected(false))).toBe(-1n);
  expect(await collect(rejected(true))).toBe(-1n);
});

test('for await forgets shared state before the first body and on completion', async () => {
  const stale = `
/** @ensures result */
export async function same(events: AsyncIterable<bigint>, o: { id: bigint }): Promise<boolean> {
  const before = o.id;
  /** @invariant true
   * @decreases 1n */
  for await (const event of events) {
    if (event > 0n) return before === o.id;
    break;
  }
  return true;
}`;
  expect((await check(stale)).messages).toContain('Postcondition failed');
  expect(
    (await check(stale.replace('return before === o.id;', 'break;').replace('return true;', 'return before === o.id;')))
      .messages,
  ).toContain('Postcondition failed');
  const o = { id: 1n };
  async function* events() {
    o.id++;
    yield 1n;
  }
  expect(await run(stale, 'same').same(events(), o)).toBe(false);
});

const produced = `
/** @requires first > 0n
 * @ensures result >= first */
export async function* steps(first: bigint): AsyncGenerator<bigint> {
  yield first;
  yield first + 1n;
}
/** @ensures result >= 0n */
export async function collect(): Promise<bigint> {
  let total = 0n;
  let left = 3n;
  /** @invariant total >= 0n && left >= 0n
   * @decreases left */
  for await (const event of steps(1n)) {
    left--;
    total += event;
    if (left <= 0n) break;
  }
  return total;
}`;

test('the contract of an async generator describes each value that it yields', async () => {
  expect(await check(produced)).toMatchObject({ verified: ['steps', 'collect'], messages: [] });
  expect(await run(produced, 'steps', 'collect').collect()).toBe(3n);
  const bad = await check(produced.replace('yield first + 1n', 'yield -1n'));
  expect(bad.verified).toEqual([]);
  expect(bad.diagnostics[0]).toMatchObject({ message: 'Postcondition failed', line: 3 });
  expect(await run(produced.replace('yield first + 1n', 'yield -1n'), 'steps', 'collect').collect()).toBe(0n);
  // Without the contract, nothing says that the values are positive.
  const silent = await check(produced.replace('\n * @ensures result >= first', ''));
  expect(silent).toMatchObject({ verified: ['steps'], messages: ['Loop invariant not preserved'] });
  expect((await check(produced.replace('steps(1n)', 'steps(0n)'))).messages).toEqual([
    'Precondition failed calling steps',
  ]);
  expect((await check(produced.replace('left--;', ''))).messages).toEqual(['Loop measure did not strictly decrease']);
});

test('an async generator in JavaScript yields strings', async () => {
  const source = `
/** @param {string} s
 * @returns {AsyncGenerator<string>}
 * @ensures result.length > 0 */
export async function* names(s) { yield 'a' + s; if (s !== '') yield s; }`;
  expect(await check(source, 'js')).toMatchObject({ verified: ['names'], messages: [] });
  const wrong = await check(source.replace("if (s !== '') ", ''), 'js');
  expect(wrong).toMatchObject({ verified: [], messages: ['Postcondition failed'] });
});

/** A consumer whose result is true unless the loop body finds a value that it excludes. */
const consumer = (body: string, params = '', source = 'steps(1n)') => `${produced}
/** @ensures result */
export async function f(${params}): Promise<boolean> {
  let i = 1n;
  let last = 0n;
  let left = 3n;
  /** @invariant left >= 0n
   * @decreases left */
  for await (const event of ${source}) {
    left--;
    ${body}
    if (left <= 0n) break;
  }
  return true;
}`;

test('a consumer knows only what the contract says about each value', async () => {
  expect((await check(consumer('if (event < 1n) return false;'))).verified).toContain('f');
  // The arguments have the values of the call, also after a write in the loop.
  expect((await check(consumer('i = -5n; if (event < 1n) return false;', '', 'steps(i)'))).verified).toContain('f');
  for (const [body, source] of [
    ['if (event !== 1n) return false;', 'steps(1n)'],
    ['if (last !== 0n && last !== event) return false; last = event;', 'steps(1n)'],
    ['i = 9n; if (event < i) return false;', 'steps(i)'],
  ]) {
    const wrong = consumer(body!, '', source);
    const report = await check(wrong);
    expect(report.verified).not.toContain('f');
    expect(report.messages).toEqual(['Postcondition failed']);
    expect(await run(wrong, 'steps', 'collect', 'f').f()).toBe(false);
  }
});

test('each step and the close of a generator forget shared fields', async () => {
  const stale = consumer('if (o.x !== i) return false;', 'o: { x: bigint }').replace('let i = 1n', 'const i = o.x');
  expect((await check(stale)).messages).toEqual(['Postcondition failed']);
  const closed = `${produced}
/** @ensures result */
export async function f(o: { x: bigint }): Promise<boolean> {
  let seen = o.x;
  /** @invariant true
   * @decreases 1n */
  for await (const event of steps(1n)) { seen = o.x; break; }
  return seen === o.x;
}`;
  expect((await check(closed)).messages).toEqual(['Postcondition failed']);
});

test.each([
  ['a rejection after the first value', 'yield 1n; throw new Error("x");', ''],
  ['a finally that rejects after break', 'try { yield 1n; } finally { throw new Error("x"); }', 'break;'],
])('%s reaches the catch of the consumer', async (_, body, leave) => {
  const source = `
/** @ensures result > 0n */
export async function* steps(): AsyncGenerator<bigint> { ${body} }
/** @ensures result >= 0n */
export async function f(): Promise<bigint> {
  let left = 3n;
  try {
    /** @invariant left >= 0n
     * @decreases left */
    for await (const event of steps()) { left--; if (left <= 0n) break; ${leave} }
    return 1n;
  } catch { return 0n; }
}`;
  expect(await check(source)).toMatchObject({ verified: ['steps', 'f'], messages: [] });
  const wrong = source.replace('return 0n;', 'return -1n;');
  expect((await check(wrong)).messages).toEqual(['Postcondition failed']);
  expect(await run(wrong, 'steps', 'f').f()).toBe(-1n);
});

test.each([
  ['a finally that ends the generator', 'try { yield -1n; } finally { return; }', 'next'],
  ['a finally that yields', 'try { yield 1n; } finally { yield -1n; }', 'next'],
  [
    'a finally that yields if the consumer stops',
    'let done = false; try { yield 1n; done = true; } finally { if (!done) yield -1n; }',
    'return',
  ],
  ['a catch that yields if the consumer throws', 'try { yield 1n; } catch { yield -1n; }', 'throw'],
  ['a parameter that changes', 'n = -1n; yield n;', 'next'],
] as const)('a yield is checked with %s', async (_, body, resume) => {
  const source = `
/** @ensures result > 0n */
export async function* steps(n: bigint): AsyncGenerator<bigint> { ${body} }`;
  expect(await check(source)).toMatchObject({ verified: [], messages: ['Postcondition failed'] });
  const steps = run(source, 'steps').steps(1n) as AsyncGenerator<bigint>;
  const values = [(await steps.next()).value];
  const second =
    resume === 'throw' ? steps.throw(new Error('x')) : resume === 'return' ? steps.return(0) : steps.next();
  values.push((await second).value);
  expect(values).toContain(-1n);
});

test('an async generator can read a smaller one of its own', async () => {
  const source = `
/** @requires n >= 0n
 * @decreases n
 * @ensures result > 0n */
export async function* steps(n: bigint): AsyncGenerator<bigint> {
  if (n > 0n) {
    let left = 3n;
    /** @invariant left >= 0n
     * @decreases left */
    for await (const step of steps(n - 1n)) { left--; yield step; if (left <= 0n) break; }
  }
  yield 1n;
}`;
  expect(await check(source)).toMatchObject({ verified: ['steps'], messages: [] });
  expect((await check(source.replace('steps(n - 1n)', 'steps(n)'))).messages).toEqual([
    'Recursive call did not strictly decrease',
  ]);
  expect((await check(source.replace('yield 1n', 'yield 0n'))).messages).toEqual(['Postcondition failed']);
});

const generator = (body: string, type = 'AsyncGenerator<bigint>', params = '') =>
  `export async function* f(${params}): ${type} { ${body} }`;

test.each([
  ['a returned value', generator('yield 1n; return 2n;', 'AsyncGenerator<bigint, bigint>'), 'Write return;'],
  ['a delegated yield', `${produced}\n${generator('yield* steps(1n);')}`, 'Yield one value, as in yield x;'],
  ['the value of yield', generator('const x: unknown = yield 1n; yield 2n;'), 'Unsupported expression'],
  ['no yield', generator(''), 'This async generator never yields'],
  ['no result type', 'export async function* f() { yield 1n; }', 'Write the result type as AsyncGenerator<T>'],
  ['a yielded object', generator('yield { x: [1n] };', 'AsyncGenerator<{ x: bigint[] }>'), 'must yield number, bigint'],
  ['an object parameter', generator('yield o.x;', undefined, 'o: { x: bigint }'), 'A parameter of an async generator'],
  ['any parameter', generator('yield n;', undefined, 'n: any'), 'A parameter of an async generator'],
  [
    'another AsyncGenerator',
    `interface AsyncGenerator<T> { [Symbol.asyncIterator](): AsyncIterator<T> }\n${generator('yield 1n;')}`,
    'Expected the AsyncGenerator of the standard library',
  ],
  ['a trusted generator', `/** @trusted\n * @ensures result > 0n */\n${generator('yield 1n;')}`, 'cannot be trusted'],
  [
    'an endless loop',
    generator('\n/** @invariant true\n * @decreases 1n */\nwhile (true) { yield 1n; }'),
    'Loop measure',
  ],
  [
    'a generator as a value',
    `${produced}\nexport async function f(): Promise<boolean> { const it: any = steps(1n); return true; }`,
    'steps is an async generator. Read its values with for await (const item of steps(...))',
  ],
  [
    'a generator in a local',
    consumer('', '', 'it').replace('let i = 1n;', 'const it = steps(1n);'),
    'for await is unsupported here',
  ],
  [
    'for await over an async function',
    `${load}\n${consumer('', '', '(load(1n) as any)')}`,
    'for await is unsupported here',
  ],
])('%s is unsupported around async generators', async (_, source, message) => {
  const report = await check(source);
  expect(report.verified).not.toContain('f');
  expect(report.messages.join('\n')).toContain(message);
});

test('sync generator with a number loop', async () => {
  const source = `/** @ensures true */
export function* upTo(n: number): Generator<number> {
  for (let i = 0; i < n; i++) {
    yield i;
  }
}`;
  expect((await check(source)).messages).toEqual(['Unsafe integer arithmetic']);
  const bounded = source.replace('@ensures true', '@requires n <= 1000\n * @ensures result >= 0 && result < n');
  expect(await check(bounded)).toMatchObject({ verified: ['upTo'], messages: [] });
  expect((await check(bounded.replace('result >= 0', 'result > 0'))).diagnostics).toMatchObject([
    { line: 2, message: expect.stringMatching(/^Postcondition failed/), counterexample: expect.any(Object) },
  ]);
});
test('async generator of records', async () => {
  const source = `type Item = { text: string };
/** @ensures result.text === text */
export async function* items(text: string): AsyncGenerator<Item> {
  yield { text };
  yield { text };
}`;
  expect(await check(source)).toMatchObject({ verified: ['items'], messages: [] });
  expect((await check(source.replace('yield { text };\n}', "yield { text: 'wrong' };\n}"))).messages).toEqual([
    'Postcondition failed',
  ]);
});

test('a generator cannot share a yielded record', async () => {
  const source = `/** @ensures result.x === 1n */
export async function* items(): AsyncGenerator<{x: bigint}> {
  const item = {x:1n};
  yield item;
  yield item;
}`;
  expect((await check(source)).verified).toEqual([]);
});
test('sync generators check a yield when the consumer stops', async () => {
  const source = `/** @ensures result === 1n */
export function* items(): Generator<bigint> {
  try { yield 1n; } finally { yield 2n; }
}`;
  expect((await check(source)).messages).toEqual(['Postcondition failed']);
});

test('awaiting Promise.resolve of a number preserves the value', async () => {
  const source = `/** @ensures target: Object.is(result, n) */
export async function next(n: number): Promise<number> {
 const value = await Promise.resolve(n);
 return value;
}`;
  expect(await check(source)).toMatchObject({ verified: ['next'], diagnostics: [] });
  expect((await check(source.replace('Object.is', '!Object.is'))).diagnostics).toMatchObject([
    { line: 1, clause: 'target', message: 'Postcondition failed', counterexample: { n: expect.any(String) } },
  ]);
});
test('a scalar async overload checks the implementation and the settled result at calls', async () => {
  const source = `export async function pick(value: string): Promise<string>;
export async function pick(value: number): Promise<number>;
/** @ensures target: Object.is(result, value) */
export async function pick(value: string | number): Promise<string | number> {
  return value;
}`;
  expect(await check(source)).toMatchObject({ verified: ['pick'], messages: [] });
  expect((await check(source.replace('Object.is', '!Object.is'))).diagnostics).toMatchObject([
    { message: 'Postcondition failed', line: 3, clause: 'target', counterexample: { value: expect.any(String) } },
  ]);
  const caller = `
/** @ensures typeof result === 'string' */
export async function run():Promise<string>{return await pick('a');}`;
  expect(await check(source + caller)).toMatchObject({ verified: ['pick', 'run'], messages: [] });
  expect(
    (
      await check(source.replace('Object.is(result, value)', 'true').replace('return value;', 'return 1;') + caller)
    ).messages.join(),
  ).toContain('overload excludes');
});
test('a direct forwarder describes the value of the fulfilled promise', async () => {
  const source = `/** @ensures result === name */
async function read(name:string):Promise<string>{ return name; }
/** @ensures target: result === name */
export function load(name:string):Promise<string>{return read(name);}`;
  const caller = `
/** @ensures result === name */
export async function caller(name:string):Promise<string>{return await load(name);}`;
  expect(await check(source + caller)).toMatchObject({ verified: ['read', 'load', 'caller'], messages: [] });
  expect((await check(source.replace('target: result ===', 'target: result !=='))).diagnostics).toMatchObject([
    { line: 3, clause: 'target', message: 'Postcondition failed', counterexample: { name: expect.any(String) } },
  ]);
  expect((await check(source.replace('return read(name)', 'return read(name.trim())'))).messages.join()).toContain(
    'Forward a call',
  );
});
test('an async function can return a fresh record with readonly scalar fields', async () => {
  const source = `interface Page { readonly name: string }
/** @ensures target: result.name === name */
export async function load(name:string):Promise<Page>{return {name};}`;
  expect(await check(source)).toMatchObject({ verified: ['load'], messages: [] });
  expect((await check(source.replace('===', '!=='))).diagnostics).toMatchObject([
    { line: 2, clause: 'target', message: 'Postcondition failed', counterexample: { name: expect.any(String) } },
  ]);
  const shared = source.replace('name:string)', 'name:string, page:Page)').replace('return {name};', 'return page;');
  expect((await check(shared)).messages.join()).toContain('An async function can only return');
});
