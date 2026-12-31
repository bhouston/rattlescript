import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { afterAll, expect, test } from 'vitest';
import { compile, verify } from '../packages/core/src/verify.js';
import { expectProofPair } from './proof-pair.js';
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

test('an object writer leaves an array of records untouched', async () => {
  await expectProofPair({
    source: `type Item = { id: string; width: number }
type Diagram = { items: Item[]; width: number }
/** @ensures target: diagram.width === 0 */
export function subject(diagram: Diagram): void {
  diagram.width = 0
}`,
    property: 'diagram.width === 0',
    replacement: 'diagram.width !== 0',
    witness: {},
  });
});

test.each(['diagram.items = [];', 'diagram.width = diagram.items.length;'])(
  'an array of records stays inaccessible to the writer: %s',
  async (body) => {
    const found = await messages(`type Diagram = { items: {id: string}[]; width: number };
/** @ensures true */
export function f(diagram: Diagram): void { diagram.width = 0; ${body} }`);
    expect(found).toContain('Leave the array of records untouched');
  },
);

test('an empty array of records can also be a scalar array parameter', async () => {
  const found = await messages(`type Diagram = { items: {id: string}[]; width: number };
/** @ensures true */
export function f(diagram: Diagram, xs: number[]): void { diagram.width = 0; xs.push(1); }`);
  expect(found).toContain('could alias a scalar array');
});

const types = `interface Item { price: number }
interface Order { id: number; items: Item[]; tags: readonly string[] }
interface Box { order: Order }
`;

