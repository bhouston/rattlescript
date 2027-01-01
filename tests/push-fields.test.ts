import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, expect, test } from 'vitest';
import { verify } from '../packages/core/src/verify.js';

const dir = mkdtempSync(join(tmpdir(), 'verifyscript-push-fields-'));
afterAll(() => rmSync(dir, { recursive: true, force: true }));
let id = 0;
async function run(source: string) {
  const file = join(dir, `case${++id}.ts`);
  writeFileSync(file, source);
  const { verified, diagnostics } = await verify([file]);
  return { ok: verified.includes('Best.f'), messages: diagnostics.map(({ message }) => message) };
}
const check = (method: string) =>
  run(`import type { int } from '@verifyscript/core';
interface Item { id: number; score: number }
interface Extra { id: number; name?: string; max: number | null }
export class Best {
  items: Item[] = [];
  extras: Extra[] = [];
  scores: Array<number> = [];
  others: Array<number> = [];
  plain: number[] = [];
  names: string[] = [];
  add(v: number): void { if (this.scores.length < 99) this.scores.push(v); }
  /** @ensures this.scores.length === 0 */
  reset(): number { this.scores = []; return 1; }
  ${method}
}`);
const proved = { ok: true, messages: [] };
const refuted = { ok: false, messages: ['Postcondition failed'] };
const grows = (field: string, by: number) => `this.${field}.length === old(this.${field}.length) + ${by}`;

test.each([
  ['a number', 'scores', 1, 'v: number', 'this.scores.push(v);'],
  ['a string', 'names', 1, 'v: string', 'this.names.push(v);'],
  ['an object', 'items', 1, 'item: Item', 'this.items.push(item);'],
  ['two elements', 'items', 2, 'id: number, item: Item', 'this.items.push({ id, score: 1 }, item);'],
  ['an object with empty fields', 'extras', 1, 'id: number', 'this.extras.push({ id, name: undefined, max: null });'],
  ['no element', 'scores', 0, '', 'this.scores.push();'],
  ['one of two', 'names', 1, 'b: boolean', "if (b) this.names.push('a'); else this.names.push('b');"],
  ['a new array', 'scores', 1, '', 'const n = this.scores.length; this.scores.push(n);'],
])('push adds %s', async (_, field, by, params, body) => {
  const text = (count: number) => `/** @requires this.${field}.length < 1000
   * @ensures ${grows(field, count)} */
  f(${params}): void { ${body} }`;
  expect(await check(text(by))).toEqual(proved);
  expect(await check(text(by + 1))).toEqual(refuted);
});

test('two fields can hold one array', async () => {
  const text = (apart: string) => `/** @requires this.scores.length < 9 ${apart}
   * @ensures ${grows('others', 0)} */
  f(): void { this.scores.push(1); }`;
  expect(await check(text(''))).toEqual(refuted);
  expect(await check(text('&& this.scores !== this.others'))).toEqual(proved);
});

test('push keeps the class invariant and the limit of a length', async () => {
  const text = (limit: number) =>
    run(`/** @invariant this.few.length <= 3 */
export class Best {
  few: Array<number>;
  constructor() { this.few = []; }
  /** @requires this.few.length < ${limit}
   * @ensures this.few.length > 0 */
  f(): void { this.few.push(1); }
}`);
  expect(await text(3)).toEqual(proved);
  expect(await text(4)).toEqual({ ok: false, messages: ['Precondition failed calling Best invariant at exit'] });
  expect(await check(`/** @ensures ${grows('names', 1)} */ f(): void { this.names.push('a'); }`)).toEqual({
    ok: false,
    messages: ['Type invariant failed: uint32'],
  });
});

test('push changes the array that the field had before the arguments', async () => {
  const text = (length: number) => `/** @requires this.scores.length < 9
   * @ensures this.scores.length === ${length} */
  f(): void { this.scores.push(this.reset()); }`;
  expect(await check(text(0))).toEqual(proved);
  expect(await check(text(1))).toEqual(refuted);
  class Best {
    scores = [5];
    reset() {
      this.scores = [];
      return 1;
    }
  }
  const best = new Best();
  best.scores.push(best.reset());
  expect(best.scores).toEqual([]);
});

