import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import ts from 'typescript';
import { afterAll, expect, test } from 'vitest';
import { verify, verifyWithTests } from '../packages/core/src/verify.js';
import { evaluate } from './adversarial-helpers.js';

const dir = mkdtempSync(join(tmpdir(), 'rattlescript-async-methods-'));
afterAll(() => rmSync(dir, { recursive: true, force: true }));
let id = 0;
function fixture(text: string, ext = 'ts') {
  const file = join(dir, `case${++id}.${ext}`);
  writeFileSync(file, text);
  return file;
}
async function check(text: string, ext = 'ts') {
  const { verified, mayThrow, diagnostics } = await verify([fixture(text, ext)]);
  return { verified, mayThrow, messages: diagnostics.map((d) => d.message) };
}

interface Account {
  low: number;
  high: number;
  n: bigint;
  child: { v: bigint };
  maybe: number | null;
  f: (...args: unknown[]) => Promise<unknown>;
}
const source = (members: string) => `
export class Child {
  v: bigint;
  constructor() { this.v = 0n; }
}
/** @invariant this.low <= this.high */
export class Account {
  low: number = 0;
  high: number = 10;
  n: bigint = 0n;
  child: Child = new Child();
  maybe: number | null = null;
  get twice(): bigint { return this.n; }
  /** @ensures result === x */
  async load(x: bigint): Promise<bigint> { await null; return x; }
  /** @ensures result === x */
  store(x: bigint): bigint { this.n = x; return x; }
  /** @ensures true */
  async clear(): Promise<void> { this.n = 0n; }
  ${members.replace('*/ ', '*/\n  ')}
}`;
const method = (body: string, params = '') => `/** @ensures result */ async f(${params}): Promise<boolean> { ${body} }`;
const account = (text: string) =>
  new (evaluate(ts.transpile(source(text), { target: ts.ScriptTarget.ES2022 }), 'Account')
    .Account as new () => Account)();
const failed = 'Postcondition failed';

// Node runs each wrong method, and what other code does while it waits breaks the claim. Its twin is verified.
test.each<[string, wrong: string, right: string, change: (a: Account) => void, ...args: unknown[]]>([
  [
    'a field',
    method('const a = this.n; await null; return a === this.n;'),
    method('await null; const a = this.n; return a === this.n;'),
    (a) => a.n++,
  ],
  [
    'what the method wrote',
    method('this.n = 1n; await null; return this.n === 1n;'),
    method('await null; this.n = 1n; return this.n === 1n;'),
    (a) => a.n++,
  ],
  [
    'another field than the one that gets the value',
    method('this.high = 20; this.n = await this.load(5n); return this.high === 20;'),
    method('this.high = 20; this.n = await this.load(5n); return this.n === 5n;'),
    (a) => (a.high = 30),
  ],
  [
    'an object in a field',
    method('const c = this.child; await null; return c === this.child;'),
    method('const c = this.child; await null; return c === c;'),
    (a) => (a.child = { v: 1n }),
  ],
  [
    'a field of an object with a name',
    method('const c = this.child; const v = c.v; await null; return v === c.v;'),
    method('const c = this.child; await null; c.v = 2n; return c.v === 2n;'),
    (a) => a.child.v++,
  ],
  [
    'a field that can be null',
    method('this.maybe = 1; await null; return this.maybe !== null;'),
    method('await null; this.maybe = 1; return this.maybe !== null;'),
    (a) => (a.maybe = null),
  ],
  [
    'what a getter reads',
    method('const a = this.twice; await null; return a === this.twice;'),
    method('await null; const a = this.twice; return a === this.twice;'),
    (a) => a.n++,
  ],
  [
    'a field, in a branch',
    method('this.n = 1n; if (b) { await null; } return this.n === 1n;', 'b: boolean'),
    method('this.n = 1n; if (b) { await null; } return b || this.n === 1n;', 'b: boolean'),
    (a) => a.n++,
    true,
  ],
  [
    'a field, in a loop that is unrolled',
    method('this.n = 1n; for (let i = 0; i < 2; i++) { await null; } return this.n === 1n;'),
    method('const n = 1n; this.n = n; for (let i = 0; i < 2; i++) { await null; } return n === 1n;'),
    (a) => a.n++,
  ],
  [
    'a field, in any other loop',
    method(
      'this.n = 1n;\n/** @invariant this.low <= this.high */\nfor (let i = 0n; i < k; i++) { await null; }\nreturn this.n === 1n;',
      'k: bigint',
    ),
    method(
      'const n = 1n; this.n = n;\n/** @invariant this.low <= this.high */\nfor (let i = 0n; i < k; i++) { await null; }\nreturn n === 1n;',
      'k: bigint',
    ),
    (a) => a.n++,
    2n,
  ],
  [
    'a field, before a catch',
    method('this.n = 1n; try { await p; } catch { return this.n === 1n; } return true;', 'p: Promise<bigint>'),
    method('const n = 1n; this.n = n; try { await p; } catch { return n === 1n; } return true;', 'p: Promise<bigint>'),
    (a) => a.n++,
    Promise.reject(new Error('no')),
  ],
  [
    'a field, before a finally',
    method('let ok = true; this.n = 1n; try { await null; } finally { ok = this.n === 1n; } return ok;'),
    method('let ok = true; try { await null; } finally { this.n = 1n; ok = this.n === 1n; } return ok;'),
    (a) => a.n++,
  ],
  [
    'what a method with an await in it wrote',
    method('await this.clear(); return this.n === 0n;'),
    method('await this.clear(); this.n = 0n; return this.n === 0n;'),
    (a) => a.n++,
  ],
  [
    'what a method without an await in it wrote',
    method('await this.store(1n); return this.n === 1n;'),
    method('this.store(1n); return this.n === 1n;'),
    (a) => a.n++,
  ],
  [
    'a field, before a let that gets the value',
    method('let x: bigint; this.n = 1n; x = await this.load(2n); return this.n === 1n && x === 2n;'),
    method('let x: bigint; this.n = 1n; x = await this.load(2n); return x === 2n;'),
    (a) => a.n++,
  ],
])('an await forgets %s', async (_, wrong, right, change, ...args) => {
  const { verified, messages } = await check(source(wrong));
  expect(verified).not.toContain('Account.f');
  expect(messages).toEqual([failed]);
  expect((await check(source(right))).messages).toEqual([]);
  const object = account(wrong);
  const pending = object.f(...args);
  change(object);
  expect(await pending).toBe(false);
});

