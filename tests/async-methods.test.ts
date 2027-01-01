import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import ts from 'typescript';
import { afterAll, expect, test } from 'vitest';
import { verify, verifyWithTests } from '../packages/core/src/verify.js';
import { evaluate } from './adversarial-helpers.js';

const dir = mkdtempSync(join(tmpdir(), 'verifyscript-async-methods-'));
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

const rejected = Promise.reject(new Error('no'));
rejected.catch(() => {});

// Node runs each wrong method, and what other code does while it waits breaks the claim. Its twin is verified.
test.each<[string, wrong: string, right: string, change: (a: Account) => void, ...args: unknown[]]>([
  [
    'a field',
    method('const a = this.n; await null; return a === this.n;'),
    method('await null; const a = this.n; return a === this.n;'),
    (a) => a.n++,
  ],
  [
    'a competing write during a compound assignment',
    method('this.n = 2n; this.n += await this.load(1n); return this.n === 4n;'),
    method('this.n = 2n; this.n += await this.load(1n); return this.n === 3n;'),
    (a) => a.n++,
  ],
  [
    'a write to another field during a compound assignment',
    method('this.child.v = 1n; this.n *= await this.load(2n); return this.child.v === 1n;'),
    method('const n = this.n; this.n *= await this.load(2n); return this.n === n * 2n;'),
    (a) => a.child.v++,
  ],
  [
    'what the method wrote',
    method('this.n = 1n; await null; return this.n === 1n;'),
    method('await null; this.n = 1n; return this.n === 1n;'),
    (a) => a.n++,
  ],
  [
    'another field than the one that gets the value',
    method('this.child.v = 2n; this.n = await this.load(5n); return this.child.v === 2n;'),
    method('this.child.v = 2n; this.n = await this.load(5n); return this.n === 5n;'),
    (a) => a.child.v++,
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
    rejected,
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
    `/** @ensures true */ async f(): Promise<void> { this.low = this.high; return this.clear(); }`,
  ],
  [
    'in a loop',
    method('for (let i = 0; i < 2; i++) { this.low = 20; await null; this.high = 30; } return true;'),
    method('for (let i = 0; i < 2; i++) { this.low = 20; this.high = 30; await null; } return true;'),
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
  const text = `import type { int } from '@verifyscript/core';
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
  expect(await check(text(2), 'js')).toMatchObject({ verified: ['next', 'Box.f'], messages: [] });
  expect(await check(text(3), 'js')).toMatchObject({ verified: ['next'], messages: [failed] });
});

const name = 'Give the value a name first';
const own = 'gives a promise. Read its value with await';
test.each([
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
  [
    'this in a postcondition',
    '/** @ensures this.n === 1n */ async f(): Promise<void> { await null; this.n = 1n; }',
    'old(...)',
  ],
  [
    'a path that leaves old in a postcondition',
    '/** @ensures result === old(this.child).v */ async f(): Promise<bigint> { await null; return this.child.v; }',
    'around the whole path',
  ],
  [
    'a parameter field in a postcondition',
    '/** @ensures c.v === 1n */ async f(c: Child): Promise<void> { await null; c.v = 1n; }',
    'old(...)',
  ],
  [
    'an object as the result',
    '/** @ensures true */ async f(): Promise<Child> { return this.child; }',
    'An async function can only return',
  ],
  [
    'a promise that a method passes on',
    '/** @ensures true */ async g(p: Promise<bigint>): Promise<void> { await p; }\n/** @ensures true */\nasync f(p: Promise<bigint>): Promise<void> { await this.g(p); }',
    'A method cannot pass a promise',
  ],
  [
    'Promise.all',
    '/** @ensures true */ async f(): Promise<void> { const [a, b] = await Promise.all([this.load(1n), this.load(2n)]); }',
    'Promise.all is unsupported in a method of a class',
  ],
  ['a call of itself', '/** @ensures true */ async f(): Promise<void> { await this.f(); }', 'Recursive method call'],
  [
    'snapshot of an object',
    '/** @snapshot a = this.child\n* @ensures result === a.v */ async f(): Promise<bigint> { await null; return this.n; }',
    'can only snapshot a scalar',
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
    'an array index relying on an entry bound',
    `export class A { xs: Array<number> = [1];
/** @requires this.xs.length === 1
 * @ensures true */
async f(): Promise<number> { await null; return this.xs[0]; } }`,
    'Reading an array element',
  ],
  [
    'a field with the name length',
    `export class A { length: number = 1;
/** @ensures result === 1 */
async f(): Promise<number> { await null; return this.length === 1 ? 1 : 1; } }`,
    'a field with the name length',
  ],
  [
    'a write that can break the invariant of another object',
    `/** @invariant this.w >= 0 */
export class B { w: number = 0; }
export class A { b: B = new B(); 
/** @ensures true */
async f(): Promise<void> { await null; this.b.w = 1; } }`,
    'unsupported in a method with a loop or an await',
  ],
])('%s is rejected with an async method', async (_, text, message) => {
  const { verified, messages } = await check(text);
  expect(verified).not.toContain('A.f');
  expect(messages.join('\n')).toContain(message);
});

// Other code can change such an array during the await. The same method without async is verified.
test.each([
  ['a field', '', 'this.items'],
  ['a parameter', 'items: Item[]', 'items'],
])('an array of plain objects in %s is rejected in an async method', async (_, params, items) => {
  const text = (async: string, type: string, wait: string) => `
export interface Item { price: number }
export class Cart {
  items: Item[] = [];
  /** @requires ${items}.length > 0
   * @ensures Object.is(result, old(${items}[0].price)) */
  ${async}first(${params}): ${type} { ${wait}return ${items}[0]!.price; }
  /** @requires ${items}.length > 0
   * @ensures true */
  ${async}other(${params}): ${type} { ${wait}return ${items}[0]!.price; }
}`;
  expect(await check(text('', 'number', ''))).toMatchObject({ verified: ['Cart.first', 'Cart.other'], messages: [] });
  // Without an await, the method has returned before other code runs.
  expect((await check(text('async ', 'Promise<number>', ''))).verified).toEqual(['Cart.first', 'Cart.other']);
  const { verified, messages } = await check(text('async ', 'Promise<number>', 'await null; '));
  expect(verified).toEqual([]);
  expect(messages).toHaveLength(2);
  for (const message of messages) expect(message).toContain('unsupported in an async method');

  const cart = { items: [{ price: 1 }] };
  const { Cart } = evaluate(
    ts.transpile(text('async ', 'Promise<number>', 'await null; '), { target: ts.ScriptTarget.ES2022 }),
    'Cart',
  ) as { Cart: new () => typeof cart & { first: (items: typeof cart.items) => Promise<number> } };
  const made = Object.assign(new Cart(), cart);
  const result = made.first(made.items);
  made.items[0]!.price = 2;
  expect(await result).toBe(2);
});

test.each([
  ['m', 'Map<string, bigint>', 'new Map()', 'size === 1'],
  ['s', 'Set<bigint>', 'new Set()', 'size === 1'],
  ['xs', 'number[]', '[]', 'length === 1'],
  ['items', 'Item[]', '[]', 'length === 1'],
  ['shape', 'Shape', "{ kind: 'a', r: 1 }", ''],
  ['item', 'Item', '{ price: 1 }', ''],
  ['text', 'string', "'a'", ''],
  ['next', 'Box', 'new Box()', ''],
])('an await forgets whether the field %s of the type %s is null', async (key, type, value, use) => {
  const text = (body: string) => `export interface Item { price: number }
export type Shape = { kind: 'a'; r: number } | { kind: 'b'; w: number };
export class Box {
  n: bigint = 0n;
  ${key}: ${type} | null = null;
  /** @ensures result */
  async f(): Promise<boolean> { ${body} }
}`;
  const run = (body: string) =>
    evaluate(ts.transpile(text(body), { target: ts.ScriptTarget.ES2022 }), 'Box').Box as new () => {
      [key: string]: unknown;
      f: () => Promise<boolean>;
    };
  const field = 'this.' + key;
  // Whether other code finds null in the field, and the claim before and after the wait.
  for (const [empty, before, after] of [
    [true, `if (${field} !== null) return true;`, `return ${field} === null;`],
    [false, `if (${field} === null) return true;`, `return ${field} !== null;`],
    [true, `${field} = null;`, `return ${field} === null;`],
  ] as const) {
    const wrong = `${before} await null; ${after}`;
    expect(await check(text(wrong)), wrong).toMatchObject({ verified: [], messages: [failed] });
    const right = `await null; ${before} ${after}`;
    expect(await check(text(right)), right).toMatchObject({ verified: ['Box.f'], messages: [] });
    // Node: the other code stores what the claim excludes.
    const Box = run(wrong);
    const box = new Box();
    const other = new Function('Box', `return ${value}`)(Box) as unknown;
    box[key] = empty ? null : other;
    const result = box.f();
    box[key] = empty ? other : null;
    expect(await result).toBe(false);
  }
  if (!use) return;
  const { verified, messages } = await check(text(`await null; return ${field} === null || ${field}.${use};`));
  expect(verified).toEqual([]);
  if (['m', 's'].includes(key)) {
    expect(messages).toEqual([failed]);
    return;
  }
  expect(messages.join('\n')).toMatch(/The value of the field \w+ cannot be used here/);
});

// `Holder.r` can be any R, also one that other code stores there during the wait. `make` can return a new object.
test('a write after an await cannot break the invariant of an object that the method does not know', async () => {
  const text = (body: string) => `/** @invariant this.r.v <= 5n */
export class Holder { r: R; constructor() { this.r = new R(); } }
export class R {
  v: bigint;
  constructor() { this.v = 0n; }
  /** @ensures true */
  make(): R { return new R(); }
  /** @ensures true */
  async f(k: bigint): Promise<void> { ${body} }
}
export class S extends R {
  /** @ensures true */
  make(): R { return this; }
}`;
  for (const body of ['await null;', 'const r = this.make(); await null;', 'await null; const r = this.make();']) {
    const wrong = await check(text(body + ' this.v = 9n;'));
    expect(wrong.verified, body).not.toContain('R.f');
    expect(wrong.messages.join('\n')).toContain('This can break the invariant of another Holder');
    const right = await check(text(body + ' this.v = 1n;'));
    expect(right.verified, body).toContain('R.f');
    expect(right.messages).toEqual([]);
  }
  const loop = await check(text('for (let i = 0n; i < k; i++) { await null; this.make(); this.v = 1n; }'));
  expect(loop.verified).not.toContain('R.f');
  expect(loop.messages.join('\n')).toContain('that it does not know');
});

test('private fields and objects of the same class can change during an await', async () => {
  const text = `/** @invariant this.#low <= this.#high */
export class Node {
  #low: number;
  #high: number;
  private n: number;
  me: Node;
  constructor() { this.#low = 0; this.#high = 1; this.n = 0; this.me = this; }
  async touch(): Promise<void> { this.n = 0; }
  /** @ensures result */
  async kept(): Promise<boolean> { await null; return this.#low <= this.#high; }
  /** @ensures result */
  async again(): Promise<boolean> { const m = this.me; await m.touch(); this.n = 7; return this.n === 7; }
  /** @ensures result */
  async lost(): Promise<boolean> { this.n = 7; const m = this.me; await m.touch(); return this.n === 7; }
  async broken(): Promise<void> { this.#low = 5; await null; this.#high = 6; this.#low = 5; }
}`;
  expect(await check(text)).toMatchObject({
    verified: ['Node.constructor', 'Node.touch', 'Node.kept', 'Node.again'],
    messages: [failed, 'The class invariant of Node can be broken at this await, where other code can use the object'],
  });
  const { Node } = evaluate(ts.transpile(text, { target: ts.ScriptTarget.ES2022 }), 'Node');
  expect(await new Node().lost()).toBe(false);
});

// The method does not know the object that it reaches after the loop or the wait.
test.each([
  ['a loop', 'spoil(n: bigint): void', 'for (let i = 0n; i < n; i++) { this.next = this.next.next; }'],
  ['an await', 'async spoil(n: bigint): Promise<void>', 'await null;'],
])('a write after %s cannot break a private field in the invariant of another object', async (_, head, step) => {
  const text = `/** @invariant this.#low <= this.#high */
export class Node {
  #low: number;
  #high: number;
  next: Node;
  constructor() { this.#low = 0; this.#high = 1; this.next = this; }
  /** @ensures true */
  ${head} {
    const first = this.next;
    ${step}
    const c = this.next;
    if (c !== this && c !== first) c.#low = 100;
  }
  /** @ensures result */
  get(): boolean { return this.#low <= this.#high; }
  link(next: Node): void { this.next = next; }
}`;
  expect(await check(text)).toMatchObject({
    verified: ['Node.constructor', 'Node.get', 'Node.link'],
    messages: [
      'A write that can break the invariant of another object is unsupported in a method with a loop or an await',
    ],
  });
  const { Node } = evaluate(ts.transpile(text, { target: ts.ScriptTarget.ES2022 }), 'Node');
  const [a, b, c] = [new Node(), new Node(), new Node()];
  a.link(b);
  b.link(c);
  const done = a.spoil(1n);
  a.link(c);
  await done;
  expect(c.get()).toBe(false);
});

test('a constructor cannot call an async method, and an async method overrides none', async () => {
  const text = `export class Base {
  n: number;
  constructor() { this.n = 0; }
  /** @ensures true */
  async save(): Promise<void> { this.n = 1; }
  /** @ensures this.n === 2 */
  reset(): void { this.n = 2; }
  /** @ensures true */
  async saves(): Promise<void> { await this.save(); }
  /** @ensures this.n === 2 */
  resets(): void { this.reset(); }
}
export class Derived extends Base {
  constructor() { super(); }
  /** @ensures true */
  async save(): Promise<void> { this.n = 3; }
  /** @ensures true */
  async reset(): Promise<void> { await null; this.n = 2; }
  /** @ensures true */
  async above(): Promise<void> { await super.save(); }
}
/** @invariant this.low <= this.high */
export class Early {
  low: number;
  high: number;
  constructor() { this.low = 5; this.high = 0; this.load(); this.high = 9; }
  async load(): Promise<void> { await null; this.high = this.low; }
}`;
  const { verified, messages } = await check(text);
  for (const name of ['Base.saves', 'Base.resets', 'Early.constructor']) expect(verified).not.toContain(name);
  expect(verified).toContain('Derived.above');
  expect(messages.join('\n')).toContain('this.load gives a promise');
  expect(messages.join('\n')).toContain('Derived.reset overrides Base.reset, but is async');
  expect(messages.join('\n')).toContain('An async method that a subclass overrides');
});

test('the range of a field holds after an await only if no other code breaks it', async () => {
  const text = `import type { uint8 } from '@verifyscript/core';
export class Pixel {
  red: uint8 = 0;
  /** @ensures result <= 255 */
  async get(): Promise<number> { await null; return this.red; }
}`;
  expect(await check(text)).toMatchObject({ verified: ['Pixel.get'], messages: [] });
  const { verified, messages } = await check(`${text}\nexport function spoil(p: Pixel): void { p.red = 300; }`);
  expect(verified).toEqual([]);
  expect(messages.join('\n')).toContain('which can break the range of its type');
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
  expect(tests).toContain('prototype["f"]');
  const { diagnostics, tests: none } = await verifyWithTests(
    [fixture(text('async'), 'js')],
    join(dir, 'async.test.js'),
  );
  expect(diagnostics.map(({ message }) => message)).toEqual([failed]);
  expect(none).toBeUndefined();
});

test.each(['this.n', 'c.v'])(
  'an async snapshot of %s keeps its entry value while the object changes',
  async (field) => {
    const text = (returned: string) => `/** @snapshot before = ${field}
   * @ensures result === before */ async f(c: Child): Promise<bigint> {
    const saved = ${field}; await null; return ${returned};
  }`;
    const right = await check(source(text('saved')));
    expect(right.messages).toEqual([]);
    expect(right.verified).toContain('Account.f');
    const wrong = text(field);
    expect((await check(source(wrong))).messages).toEqual([failed]);
    const a = account(wrong);
    const result = a.f(a.child);
    a.n = 1n;
    a.child.v = 1n;
    expect(await result).toBe(1n);
  },
);
test.each([
  ['Map<string, bigint>', "this.items.set('k', 1n);", "this.items.has('k')"],
  ['Set<string>', "this.items.add('k');", "this.items.has('k')"],
  ['Map<string, bigint>', "this.items.clear(); this.items.set('k', 1n);", 'this.items.size === 1'],
  ['Set<string>', "this.items.clear(); this.items.add('k');", 'this.items.size === 1'],
])('a wait forgets %s contents before testing %s and %s', async (type, write, read) => {
  const text = `export class Box {
    items: ${type} = new ${type}();
    /** @ensures result */
    async after(): Promise<boolean> { await null; ${write} return ${read}; }
    /** @ensures result */
    async before(): Promise<boolean> { ${write} await null; return ${read}; }
  }`;
  expect(await check(text)).toMatchObject({ verified: ['Box.after'], messages: [failed] });
  const Box = evaluate(ts.transpile(text, { target: ts.ScriptTarget.ES2022 }), 'Box').Box as new () => {
    items: { clear(): void };
    after(): Promise<boolean>;
    before(): Promise<boolean>;
  };
  for (const method of ['before', 'after'] as const) {
    const box = new Box();
    const pending = box[method]();
    box.items.clear();
    expect(await pending).toBe(method === 'after');
  }
});

test('other code can make two map fields share one map during a wait', async () => {
  const text = `export class Box {
    left: Map<string, bigint> = new Map();
    right: Map<string, bigint> = new Map();
    /** @ensures result */
    async wrong(): Promise<boolean> {
      if (this.left === this.right) return true;
      await null;
      this.left.set('k', 1n);
      this.right.clear();
      return this.left.has('k');
    }
    /** @ensures result */
    async rightOrder(): Promise<boolean> {
      await null;
      if (this.left === this.right) return true;
      this.left.set('k', 1n);
      this.right.clear();
      return this.left.has('k');
    }
  }`;
  expect(await check(text)).toMatchObject({ verified: ['Box.rightOrder'], messages: [failed] });
  const Box = evaluate(ts.transpile(text, { target: ts.ScriptTarget.ES2022 }), 'Box').Box as new () => {
    left: Map<string, bigint>;
    right: Map<string, bigint>;
    wrong(): Promise<boolean>;
    rightOrder(): Promise<boolean>;
  };
  for (const name of ['rightOrder', 'wrong'] as const) {
    const box = new Box();
    const pending = box[name]();
    box.right = box.left;
    expect(await pending).toBe(name === 'rightOrder');
  }
});

test('an old map entry can be read before a wait but cannot be assumed afterward', async () => {
  const text = `export class Box {
    table: Map<string, bigint> = new Map();
    /** @ensures result === old(this.table.has('k')) */
    async saved(): Promise<boolean> {
      const had = this.table.has('k');
      await null;
      return had;
    }
    /** @ensures result === old(this.table.has('k')) */
    async stale(): Promise<boolean> {
      await null;
      return this.table.has('k');
    }
  }`;
  expect(await check(text)).toMatchObject({ verified: ['Box.saved'], messages: [failed] });
  const Box = evaluate(ts.transpile(text, { target: ts.ScriptTarget.ES2022 }), 'Box').Box as new () => {
    table: Map<string, bigint>;
    saved(): Promise<boolean>;
    stale(): Promise<boolean>;
  };
  const box = new Box();
  box.table.set('k', 1n);
  const saved = box.saved();
  const stale = box.stale();
  box.table.delete('k');
  expect(await saved).toBe(true);
  expect(await stale).toBe(false);
});

test('the length of an array field can change during an await', async () => {
  const text = `export class Box {
    xs: number[] = [];
    /** @ensures result === old(this.xs.length) */
    async saved(): Promise<number> {
      const n = this.xs.length;
      await null;
      return n;
    }
    /** @ensures result === old(this.xs.length) */
    async stale(): Promise<number> {
      await null;
      return this.xs.length;
    }
  }`;
  expect(await check(text)).toMatchObject({ verified: ['Box.saved'], messages: [failed] });
  const Box = evaluate(ts.transpile(text, { target: ts.ScriptTarget.ES2022 }), 'Box').Box as new () => {
    xs: number[];
    saved(): Promise<number>;
    stale(): Promise<number>;
  };
  const box = new Box();
  const saved = box.saved();
  const stale = box.stale();
  box.xs.push(42);
  expect(await saved).toBe(0);
  expect(await stale).toBe(1);
});

// Such a method has run to its end when the call returns.
const store = (body: string) =>
  check(`interface Item { id: number; name: string }
/** @invariant this.count >= 0 */
export class Store {
  count = 0;
  ${body}
}`);

test.each([
  ['a field', 'this.count === old(this.count) + 1', '(item: Item): Promise<void> { this.count += 1; }'],
  ['a parameter', 'item.id === 3', '(item: Item): Promise<void> { item.id = 3; }'],
  ['an inline parameter', 'Object.is(result, item.id)', '(item: { id: number }): Promise<number> { return item.id; }'],
  ['no objects', 'result.length === 0', '(): Promise<Item[]> { return []; }'],
  ['a new object', 'result[0].id === 1', "(): Promise<Item[]> { return [{ id: 1, name: 'a' }]; }"],
  ['an array with a parameter', 'result.length === 1', '(item: Item): Promise<Item[]> { return [item]; }'],
  [
    'an array in one branch',
    'result.length === 1',
    '(b: boolean, item: Item): Promise<Item[]> { return b ? [item] : [item]; }',
  ],
])('an async method without await can state %s', async (_, claim, code) => {
  const text = (ensures: string) => `/** @requires this.count < 5 && Number.isInteger(this.count)
   * @ensures ${ensures} */
  async f${code}`;
  expect(await store(text(claim))).toMatchObject({ verified: ['Store.constructor', 'Store.f'], messages: [] });
  const wrong = await store(text(`!(${claim})`));
  expect(wrong.verified).not.toContain('Store.f');
  expect(wrong.messages).toEqual([failed]);
});

test.each([
  ['an await', 'this.count === 1', '(): Promise<void> { this.count = 1; await null; }', 'old(...)'],
  ['a returned call', 'result === this.count', '(): Promise<number> { return this.g(); }', 'old(...)'],
  [
    'a returned promise',
    'result === this.count',
    '(p: Promise<number>, b: boolean): Promise<number> { return b ? p : 1; }',
    'old(...)',
  ],
  ['an object parameter', 'true', '(item: Item): Promise<void> { await null; item.id = 1; }', 'item is unsupported'],
  [
    'the field of a parameter in the result',
    'Object.is(result[0].id, old(item.id))',
    '(item: Item): Promise<Item[]> { return [item]; }',
    'the contract can only use the length of the result',
  ],
  [
    'a parameter that can be null in the result',
    'result.length === 1',
    '(item: Item | null): Promise<Item[]> { return [item!]; }',
    'item can be null',
  ],
  [
    'a call beside the parameter in the result',
    'result.length === 2',
    "(item: Item): Promise<Item[]> { return [item, { id: Number(this.count.toFixed()), name: 'a' }]; }",
    'without a call beside it',
  ],
  [
    'objects of a parameter in the result',
    'result.length === 1',
    '(items: Item[]): Promise<Item[]> { const item = items[0]; return [item]; }',
    'cannot use other arrays of objects',
  ],
  [
    'for await',
    'this.count === 1',
    '(): Promise<void> { this.count = 1; for await (const x of [1, 2]) { } }',
    'for await is unsupported here',
  ],
  [
    'a nested async function',
    'this.count === 1',
    '(): Promise<void> { this.count = 1; const g = async () => { await null; this.count = 2; }; g(); }',
    'An async function inside a checked function is unsupported',
  ],
])('an async method with %s keeps the limits of a wait', async (_, claim, code, message) => {
  const { verified, messages } = await store(`/** @ensures true */
  async g(): Promise<number> { await null; return this.count; }
  /** @ensures ${claim} */
  async f${code}`);
  expect(verified).toEqual(['Store.constructor', 'Store.g']);
  expect(messages.join()).toContain(message);
});

test('the caller of an async method without await still forgets the fields', async () => {
  const { verified, messages } = await store(`/** @ensures this.count === 1 */
  async g(): Promise<void> { this.count = 1; }
  /** @ensures result === 1 */
  async f(): Promise<number> { await this.g(); return this.count; }`);
  expect({ verified, messages }).toEqual({ verified: ['Store.constructor', 'Store.g'], messages: [failed] });
});

test('a postcondition of an async method without await says nothing where it throws', async () => {
  const text = (last: string) => `/** @requires Number.isFinite(n)
   * @ensures this.count === n && n >= 0 */
  async set(n: number): Promise<void> { if (n < 0) throw new Error('no'); this.count = n; }
  /** @requires Number.isFinite(n)
   * @ensures result === 1 || result === ${last} */
  async f(n: number): Promise<number> { try { await this.set(n); return 1; } catch { return 2; } }`;
  const both = ['Store.constructor', 'Store.set', 'Store.f'];
  expect(await store(text('2'))).toMatchObject({ verified: both, messages: [] });
  expect(await store(text('1'))).toMatchObject({ verified: both.slice(0, 2), messages: [failed] });
});

test('an async method without await cannot break the invariant before it throws', async () => {
  const { verified, messages } = await store(`/** @ensures true */
  async f(b: boolean): Promise<void> { this.count = -1; if (b) throw new Error('no'); this.count = 0; }`);
  expect(verified).toEqual(['Store.constructor']);
  expect(messages).toEqual(['The class invariant of Store can be broken where this throws']);
});

test('a method returns an array with an object parameter', async () => {
  const text = (id: string) => `import type { uint8, int } from '@verifyscript/core';
interface Item { id: ${id} }
interface Small { id: uint8 }
export class Store {
  count = 0;
  /** @ensures result.length === 1 && Object.is(result[0].id, item.id) */
  one(item: Item): Small[] { return [item]; }
}`;
  expect(await check(text('uint8'))).toMatchObject({ verified: ['Store.one'], messages: [] });
  expect(await check(text('int'))).toMatchObject({ verified: [], messages: ['Type invariant failed: uint8'] });
});

test('a synchronous method can return a promise that schedules its resolver', async () => {
  const source = `/// <reference lib="dom" />
  export class Stream {
    closed = false
    /** @ensures true */
    sleep(ms: number): Promise<unknown> { return new Promise((resolve) => setTimeout(resolve, ms)) }
  }`;
  const result = await check(source);
  expect(result.messages).toEqual([]);
  expect(result.verified).toEqual(['Stream.sleep']);
  expect((await check(source.replace('ensures true', 'ensures false'))).messages[0]).toContain('ostcondition');
  for (const other of [
    source.replace('ensures true', 'ensures result === true'),
    source.replace('setTimeout(resolve, ms)', '(this.closed = true, setTimeout(resolve, ms))'),
    source.replace('ensures true', 'ensures result === undefined'),
    source.replace('ms: number', 'ms: number, setTimeout: any'),
  ])
    expect((await check(other)).verified).toEqual([]);
});