test.each([
  ['the result', 'f(): number { return this.scores.push(1); }', 'as a statement'],
  ['a spread', 'f(): void { this.scores.push(...[1, 2]); }', 'as a statement'],
  ['another method', 'f(): void { this.scores.shift(); }', 'as a statement'],
  ['a conditional pop', 'f(b: boolean): boolean { return b && this.names.pop() === "x"; }', 'as a statement'],
  ['unchecked empty pop', 'f(): number { return this.scores.pop()!; }', 'undefined'],
  ['a read-only array', 'f(xs: readonly number[]): void { this.scores.push(1); }', 'with a readonly array'],
  [
    'an unknown new element',
    'f(item: Item): number { this.items.push(item); return this.others[0]!; }',
    'is read here',
  ],
  ['a search', 'f(): void { if (!this.scores.includes(1)) this.scores.push(1); }', ''],
])('push is refused with %s', async (_, method, message) => {
  const { ok, messages } = await check(`/** @requires this.scores.length < 9 && this.others.length === 1
   * @ensures this.scores.length >= 0 */
  ${method}`);
  expect(ok).toBe(false);
  expect(messages).toEqual([expect.stringContaining(message)]);
  expect(messages[0]).not.toContain('failed');
});

test.each([
  ['a number', 'v: number', 'this.scores.push(v);', 'Object.is(this.scores[this.scores.length - 1], v)'],
  ['a string', 's: string', 'this.names.push(s);', 'this.names[this.names.length - 1] === s'],
  ['a type with []', 'v: number', 'this.plain.push(v);', 'Object.is(this.plain[this.plain.length - 1], v)'],
  ['the first of two', 'v: number', 'this.scores.push(v, 1);', 'Object.is(this.scores[this.scores.length - 2], v)'],
  ['another method', 'v: number', 'this.add(v);', 'Object.is(this.scores[this.scores.length - 1], v)'],
  ['a shorter array', 'v: number', 'this.plain.length = 0; this.plain.push(v);', 'Object.is(this.plain[0], v)'],
  ['a local', 'v: number', 'const all = this.plain; all.push(v);', 'Object.is(this.plain[this.plain.length - 1], v)'],
  [
    'the other elements',
    'v: number, i: int',
    'if (i >= 0 && i < this.scores.length) this.scores.push(v);',
    '!(i >= 0 && i < old(this.scores.length)) || Object.is(this.scores[i], old(this.scores[i]))',
  ],
])('the elements after push are known: %s', async (_, params, body, post) => {
  const text = (
    claim: string,
  ) => `/** @requires this.scores.length < 9 && this.names.length < 9 && this.plain.length < 9
   * @ensures ${claim} */
  f(${params}): void { ${body} }`;
  expect(await check(text(post))).toEqual(proved);
  expect(await check(text(`!(${post})`))).toEqual(refuted);
});

test.each([
  ['NaN', 'v: number', 'this.plain.push(v);', 'this.plain[this.plain.length - 1] === v', 'Postcondition failed'],
  ['-0', '', 'this.plain.push(-0);', 'Object.is(this.plain[this.plain.length - 1], 0)', 'Postcondition failed'],
  [
    'an array that two fields hold',
    'v: number',
    'this.scores.push(v); this.others.push(1);',
    'Object.is(this.scores[this.scores.length - 1], v)',
    'Postcondition failed',
  ],
  ['no such element', 'v: number', 'this.plain.push(v);', 'this.plain[this.plain.length] === 1', 'Array index out'],
  ['a loop', '', 'for (let i = 0; i < 2; i++) this.plain.push(i);', 'this.plain[0] === 1', 'Postcondition failed'],
])('a claim about an element fails: %s', async (_, params, body, post, message) => {
  const { ok, messages } = await check(`/** @requires this.scores.length < 9 && this.others.length < 9
   * @requires this.plain.length < 9
   * @ensures ${post} */
  f(${params}): void { ${body} }`);
  expect(ok).toBe(false);
  expect(messages).toEqual([expect.stringContaining(message)]);
});