// Other code can use the object at each `await`, so Node sees an object that breaks its invariant there.
test.each<[string, wrong: string, right: string, ...args: unknown[]]>([
  [
    'at an await',
    method('this.low = 20; await null; this.high = 30; return true;'),
    method('this.low = 20; this.high = 30; await null; return true;'),
  ],
  [
    'at an await of a call',
    method('this.low = 20; const x = await this.load(1n); this.high = 30; return x === 1n;'),
    method('this.low = 20; this.high = 30; const x = await this.load(1n); return x === 1n;'),
  ],
  [
    'at a returned promise',
    `/** @ensures true */ async f(): Promise<void> { this.low = 20; return this.clear(); }`,
    `/** @ensures true */ async f(): Promise<void> { this.low = 5; return this.clear(); }`,
  ],
  [
    'in a loop',
    method('for (let i = 0; i < 2; i++) { this.low = 20; await null; this.low = 0; } return true;'),
    method('for (let i = 0; i < 2; i++) { this.low = 20; this.low = 0; await null; } return true;'),
  ],
])('a class invariant has to hold %s', async (_, wrong, right, ...args) => {
  const { verified, messages } = await check(source(wrong));
  expect(verified).not.toContain('Account.f');
  expect(messages.join()).toMatch(/class invariant of Account can be broken at this await|calling Account invariant/);
  expect((await check(source(right))).messages).toEqual([]);
  const object = account(wrong);
  void object.f(...args);
  expect(object.low <= object.high).toBe(false);
});

test('a test before an await says nothing after it', async () => {
  const quota = (before: string, after: string) => `
/** @invariant 0 <= this.used && this.used <= this.limit */
export class Quota {
  used: number = 0;
  limit: number = 10;
  /** @requires amount >= 0 */
  async take(amount: number, saved: Promise<bigint>): Promise<boolean> {
    ${before}
    if (this.used + amount > this.limit) return false;
    ${after}
    this.used += amount;
    return true;
  }
}`;
  expect(await check(quota('await saved;', ''))).toMatchObject({
    verified: ['Quota.constructor', 'Quota.take'],
    mayThrow: ['Quota.take'],
    messages: [],
  });
  const wrong = quota('', 'await saved;');
  expect(await check(wrong)).toMatchObject({
    verified: ['Quota.constructor'],
    messages: ['Precondition failed calling Quota invariant at exit'],
  });
  const { Quota } = evaluate(ts.transpile(wrong, { target: ts.ScriptTarget.ES2022 }), 'Quota');
  const object = new Quota();
  await Promise.all([object.take(8, Promise.resolve(0n)), object.take(8, Promise.resolve(0n))]);
  expect(object.used).toBe(16);
});

test('the invariants and types of fields hold after an await', async () => {
  const text = `import type { int } from '@rattlescript/core';
/** @invariant this.low <= this.high */
export class Range {
  low: number = 0;
  high: number = 1;
  count: int = 0;
  /** @ensures result */
  async f(): Promise<boolean> { await null; return this.low <= this.high && Number.isInteger(this.count); }
  /** @ensures result === old(this.count) */
  async g(): Promise<int> { const count = this.count; await null; this.count = 1; return count; }
  /** @ensures result === old(this.count) */
  async h(): Promise<int> { await null; return this.count; }
}`;
  expect(await check(text)).toMatchObject({
    verified: ['Range.constructor', 'Range.f', 'Range.g'],
    messages: [failed],
  });
});

