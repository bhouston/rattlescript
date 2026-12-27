import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { afterAll, expect, test } from 'vitest';
import { compile, verify } from '../packages/core/src/verify.js';
import { runCases } from './record-cases.js';

// An array in a field of an object parameter, as in `order.items` (#598). In the repository, `zod` resolves.
const dir = resolve(mkdtempSync('array-fields-'));
afterAll(() => rmSync(dir, { recursive: true, force: true }));
let count = 0;
function save(source: string, ext = 'ts') {
  const path = join(dir, `case${count++}.${ext}`);
  writeFileSync(path, source);
  return path;
}
const load = (js: string) => import(/* @vite-ignore */ 'data:text/javascript,' + encodeURIComponent(js));
const messages = async (source: string) => {
  const report = await verify([save(source)]);
  expect(report.verified).not.toContain('f');
  return report.diagnostics.map((d) => d.message).join('\n');
};

const types = `interface Item { price: number }
interface Order { id: number; items: Item[]; tags: readonly string[] }
interface Box { order: Order }
`;

test('functions that read an array in a field verify and give these results in Node', async () => {
  const source = `import type { uint8 } from '@rattlescript/core';
${types}
/**
 * @requires order.items.length > 0
 * @ensures Object.is(result, order.items[0].price)
 */
export function first(order: Order): number { return order.items[0]!.price; }
/**
 * @requires box.order.items.length > 0
 * @ensures Object.is(result, box.order.items[box.order.items.length - 1].price)
 */
export function last(box: Box): number { return box.order.items.at(-1)!.price; }
/** @ensures result === order.items.some((x) => x.price > 3) */
export function visit(order: Order): boolean {
  for (const { price } of order.items) if (price > 3) return true;
  return false;
}
/**
 * @ensures result.length === order.items.length
 * @ensures result.every((x, i) => Object.is(x, order.items[i].price))
 */
export function prices(order: Order): number[] { return order.items.map((x) => x.price); }
/** @ensures result.every((x) => x.price > 3) */
export function dear(order: Order): Item[] { return order.items.filter((x) => x.price > 3); }
/** @ensures result === undefined ? order.items.every((x) => !(x.price > 3)) : result.price > 3 */
export function find(order: Order): Item | undefined { return order.items.find((x) => x.price > 3); }
/** @ensures result >= 0 || Number.isNaN(result) */
export function total(order: Order): number {
  return order.items.reduce(
    /** @invariant sum >= 0 || Number.isNaN(sum) */
    (sum, x) => sum + Math.abs(x.price),
    0,
  );
}
/** @ensures result === order.items.length + order.tags.length */
export function names(order: Order): number { const { items, tags } = order; return items.length + tags.length; }
/** @ensures result === items.length + names.length */
function counted({ items, tags: names }: Order): number { return items.length + names.length; }
/** @ensures result === order.items.length + order.tags.length */
export function pattern(order: Order): number { return counted(order); }
/** @ensures result === xs.length */
function size(xs: readonly Item[]): number { return xs.length; }
/** @ensures result === order.items.length */
function sizeOf(order: Order): number { return size(order.items); }
/** @ensures result === box.order.items.length + xs.length */
export function passed(box: Box, xs: Item[]): number {
  return sizeOf(box.order) + sizeOf({ id: 1, items: xs, tags: box.order.tags });
}
/** @ensures Object.is(result, order.id) */
function idOf(order: Order): number { return order.id; }
/** @ensures Object.is(result, id) */
export function unread(id: number): number { return idOf({ id, items: [], tags: [] }); }
/**
 * @requires o.bytes.length > 0
 * @ensures result <= 255
 */
export function byte(o: { readonly bytes: readonly uint8[] }): number { return o.bytes[0]!; }
/** @ensures result.length === order.tags.length */
export function tags(order: Order): readonly string[] { return order.tags; }
`;
  const { verified, diagnostics, outputs } = await compile([save(source)], { checkedExports: true });
  expect(diagnostics).toEqual([]);
  expect(verified).toHaveLength(17);
  const m = await load(outputs[0]!.javascript);
  const order = { id: 7, items: [{ price: 2 }, { price: NaN }, { price: -5 }, { price: 4 }], tags: ['a', 'b'] };
  expect(m.first(order)).toBe(2);
  expect(m.last({ order })).toBe(4);
  expect(m.visit(order)).toBe(true);
  expect(m.prices(order)).toEqual([2, NaN, -5, 4]);
  expect(m.dear(order)).toEqual([{ price: 4 }]);
  expect(m.find(order)).toBe(order.items[3]);
  expect(m.total(order)).toBeNaN();
  expect(m.names(order)).toBe(6);
  expect(m.pattern(order)).toBe(6);
  expect(m.passed({ order }, [{ price: 1 }])).toBe(5);
  expect(m.unread(3)).toBe(3);
  expect(m.byte({ bytes: [9] })).toBe(9);
  expect(m.tags(order)).toBe(order.tags);
}, 120_000);