test('functions that read an array in a field verify and give these results in Node', async () => {
  const source = `import type { uint8 } from '@verifyscript/core';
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
    `import { ensures, requires, type int, type uint8 } from '@verifyscript/core';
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
  ['order.items.length = 0;', 'Use a required array field with scalar elements'],
  ['order.items = [];', 'Use a required array field with scalar elements'],
  ['order.items[0] = { price: 1 };', 'Object parameter order.items[0] is changed here'],
  ['order.items[0]!.price = 1;', 'Object parameter order.items[0]!.price is changed here'],
  ['order.items.sort((a, b) => a.price - b.price);', 'Array method sort is unsupported'],
  ['order.items.reverse();', 'Array method reverse is unsupported'],
  ['const clear = () => { order.items.pop(); }; clear();', "Unknown or unsupported variable 'order'"],
  ['order.id = 1;', 'Use a required array field with scalar elements'],
  ['set(order.items[0]!);', 'Use a required array field with scalar elements'],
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
  [
    'box: { orders: Order[] }',
    'return box.orders[0]!.items.length;',
    'only if the outer array is a parameter of a function',
  ],
  [
    'm: { rows: number[][] }',
    'return m.rows.length;',
    'An array in a field needs elements that are scalars or objects of one plain type',
  ],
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

// The type argument says what the elements are.
const pages = `interface Item { price: number } interface Small { n: uint8 } interface Page<T> { rows: T[]; total: number } interface Sub extends Page<Item> { extra: number } interface Data<T> { data: T } interface Def<T = Item> { rows: readonly T[] }
function len(page: Page<Item>): number { ensures((r: number) => r === page.rows.length); return page.rows.length; }
function bit(page: Page<0 | 1>): number { requires(page.rows.length > 0); ensures((r: number) => r <= 1); return page.rows[0]!; }
`;
test('an array whose elements have the type of a type argument', async () => {
  const some = 'page.rows.length > 0';
  const first = (name: string, type: string) => ({
    name,
    params: `page: ${type}`,
    result: 'number',
    requires: some,
    ensures: 'Object.is(r, page.rows[0]!.price)',
    body: 'return page.rows[0]!.price;',
  });
  await runCases(`import { ensures, requires, type uint8 } from '@verifyscript/core';\n${pages}`, [
    first('rightFirst', 'Page<Item>'),
    first('rightSub', 'Sub'),
    first('rightDefault', 'Def'),
    first('rightReadonly', 'Readonly<Page<Item>>'),
    first('rightPick', "Pick<Page<Item>, 'rows'>"),
    {
      name: 'rightMap',
      params: 'page: Page<Item>',
      result: 'number[]',
      ensures: 'r.length === page.rows.length && r.every((x, i) => Object.is(x, page.rows[i]!.price))',
      body: 'return page.rows.map((x) => x.price);',
    },
    {
      name: 'rightSmall',
      params: 'page: Page<Small>, other: Page<{ n: number }>',
      result: 'number',
      requires: some,
      ensures: 'r <= 255',
      body: 'return page.rows[0]!.n;',
    },
    {
      // The fields of one type argument are not those of another.
      name: 'wrongOther',
      params: 'other: Page<Small>, page: Page<{ n: number }>',
      result: 'number',
      requires: some,
      ensures: 'r <= 255',
      body: 'return page.rows[0]!.n;',
      breaks: '[{ rows: [], total: 0 }, { rows: [{ n: 300 }], total: 1 }]',
    },
    {
      name: 'rightCall',
      params: 'xs: Item[]',
      result: 'number',
      ensures: 'r === xs.length',
      body: 'return len({ rows: xs, total: 1 });',
    },
    {
      name: 'wrongData',
      params: 'o: Data<Item[]>',
      result: 'boolean',
      requires: 'o.data.length > 0',
      ensures: 'r',
      body: 'return o.data[0]!.price === o.data[0]!.price;',
      breaks: '[{ data: [{ price: NaN }] }]',
    },
    {
      name: 'wrongBit',
      params: 'page: Page<0 | 1 | 2>',
      result: 'number',
      requires: some,
      ensures: 'r <= 1',
      body: 'return page.rows[0]!;',
      breaks: '[{ rows: [2], total: 1 }]',
    },
    {
      name: 'wrongFalse',
      params: 'page: Page<Item>',
      result: 'number',
      requires: some,
      ensures: 'false',
      body: 'return len(page);',
      breaks: '[{ rows: [{ price: 1 }], total: 1 }]',
    },
    {
      // Two pages can hold one array.
      name: 'wrongApart',
      params: 'a: Page<Item>, b: Page<Item>',
      result: 'boolean',
      requires: 'a.rows.length > 0 && b.rows.length > 0',
      ensures: 'r',
      body: 'return a.rows[0] !== b.rows[0];',
      breaks: '(() => { const page = { rows: [{ price: 1 }], total: 1 }; return [page, page]; })()',
    },
  ]);
}, 60_000);

const plainElements = 'An array in a field needs elements that are scalars or objects of one plain type';
test.each([
  [
    '(page: Page<uint8>)',
    'return page.rows.length;',
    'A numeric type such as uint8 or int is unsupported as a type arg',
  ],
  ['(page: Page<Item | null>)', 'return page.rows.length;', plainElements],
  ['(page: Page<number[]>)', 'return page.rows.length;', plainElements],
  ['(page: Page<any>)', 'return page.rows.length;', plainElements],
  ['<T>(page: Page<T>)', 'return page.rows.length;', plainElements],
  ['(page: Page<any>)', 'return bit(page);', 'The type of the argument needs an array rows of a supported type'],
  ['(page: Page<number>)', 'return bit({ rows: [], total: 1 });', 'Expected the name of a float64[] array'],
])('with a type argument in %s, %s is rejected', async (params, body, message) => {
  const found = await messages(`import { ensures, requires, type uint8 } from '@verifyscript/core';
${pages}
export function f${params}: number { ensures((r: number) => r >= 0); ${body} }`);
  expect(found).toContain(message);
});

test('a @template typedef gives the elements with --isolated', async () => {
  const source = (post: string) => `/** @typedef {{ price: number }} Item */
/**
 * @template T
 * @typedef {{ rows: T[], total: number }} Page
 */
/**
 * @param {Page<Item>} page
 * @returns {number}
 * @requires page.rows.length > 0
 * @ensures ${post}
 */
export function first(page) { return page.rows[0].price; }`;
  const right = await verify([save(source('Object.is(result, page.rows[0].price)'), 'js')], { isolated: true });
  expect(right.diagnostics).toEqual([]);
  expect(right.verified).toEqual(['first']);
  const wrong = await verify([save(source('result === page.rows[0].price'), 'js')], { isolated: true });
  expect(wrong.verified).toEqual([]);
  expect(wrong.diagnostics[0]).toHaveProperty('counterexample');
});

const missing = `interface Item { price: number } interface Bag { items?: Item[]; tags: string[] | null } interface Both { items?: Item[] | null } interface Full { items: Item[]; tags: string[] }
function size(bag: Bag): number { ensures((r: number) => r === (bag.items ? bag.items.length : -1)); return bag.items ? bag.items.length : -1; }
function kind(o: Both): number { ensures((r: number) => r === (o.items === null ? 1 : o.items === undefined ? 2 : 3)); return o.items === null ? 1 : o.items === undefined ? 2 : 3; }
`;
test('an array in a field that can be null or undefined', async () => {
  const right = (name: string, params: string, body: string, ensures: string) => ({
    name,
    params,
    result: 'number',
    ensures,
    body,
  });
  const wrong = (name: string, params: string, body: string, breaks: string, ensures = 'true') => ({
    ...right(name, params, body, ensures),
    breaks,
  });
  const length = 'r === (bag.items?.length ?? 0)';
  await runCases(`import { ensures } from '@verifyscript/core';\n${missing}`, [
    right('rightTest', 'bag: Bag', 'if (!bag.items) return 0; return bag.items.length;', length),
    right('rightChain', 'bag: Bag', 'return bag.items?.length ?? 0;', length),
    right('rightChoice', 'bag: Bag', 'return (bag.items ?? []).length;', length),
    right('rightAlias', 'bag: Bag', 'const { items } = bag; return items ? items.length : 0;', length),
    right('rightPattern', '{ tags }: Bag', 'return tags === null ? 0 : tags.length;', 'r === (tags?.length ?? 0)'),
    right(
      'rightLoop',
      'bag: Bag',
      'if (bag.items) for (const x of bag.items) if (x.price > 3) return 1; return 0;',
      '(r === 1) === (bag.items?.some((x) => x.price > 3) ?? false)',
    ),
    right('rightCall', 'bag: Bag', 'return size(bag);', 'r === (bag.items?.length ?? -1)'),
    right('rightFull', 'bag: Full', 'return size(bag);', 'r === bag.items.length'),
    right('rightNone', '', 'return size({ tags: null });', 'r === -1'),
    right('rightNull', '', 'return kind({ items: null }) + kind({});', 'r === 3'),
    // An index signature gives undefined for a key that is absent.
    right('rightKey', 'o: Record<string, number[]>', 'return o.a?.length ?? 0;', 'r === (o.a?.length ?? 0)'),
    wrong('wrongKey', 'o: Record<string, number[]>', 'return o.a!.length;', '[{}]'),
    wrong('wrongRead', 'bag: Bag', 'return bag.items!.length;', '[{ tags: null }]'),
    wrong('wrongTags', 'bag: Bag', 'const tags = bag.tags; return tags!.length;', '[{ tags: null }]'),
    wrong('wrongOther', 'a: Bag, b: Bag', 'return a.items ? b.items!.length : 0;', '[{ items: [], tags: [] }, {}]'),
    wrong(
      'wrongLater',
      'bag: Bag',
      'if (bag.items) { const n = bag.items.length; } return bag.items!.length;',
      '[{ tags: null }]',
    ),
    wrong('wrongEmpty', 'bag: Bag', 'return bag.items ? bag.items.length : 1;', '[{ items: [], tags: [] }]', 'r > 0'),
    // null is not undefined.
    wrong('wrongNull', 'o: Both', 'return o.items === null ? 1 : 2;', '[{}]', '(r === 1) === (o.items == null)'),
    wrong('wrongNone', 'o: Both', 'return kind({});', '[{}]', 'r === 1'),
    wrong('wrongFalse', 'bag: Bag', 'return size(bag);', '[{ tags: null }]', 'false'),
  ]);
}, 60_000);

test('other code can remove an array while an async function waits', async () => {
  const { verified, diagnostics } = await verify([
    save(`${missing.split('\n')[0]}
/** @ensures true */
async function wait(): Promise<void> {}
/** @ensures result >= -1 */
export async function before(bag: Bag): Promise<number> { if (!bag.items) return -1; const n = bag.items.length; await wait(); return n; }
/** @ensures result >= -1 */
export async function after(bag: Bag): Promise<number> { if (!bag.items) return -1; await wait(); return bag.items.length; }`),
  ]);
  expect(verified).toEqual(['wait', 'before']);
  expect(diagnostics.map((d) => d.message)).toEqual(['bag.items can be undefined']);
});

test('a checked export accepts a missing array only where the type has one', async () => {
  const { outputs, diagnostics } = await compile(
    [
      save(`${missing.split('\n')[0]}
/** @ensures result === (bag.items ? bag.items.length : -1) + (bag.tags ? bag.tags.length : -1) */
export function both(bag: Bag): number {
  return (bag.items ? bag.items.length : -1) + (bag.tags ? bag.tags.length : -1);
}`),
    ],
    { checkedExports: true },
  );
  expect(diagnostics).toEqual([]);
  const { both } = await load(outputs[0]!.javascript);
  expect(both({ tags: null })).toBe(-2);
  expect(both({ items: undefined, tags: ['a'] })).toBe(0);
  expect(both({ items: [{ price: 1 }], tags: [] })).toBe(1);
  for (const bag of [{}, { tags: undefined }, { items: null, tags: [] }, { items: [null], tags: [] }, { tags: [1] }])
    expect(() => both(bag)).toThrow('invalid argument');
});

test.each([
  ['bag: { items: Item[] | string[] }', 'return bag.items.length;', 'Record fields must be number'],
  ['box: { bag?: Bag }', 'return box.bag?.items?.length ?? 0;', 'An array in a field can be read only in a parameter'],
  ['bag: { tags: null; price: number }', 'return size(bag);', 'does not declare items as a plain field'],
  [
    'bag: Bag',
    'if (!bag.items) bag.items = []; return bag.items.length;',
    'Use a required array field with scalar elements',
  ],
])('an array that can be missing: with (%s), %s is rejected', async (params, body, message) => {
  const found = await messages(`import { ensures } from '@verifyscript/core';
${missing}
export function f(${params}): number { ensures((r: number) => r >= -1); ${body} }`);
  expect(found).toContain(message);
});

const orders = `interface Item { price: number } interface Order { id: number; items: Item[] } interface Loose { items?: string[] | null }
function first(o: readonly Order[]): number { requires(o.length > 0); ensures((r: number) => r === o[0]!.items.length); return o[0]!.items.length; }
`;
test('the length of an array inside an element', async () => {
  const one = '[[{ id: 1, items: [{ price: 1 }] }]]';
  const none = '[[{ id: 1, items: [] }]]';
  const read = (name: string, body: string, ensures: string, breaks?: string, type = 'Order') => ({
    name,
    params: `o: readonly ${type}[]`,
    result: 'number',
    requires: 'o.length > 0',
    ensures,
    body,
    ...(breaks && { breaks }),
  });
  await runCases(`import { ensures, requires, invariant } from '@verifyscript/core';\n${orders}`, [
    read('rightRead', 'return o[0]!.items.length;', 'r === o[0]!.items.length && r >= 0'),
    read('rightAlias', 'const { items } = o[0]!; return items.length;', 'r === o[0]!.items.length'),
    read('rightCall', 'return first(o);', 'r === o[0]!.items.length'),
    // One object has one length.
    read('rightSame', 'return o[0]! === o.at(-1)! ? o[0]!.items.length - o.at(-1)!.items.length : 0;', 'r === 0'),
    read('rightFilter', 'return o.filter((x) => x.items.length > 0).length;', 'r <= o.length'),
    read(
      'rightLoop',
      'for (const x of o) if (x.items.length > 0) return 1; return 0;',
      '(r === 1) === o.some((x) => x.items.length > 0)',
    ),
    read('rightMissing', 'return o[0]!.items?.length ?? -1;', 'r >= -1', undefined, 'Loose'),
    read('wrongEmpty', 'return o[0]!.items.length;', 'r > 0', none),
    read('wrongOther', 'return o.at(-1)!.items.length;', 'r === o[0]!.items.length', `[[...${one}[0], ...${none}[0]]]`),
    read('wrongCall', 'return first(o);', 'r === 0', one),
    read('wrongMissing', 'return o[0]!.items!.length;', 'r >= 0', '[[{}]]', 'Loose'),
    read('wrongFalse', 'return o[0]!.items.length;', 'false', none),
  ]);
}, 60_000);

test.each([
  [
    'return o[0]!.items.length > 0 ? o[0]!.items[0]!.price : 0;',
    'Of an array inside an element, only the length can be read',
  ],
  ['const n = o[0]!.items.length; for (const x of o[0]!.items) return n; return 0;', 'for...of is only supported'],
  ['const n = o[0]!.items.length; o[0]!.items.push({ price: 1 }); return n;', 'push is supported only on a local'],
  ['const n = o[0]!.items.length; o[0]!.items = []; return n;', 'is changed here'],
  [
    'const xs: Item[] = []; const q: Order[] = [{ id: 1, items: xs }]; xs.push({ price: 1 }); return first(q);',
    'The called function reads items.length of an element',
  ],
])('an array inside an element: %s is rejected', async (body, message) => {
  const found = await messages(`import { ensures, requires } from '@verifyscript/core';
${orders}
export function f(o: Order[]): number { requires(o.length > 0); ensures((r: number) => r >= 0); ${body} }`);
  expect(found).toContain(message);
});

// `cart.items.length` is no read of an element of `orders`, which has a field with the same name.
test('a function that reads a length of one object takes any array with that field in its elements', async () => {
  const { verified, diagnostics } = await verify([
    save(`interface Item { id: number } interface Order { id: number; items: Item[] } interface Cart { items: Item[] } interface Shop { orders: Order[] }
/** @ensures result === (cart.items.length > 0 && orders.length > 0) */
function both(orders: readonly Order[], cart: Cart): boolean { return cart.items.length > 0 && orders.length > 0; }
/** @ensures result === (items.length > 0 && orders.length > 0) */
function pattern(orders: readonly Order[], { items }: Cart): boolean { return items.length > 0 && orders.length > 0; }
/** @ensures result === (cart.items.length > 0 && orders.length > 0) */
function alias(orders: readonly Order[], cart: Cart): boolean { const { items } = cart; const c = cart; return items.length > 0 && c.items.length > 0 && orders.length > 0; }
/** @ensures result.length <= orders.length */
function some(orders: readonly Order[]): readonly Order[] { return orders.filter((o) => o.id > 0); }
/** @ensures result === (cart.items.length > 0 && shop.orders.length > 0) */
export function field(shop: Shop, cart: Cart): boolean { return both(shop.orders, cart) && pattern(shop.orders, cart) && alias(shop.orders, cart); }
/** @ensures !result || cart.items.length > 0 */
export function called(orders: readonly Order[], cart: Cart): boolean { const p = some(orders); return both(p, cart); }
/** @ensures !result || cart.items.length > 0 */
export function pushed(orders: readonly Order[], cart: Cart): boolean { const p: Order[] = []; for (const o of orders) if (o.id > 0) p.push(o); return both(p, cart); }
/** @ensures result === false */
export function empty(cart: Cart): boolean { const p: Order[] = []; return both(p, cart); }
/** @ensures result === true */
export function wrong(shop: Shop, cart: Cart): boolean { return both(shop.orders, cart); }`),
  ]);
  expect(verified).toEqual(['both', 'pattern', 'alias', 'some', 'field', 'called', 'pushed', 'empty']);
  expect(diagnostics.map((d) => d.message)).toEqual(['Postcondition failed']);
});

const nullableArray = 'type Line = { width: number; extras: number[] | null };';

test('a writer can leave a nullable array field untouched', async () => {
  await expectProofPair({
    source: `${nullableArray}
    /** @ensures target: line.width === 0 */
    export function subject(line: Line): void { line.width = 0; }`,
    property: 'line.width === 0',
    replacement: 'implies(old(line.width) === 4, line.width === 4)',
    witness: { 'line.width': '4' },
  });
});

test.each([
  ['read', 'line.width = line.extras!.length;', 'The field extras can be missing'],
  ['replace', 'line.extras = null;', 'The field extras can be missing'],
  ['alias', 'line.width = 0; values[0] = true;', 'Two arrays can be the same object'],
])('a writer still checks a nullable array field for %s', async (kind, body, message) => {
  const other = kind === 'alias' ? ', values: boolean[]' : '';
  const found = await messages(`${nullableArray}
  /** @ensures true */
  export function f(line: Line${other}): void { ${body} }`);
  expect(found).toContain(message);
});