test('a JavaScript class has async methods', async () => {
  const text = (value: number) => `
/** @param {bigint} x
 * @returns {Promise<bigint>} */
async function next(x) { await null; return x + 1n; }
export class Box {
  constructor() {
    /** @type {bigint} */
    this.value = 0n;
  }
  /** @param {Promise<bigint>} p
   * @returns {Promise<bigint>}
   * @ensures result === ${value}n */
  async f(p) { this.value = await p; this.value = await next(1n); return this.value; }
}`;
  expect(await check(text(2), 'js')).toMatchObject({ verified: ['Box.f'], messages: [] });
  expect(await check(text(3), 'js')).toMatchObject({ verified: [], messages: [failed] });
});

const name = 'Give the value a name first';
const own = 'gives a promise. Read its value with await';
test.each([
  ['a compound write', '/** @ensures true */ async f(): Promise<void> { this.n += await this.load(1n); }', name],
  [
    'a write to a nested field',
    '/** @ensures true */ async f(): Promise<void> { this.child.v = await this.load(1n); }',
    name,
  ],
  [
    'an await inside an expression',
    '/** @ensures true */ async f(): Promise<bigint> { return this.n + (await this.load(1n)); }',
    name,
  ],
  ['a call without await', '/** @ensures true */ async f(): Promise<void> { this.clear(); }', own],
  ['a call in a synchronous method', '/** @ensures true */ f(): void { this.clear(); }', own],
  [
    'the value of a method without one',
    '/** @ensures true */ async f(): Promise<void> { const x = await this.clear(); }',
    'A void method has no value',
  ],
  ['this in a postcondition', '/** @ensures this.n === 1n */ async f(): Promise<void> { this.n = 1n; }', 'old(...)'],
  [
    'a path that leaves old in a postcondition',
    '/** @ensures result === old(this.child).v */ async f(): Promise<bigint> { return this.child.v; }',
    'around the whole path',
  ],
  [
    'an object as a parameter',
    '/** @ensures true */ async f(c: Child): Promise<void> { c.v = 1n; }',
    'c is unsupported in an async method',
  ],
  [
    'an object as the result',
    '/** @ensures true */ async f(): Promise<Child> { return this.child; }',
    'An async function can only return',
  ],
  [
    'a promise that a method passes on',
    '/** @ensures true */ async g(p: Promise<bigint>): Promise<void> { await p; } /** @ensures true */ async f(p: Promise<bigint>): Promise<void> { await this.g(p); }',
    'A method cannot pass a promise',
  ],
  [
    'Promise.all',
    '/** @ensures true */ async f(): Promise<void> { const [a, b] = await Promise.all([this.load(1n), this.load(2n)]); }',
    'Unsupported value of Promise.all',
  ],
  ['a call of itself', '/** @ensures true */ async f(): Promise<void> { await this.f(); }', 'Recursive method call'],
  [
    'a @snapshot',
    '/** @snapshot a = this.n\n* @ensures result === a */ async f(): Promise<bigint> { return this.n; }',
    '@snapshot is unsupported here',
  ],
  [
    '@preserves',
    '/** @preserves this.n\n* @ensures true */ async f(): Promise<void> { await null; }',
    '@preserves is unsupported here',
  ],
])('an async method rejects %s', async (_, text, message) => {
  const { verified, messages } = await check(source(text));
  expect(verified).not.toContain('Account.f');
  expect(messages.join('\n')).toContain(message);
});

test.each([
  [
    'an array in a field',
    `export class A { xs: number[] = []; /** @ensures result >= 0 */
async f(): Promise<number> { await null; return this.xs.length; } }`,
    'An array, a Map or a Set in a field',
  ],
  [
    'a write that can break the invariant of another object',
    `/** @invariant this.w >= 0 */
export class B { w: number = 0; }
export class A { b: B = new B(); /** @ensures true */
async f(): Promise<void> { await null; this.b.w = 1; } }`,
    'unsupported in a method with a loop or an await',
  ],
  [
    'a method that an async one overrides',
    `export class A { n: number = 0; constructor() { this.n = 0; } /** @ensures true */
save(): void { this.n = 1; } }
export class B extends A { async save(): Promise<void> { await null; } /** @ensures true */
f(): void { this.save(); } }`,
    'async',
  ],
])('%s is rejected with an async method', async (_, text, message) => {
  const { verified, messages } = await check(text);
  expect(verified).not.toContain('A.f');
  expect(verified).not.toContain('B.f');
  expect(messages.join('\n')).toContain(message);
});

test('no test is generated for an async method', async () => {
  const text = (word: string) => `export class A {
  constructor() { /** @type {number} */
    this.n = 0; }
  /** @returns {${word ? 'Promise<number>' : 'number'}}
   * @ensures result === 1 */
  ${word} f() { return this.n; }
}`;
  const { tests } = await verifyWithTests([fixture(text(''), 'js')], join(dir, 'sync.test.js'));
  expect(tests).toContain('prototype.f');
  const { diagnostics, tests: none } = await verifyWithTests(
    [fixture(text('async'), 'js')],
    join(dir, 'async.test.js'),
  );
  expect(diagnostics.map(({ message }) => message)).toEqual([failed]);
  expect(none).toBeUndefined();
});