const order = '{ id: 1, items: [{ price: 2 }, { price: 5 }], tags: ["a"] }';
test('wrong contracts have a counterexample and break in Node', async () => {
  await runCases(
    `import { ensures, requires, type int, type uint8 } from '@rattlescript/core';
${types.replaceAll('\n', ' ')} interface Two { items: Item[]; others: Item[] }
function len(order: Order): number { ensures((r: number) => r === order.items.length); return order.items.length; }
function top(o: { xs: readonly uint8[] }): number { requires(o.xs.length > 0); ensures((r: number) => r <= 255); return o.xs[0]!; }
`,
    [
      {
        name: 'rightLength',
        params: 'order: Order',
        result: 'number',
        ensures: 'r === order.items.length',
        body: 'return len(order);',
      },
      {
        name: 'wrongLength',
        params: 'order: Order',
        result: 'number',
        ensures: 'r === order.tags.length',
        body: 'return len(order);',
        breaks: `[${order}]`,
      },
      {
        // NaN is a price too.
        name: 'wrongNaN',
        params: 'order: Order',
        result: 'boolean',
        ensures: 'r',
        body: 'return order.items.every((x) => x.price === x.price);',
        breaks: '[{ id: 1, items: [{ price: NaN }], tags: [] }]',
      },
      {
        // One object is in both arrays, or both fields hold one array.
        name: 'wrongApart',
        params: 'o: Two',
        result: 'boolean',
        requires: 'o.items.length > 0 && o.others.length > 0',
        ensures: 'r',
        body: 'return o.items[0] !== o.others[0];',
        breaks: '(() => { const items = [{ price: 1 }]; return [{ items, others: items }]; })()',
      },
      {
        // Equal prices do not make one object.
        name: 'wrongSame',
        params: 'o: Two',
        result: 'boolean',
        requires: 'o.items.length > 0 && o.others.length > 0 && Object.is(o.items[0]!.price, o.others[0]!.price)',
        ensures: 'r',
        body: 'return o.items[0] === o.others[0];',
        breaks: '[{ items: [{ price: 1 }], others: [{ price: 1 }] }]',
      },
      {
        name: 'wrongIndex',
        params: 'order: Order',
        result: 'number',
        ensures: 'true',
        body: 'return order.items[0]!.price;',
        breaks: '[{ id: 1, items: [], tags: [] }]',
      },
      {
        // The range of the elements is an obligation of the call.
        name: 'wrongRange',
        params: 'o: { xs: readonly int[] }',
        result: 'number',
        requires: 'o.xs.length > 0',
        ensures: 'r <= 255',
        body: 'return top(o);',
        breaks: '[{ xs: [300] }]',
      },
    ],
  );
}, 60_000);

test.each([
  ['order.items.push({ price: 1 });', 'push is supported only on a local array'],
  ['const { items } = order; items.push({ price: 1 });', 'push is supported only on a local array'],
  ['order.items.length = 0;', 'An array in a field can be read only in a parameter'],
  ['order.items = [];', 'An array in a field can be read only in a parameter'],
  ['order.items[0] = { price: 1 };', 'Object parameter order.items[0] is changed here'],
  ['order.items[0]!.price = 1;', 'Object parameter order.items[0]!.price is changed here'],
  ['order.items.sort((a, b) => a.price - b.price);', 'Array method sort is unsupported'],
  ['order.items.reverse();', 'Array method reverse is unsupported'],
  ['const clear = () => { order.items.pop(); }; clear();', "Unknown or unsupported variable 'order'"],
  ['order.id = 1;', 'An array in a field can be read only in a parameter'],
  ['set(order.items[0]!);', 'An array in a field can be read only in a parameter'],
])('a function with the write %s is rejected', async (body, message) => {
  const found = await messages(`${types}
/** @ensures o.price === 1 */
export function set(o: Item): void { o.price = 1; }
/** @requires order.items.length === 1
 * @ensures result === 1 */
export function f(order: Order): number { ${body} return order.items.length; }`);
  expect(found).toContain(message);
});

test.each(['o.items.push({ price: 1 });', 'o.items.reverse();', 'o.items.length = 0;'])(
  'a trusted function cannot do %s',
  async (body) => {
    const found = await messages(`${types}
/** @trusted
 * @ensures result === 1 */
export function drain(o: Order): number { ${body} return 1; }
/** @requires order.items.length === 1
 * @ensures result === 1 */
export function f(order: Order): number { drain(order); return order.items.length; }`);
    expect(found).toContain('Cannot trust drain: it changes o.items');
  },
);