test.each([
  ['a field', 'v: uint8', '{ id: v, level: null, box: { deep: 1 } }', '{ id: 300, level: null, box: { deep: 1 } }'],
  ['a name', 'id: uint8, big: number', '{ id, level: 1, box: { deep: 1 } }', '{ id: big, level: 1, box: { deep: 1 } }'],
  ['null', 'v: uint8', '{ id: 1, level: v, box: { deep: 1 } }', '{ id: 1, level: 256, box: { deep: 1 } }'],
  ['an inner object', 'v: uint8', '{ id: 1, level: 1, box: { deep: v } }', '{ id: 1, level: 1, box: { deep: -1 } }'],
  ['an object', 'cell: Cell, loose: Loose', 'cell', 'loose'],
  ['an inner object of a type', 'box: Box, wide: Wide', '{ id: 1, level: 1, box }', '{ id: 1, level: 1, box: wide }'],
])('push keeps the declared range: %s', async (_, params, good, bad) => {
  const text = (value: string) =>
    run(`import type { uint8 } from '@verifyscript/core';
interface Box { deep: uint8 }
interface Wide { deep: number }
interface Cell { id: uint8; level: uint8 | null; box: Box }
interface Loose { id: uint8; level: uint8 | null; box: Wide }
export class Best {
  cells: Cell[] = [];
  /** @requires this.cells.length < 9 */
  f(${params}): void { this.cells.push(${value}); }
}`);
  expect(await text(good)).toEqual(proved);
  const { ok, messages } = await text(bad);
  expect(ok).toBe(false);
  expect(messages).toEqual([expect.stringMatching(/uint8|safe integer/)]);
});

test('push adds an object without an optional field (#1981)', async () => {
  const add = (body: string, claim = grows('items', 1), id = 'id?: uint8') =>
    run(`import type { uint8 } from '@verifyscript/core';
interface Item { ${id}; score: number }
interface Scored { score: number }
export class Best {
  items: Item[] = [];
  /** @requires this.items.length < 9
   * @ensures ${claim} */
  f(scored: Scored): void { ${body} }
}`);
  const without = 'this.items.push({ score: 1 });';
  expect(await add(without)).toEqual(proved);
  expect(await add(without, grows('items', 2))).toEqual(refuted);
  // The missing field is no number, and a field that is there is still checked.
  const last = 'this.items[old(this.items.length)].id';
  for (const id of ['id?: uint8', 'id?: number'])
    for (const claim of [`${last} === 0`, `typeof ${last} === 'number'`])
      expect((await add(without, claim, id)).ok).toBe(false);
  expect((await add('this.items.push({ score: 1, id: 300 });')).ok).toBe(false);
  expect((await add(without, undefined, 'id: uint8')).ok).toBe(false);
  // Such an object can have an id of any type, which its own type does not show.
  for (const body of ['this.items.push(scored);', 'this.items.push({ ...scored });'])
    expect((await add(body)).ok).toBe(false);
});

test.each([
  ['a number', 'this.scores.pop();', 'this.scores.length === old(this.scores.length) - 1'],
  ['an object', 'this.items.pop(); this.items.pop();', 'this.items.length === old(this.items.length) - 2'],
  ['a local', 'const all = this.names; all.pop();', 'this.names.length === old(this.names.length) - 1'],
  ['nothing', 'this.plain.length = 0; this.plain.pop();', 'this.plain.length === 0'],
  ['a new element', 'this.plain.push(1); this.plain.pop();', 'this.plain.length === old(this.plain.length)'],
  ['and keeps the others', 'this.scores.pop();', 'Object.is(this.scores[0], old(this.scores[0]))'],
  [
    'before a push',
    'this.scores.pop(); this.scores.push(7);',
    'this.scores.length === old(this.scores.length) && this.scores[this.scores.length - 1] === 7',
  ],
])('pop removes %s', async (_, body, post) => {
  const text = (claim: string) => `/** @requires this.scores.length > 1 && this.scores.length < 9
   * @requires this.items.length > 1 && this.names.length > 1 && this.plain.length > 1 && this.plain.length < 9
   * @ensures ${claim} */
  f(): void { ${body} }`;
  expect(await check(text(post))).toEqual(proved);
  expect(await check(text(`!(${post})`))).toEqual(refuted);
});

test.each([
  ['an empty array', 'true', 'this.scores.pop();', 'this.scores.length === old(this.scores.length) - 1'],
  [
    'an array that two fields hold',
    'this.scores.length > 1',
    'this.scores.pop(); this.others.pop();',
    'this.scores.length === old(this.scores.length) - 1',
  ],
])('pop with %s', async (_, pre, body, post) => {
  expect(await check(`/** @requires ${pre}\n * @ensures ${post} */ f(): void { ${body} }`)).toEqual(refuted);
});

test('pop removes the element and keeps the class invariant', async () => {
  const gone = `/** @requires this.scores.length > 1
   * @ensures Object.is(this.scores[old(this.scores.length) - 1], 1) */ f(): void { this.scores.pop(); }`;
  expect(await check(gone)).toEqual({ ok: false, messages: ['Array index out of bounds'] });
  const text = (least: number) =>
    run(`/** @invariant this.few.length <= 3 && this.few.length >= 0 && (this.full ? this.few.length === 3 : true) */
export class Best {
  few: Array<number>;
  full: boolean;
  constructor() { this.few = []; this.full = false; }
  /** @requires ${least ? '!this.full' : 'true'}
   * @ensures this.few.length <= 3 */
  f(): void { this.few.pop(); }
}`);
  expect(await text(1)).toEqual(proved);
  expect(await text(0)).toEqual({ ok: false, messages: ['Precondition failed calling Best invariant at exit'] });
});