test.each([
  ['order: { items?: Item[] }', 'return order.items ? 1 : 2;', 'An array in a field that can be'],
  ['order: { items: Item[] | null }', 'return order.items ? 1 : 2;', 'An array in a field can be read only in a'],
  ['orders: Order[]', 'return orders[0]!.items.length;', 'An array in a field can be read only in a parameter'],
  ['box: { orders: Order[] }', 'return box.orders[0]!.items.length;', 'An array in a field can be read only in a'],
  ['order: Order | null', 'return order ? order.items.length : 0;', 'An array in a field can be read only in a'],
  [
    'm: { rows: number[][] }',
    'return m.rows.length;',
    'An array in a field needs elements that are scalars or objects of one plain type',
  ],
  ['m: { pair: [number, number] }', 'return m.pair[0];', 'An array in a field can be read only in a parameter'],
  [
    'a: Order, b: Order',
    'return a.items === b.items ? 1 : 2;',
    'Objects in an array are compared by identity, so they have no value here',
  ],
  [
    'order: Order',
    'return sizeOf({ id: 1, items: [], tags: order.tags });',
    'Expected the name of an array of objects',
  ],
])('with (%s), %s is rejected', async (params, body, message) => {
  const found = await messages(`${types}
/** @ensures result === order.items.length */
export function sizeOf(order: Order): number { return order.items.length; }
/** @ensures result >= 0 || Number.isNaN(result) || result < 0 */
export function f(${params}): number { ${body} }`);
  expect(found).not.toBe('');
  expect(found).toContain(message);
});

test('a function reads an array in a field of an instance', async () => {
  const source = (own: string) => `export class View { ${own} }
/** @ensures result === view.xs.length */
export function f(view: View): number { return view.xs.length; }`;
  expect(await verify([save(source('xs: number[] = [1];'))])).toMatchObject({ verified: ['f'], diagnostics: [] });
  expect(await messages(source('accessor xs: number[] = [1];'))).toContain('xs is an accessor');
  expect(await messages(source('xs!: number[];'))).toContain('Nothing checks that View sets xs');
});

test('a class method cannot read an element of such an array', async () => {
  const report = await verify([
    save(`${types}
export class Shop {
  count = 0;
  /**
   * @requires order.items.length > 0
   * @ensures Object.is(result, order.items[0].price)
   */
  first(order: Order): number { return order.items[0]!.price; }
}`),
  ]);
  expect(report.verified).toEqual([]);
  expect(report.diagnostics).toMatchObject([{ message: 'Unsupported type of the field items' }]);
});

// The result is the array that `push` changes, so its length is 2 in Node.
test.each([
  ['an interface', `${types}type T = { items: Item[] };`],
  [
    'a Zod type',
    `import { z } from 'zod';
const S = z.object({ items: z.array(z.object({ price: z.number() })) });
type T = z.infer<typeof S>;
type Item = T['items'][number];`,
  ],
])('a local array that changes cannot reach a result through a field of %s', async (_, head) => {
  const found = await messages(`${head}
/** @ensures result.length === o.items.length */
export function get(o: T): readonly { price: number }[] { return o.items; }
/** @ensures result === 1 */
export function f(): number {
  const xs: { price: number }[] = [];
  xs.push({ price: 1 });
  const ys = get({ items: xs });
  xs.push({ price: 2 });
  return ys.length;
}`);
  expect(found).toContain('A mutable local array cannot be passed to a function that returns an array');
});

test('a checked export checks each element of the array', async () => {
  const { outputs, diagnostics } = await compile(
    [
      save(`${types}
/**
 * @requires order.items.length > 0
 * @ensures Object.is(result, order.items[0].price)
 */
export function first(order: Order): number { return order.items[0]!.price; }`),
    ],
    { checkedExports: true },
  );
  expect(diagnostics).toEqual([]);
  const { first } = await load(outputs[0]!.javascript);
  expect(first({ id: 1, items: [{ price: 2 }], tags: [] })).toBe(2);
  const getter = {
    get price() {
      return 1;
    },
  };
  for (const items of [[], null, {}, [{ price: '2' }], [getter], Array(1)])
    expect(() => first({ id: 1, items, tags: [] })).toThrow();
});

test('JavaScript with a typedef verifies with --isolated', async () => {
  const source = (post: string) => `/** @typedef {{ price: number }} Item */
/** @typedef {{ id: number, items: Item[] }} Order */
/**
 * @param {Order} order
 * @returns {number}
 * @requires order.items.length > 0
 * @ensures ${post}
 */
export function first(order) { return order.items[0].price; }`;
  const right = await verify([save(source('Object.is(result, order.items[0].price)'), 'js')], { isolated: true });
  expect(right.diagnostics).toEqual([]);
  expect(right.verified).toEqual(['first']);
  // NaN breaks it.
  const wrong = await verify([save(source('result === order.items[0].price'), 'js')], { isolated: true });
  expect(wrong.verified).toEqual([]);
  expect(wrong.diagnostics[0]).toHaveProperty('counterexample');
});