test('a field can be set to an object without an optional field (#1990)', async () => {
  const read = (
    store: string,
    claim = 'Object.is(result, this.item.score)',
    id = 'id?: number',
    initial = '{ score: 1 }',
  ) =>
    run(`interface Item { ${id}; score: number }
interface Scored { score: number }
export class Best {
  item: Item = ${initial};
  set(scored: Scored): void { ${store} }
  /** @ensures ${claim} */
  f(): number { return this.item.score; }
}`);
  expect(await read('')).toEqual(proved);
  expect(await read('this.item = { score: 2 };')).toEqual(proved);
  expect(await read('', 'result === 1')).toEqual(refuted);
  expect((await read('', undefined, 'id: number')).messages[0]).toContain("Property 'id' is missing");
  expect((await read('this.item = { score: 2, id: "a" } as never;', undefined)).ok).toBe(false);
  for (const store of ['this.item = scored;', 'this.item = { ...scored };'])
    expect(await read(store)).toEqual({ ok: false, messages: [expect.stringContaining("Property 'id' is missing")] });
});

test('a member of an object can leave out an optional field of its type (#2169)', async () => {
  const read = (tree: string, claim = "typeof this.t.v === 'number'", id = 'a?: number', more = '') =>
    run(`type Deep = { ${id} };
type B = { ${id}; c?: Deep };
type Tree = { v: number; b: B; list?: B[] };
export class Best {
  t: Tree = ${tree};
  ${more}
  /** @ensures result === true */
  f(): boolean { return ${claim}; }
}`);
  for (const tree of ['{ v: 1, b: {} }', '{ v: 1, b: { c: {} } }', '{ v: 1, b: { a: 2 }, list: [{}] }'])
    expect(await read(tree)).toEqual(proved);
  expect(await read('{ v: 1, b: {} }', undefined, undefined, 'set(): void { this.t = { v: 2, b: {} }; }')).toEqual(
    proved,
  );
  expect((await read('{ v: 1, b: {} }', "typeof this.t.b.a === 'number'")).ok).toBe(false);
  expect((await read('{ v: 1, b: {} }', undefined, 'a: number')).messages[0]).toContain("Property 'a' is missing");
  expect((await read("{ v: 1, b: { a: 'x' } }")).ok).toBe(false);
  // Another object can have the field with any value, which its type does not show.
  const set = 'set(b: { c?: Deep }): void { this.t = { v: 2, b }; }';
  expect((await read('{ v: 1, b: {} }', undefined, undefined, set)).ok).toBe(false);
});

test('a tuple literal adds one entry to a generic class field', async () => {
  const push = (claim: string, limit = 'this.#routes.length < 4294967295') =>
    run(`
export class Best<T> {
  #routes: [string, string, T][] = [];
  /** @requires ${limit}
   * @ensures ${claim} */
  f(method: string, path: string, handler: T): void {
    this.#routes.push([method, path, handler]);
  }
}`);
  expect(await push(grows('#routes', 1))).toEqual(proved);
  expect(await push(grows('#routes', 2))).toEqual(refuted);
  expect((await push('true', 'true')).messages).toEqual(['Type invariant failed: uint32']);
});

test('tuple literals check numeric ranges before push', async () => {
  const push = (value: string) =>
    run(`import type { uint8 } from '@verifyscript/core';
export class Best {
  items: [string, uint8][];
  /** @ensures this.items.length === 0 */
  constructor() { this.items = []; }
  /** @requires this.items.length < 9
   * @ensures this.items.length > 0 */
  f(): void { this.items.push(['a', ${value}]); }
}`);
  expect(await push('255')).toEqual(proved);
  expect((await push('256')).messages).toEqual([expect.stringMatching(/uint8/)]);
});

test('tuple push refuses named slots', async () => {
  const result = await run(`export class Best {
    items: [a:string, b:string][] = [];
    /** @requires this.items.length < 9
     * @ensures this.items.length > 0 */
    f(): void { this.items.push(['a','b']); }
  }`);
  expect(result.messages).toEqual([expect.stringContaining('dense tuple')]);
});
