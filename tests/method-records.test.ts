import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import ts from 'typescript';
import { afterAll, expect, test } from 'vitest';
import { expectProofPair } from './proof-pair.js';
import { verify } from '../packages/core/src/verify.js';

const dir = mkdtempSync(join(tmpdir(), 'verifyscript-method-records-'));
afterAll(() => rmSync(dir, { recursive: true, force: true }));
let count = 0;
async function check(text: string, name = 'ts', isolated = false) {
  const path = join(dir, `case${count++}.${name}`);
  writeFileSync(path, text);
  const { verified, diagnostics } = await verify([path], { isolated });
  return { verified, messages: diagnostics.map(({ message, line }) => `${line}: ${message}`) };
}

test('an isolated method reads the length of Array<Object> without assuming an element type', async () => {
  const source = `export class Pool {
  constructor() { this.size = 0; }
  /** @param {Array<Object>} items
   * @ensures count: this.size === items.length */
  measure(items) { this.size = items.length; }
}`;
  const path = join(dir, 'pool.js');
  const run = (text: string) => {
    writeFileSync(path, text);
    return verify([path], { isolated: true, numericMode: 'float64' });
  };
  expect(await run(source)).toMatchObject({ verified: ['Pool.measure'], diagnostics: [] });
  expect((await run(source.replace('===', '!=='))).diagnostics).toMatchObject([
    {
      clause: 'count',
      line: 4,
      message: 'Postcondition failed',
      counterexample: expect.any(Object),
    },
  ]);
  for (const usage of ['items[0]', 'items.length = 0']) {
    const rejected = await run(source.replace('this.size = items.length;', usage + ';'));
    expect(rejected.diagnostics[0]?.message).toMatch(/Object is a built-in object/);
  }
});

const head = `export interface Item { id: number; readonly price: number; readonly name?: string; readonly max: number | null }
export class Cart {
  items: Item[] = [];
  readonly fixed: readonly Item[] = [];
  total = 0;
  id = 0;
`;
const item = '{ id: 1, price: 2, name: undefined, max: null }';
type Case = [method: string, breaks?: string];
/** The methods without \`breaks\` verify. The others fail, and in Node the code of \`breaks\` shows that the claim is false. */
const cases: Record<string, Case> = {
  first: [
    `/** @requires items.length > 0
   * @ensures Object.is(result, items[0].price) */
  first(items: readonly Item[]): number { return items[0]!.price; }`,
  ],
  find: [
    `/** @ensures result === undefined || result.id === id */
  find(items: readonly Item[], id: number): Item | undefined { return items.find((i) => i.id === id); }`,
  ],
  own: [
    `/** @requires this.items.length > 0
   * @ensures Object.is(result, this.items[0].price) */
  own(): number { return this.items[0]!.price; }`,
  ],
  loop: [
    `/** @ensures result === this.fixed.some((i) => i.price > 3) */
  loop(): boolean { for (const i of this.fixed) if (i.price > 3) return true; return false; }`,
  ],
  every: [
    `/** @ensures !result || items.length === 0 || items[0].price > 3 */
  every(items: Item[]): boolean { return items.every((i) => i.price > 3); }`,
  ],
  both: [
    `/** @ensures !result || items[0].price <= this.items[0].price */
  both(items: readonly Item[]): boolean {
    return items.length > 0 && this.items.length > 0 && items[0]!.price <= this.items[0]!.price;
  }`,
  ],
  same: [
    `/** @requires items.length > 0 && this.items.length > 0
   * @ensures !result || Object.is(items[0].price, items[0].price) */
  same(items: readonly Item[]): boolean { return items[0] === this.items[0]; }`,
  ],
  store: [
    `/** @ensures this.total === this.items.length + items.length */
  store(items: readonly Item[]): void { this.total = this.items.length + items.length; }`,
  ],
  cheap: [
    `/** @ensures result.every((i) => i.price < 9) */
  cheap(): Item[] { return this.items.filter((i) => i.price < 9); }`,
  ],
  named: [
    `/** @requires items.length > 0
   * @ensures result === (items[0].name !== undefined && items[0].max === null) */
  named(items: readonly Item[]): boolean { return items[0]!.name !== undefined && items[0]!.max === null; }`,
  ],
  wrongNaN: [
    `/** @requires items.length > 0
   * @ensures result === items[0].price */
  wrongNaN(items: readonly Item[]): number { return items[0]!.price; }`,
    `c.wrongNaN([{ price: NaN }]) !== NaN`,
  ],
  wrongEmpty: [
    `/** @ensures result >= 0 || true */
  wrongEmpty(): number { return this.items[0]!.price; }`,
    `throws(() => c.wrongEmpty())`,
  ],
  wrongFind: [
    `/** @ensures result !== undefined */
  wrongFind(id: number): Item | undefined { return this.items.find((i) => i.id === id); }`,
    `c.wrongFind(1) === undefined`,
  ],
  wrongSame: [
    `/** @requires items.length > 0 && this.items.length > 0
   * @ensures !result */
  wrongSame(items: readonly Item[]): boolean { return items[0] === this.items[0]; }`,
    `c.items = [${item}], c.wrongSame(c.items)`,
  ],
  wrongTwice: [
    `/** @requires this.items.length > 1
   * @ensures !result */
  wrongTwice(): boolean { return this.items[0] === this.items[1]; }`,
    `c.items = [c, c], c.wrongTwice()`,
  ],
  wrongFields: [
    `/** @ensures result === this.fixed.length */
  wrongFields(): number { return this.items.length; }`,
    `c.items = [${item}], c.wrongFields() !== c.fixed.length`,
  ],
  wrongFilter: [
    `/** @ensures result.length === this.items.length */
  wrongFilter(): Item[] { return this.items.filter((i) => i.price > 3); }`,
    `c.items = [${item}], c.wrongFilter().length === 0`,
  ],
  wrongNull: [
    `/** @requires this.items.length > 0
   * @ensures result === (this.items[0].max === null) */
  wrongNull(): boolean { return this.items[0]!.max === undefined; }`,
    `c.items = [${item}], !c.wrongNull()`,
  ],
};

test('an imported record can have an optional array field with a primitive element', async () => {
  writeFileSync(join(dir, 'slot.ts'), 'export interface Slot { name: string; words?: string[] }');
  const code = `import type { Slot } from './slot.js';
export class Printer {
  /** @ensures result === slots.length */
  count(slots: readonly Slot[]): number { return slots.length; }
}`;
  expect(await check(code)).toEqual({ verified: ['Printer.count'], messages: [] });
  expect((await check(code.replace('===', '!=='))).messages).toEqual(['3: Postcondition failed']);
  writeFileSync(join(dir, 'other.ts'), 'type Item = string; export interface Slot { name: string; words?: Item[] }');
  const hidden = await check(
    code.replace('./slot.js', './other.js').replace('export class', 'type Item = number; export class'),
  );
  expect(hidden.messages.join()).toContain('Arrays of Slot are unsupported');
});

test('methods read arrays of plain objects', async () => {
  const lines: number[] = [];
  let text = head;
  for (const [method] of Object.values(cases)) {
    lines.push(text.split('\n').length);
    text += '  ' + method + '\n';
  }
  text += '}\n';
  const { verified, messages } = await check(text);
  const names = Object.keys(cases);
  expect(verified.toSorted()).toEqual(
    names
      .filter((name) => !cases[name]![1])
      .map((name) => 'Cart.' + name)
      .toSorted(),
  );
  const at = messages.map((m) => names[lines.findLastIndex((line) => line <= Number.parseInt(m, 10))]);
  expect(at.toSorted()).toEqual(names.filter((name) => cases[name]![1]).toSorted());
  for (const message of messages) expect(message).toMatch(/Postcondition failed|Array index out of bounds/);

  const js = ts.transpile(text, { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.ESNext });
  const { Cart } = await import(/* @vite-ignore */ 'data:text/javascript,' + encodeURIComponent(js));
  const throws = (run: () => unknown) => {
    try {
      run();
      return false;
    } catch {
      return true;
    }
  };
  // oxlint-disable-next-line no-new-func, typescript/no-implied-eval -- the code is in this file
  const broken = (code: string) => new Function('c', 'throws', `return (${code})`)(new Cart(), throws);
  for (const [name, [, breaks]] of Object.entries(cases))
    if (breaks) expect([name, broken(breaks)]).toEqual([name, true]);
}, 200_000);

test('push to a record field checks the length limit even without a postcondition about length', async () => {
  const method = 'f(): void { this.items.push({ id: 1, price: 2, name: "a", max: 3 }); }';
  const bounded = await check(`${head}  /** @requires this.items.length < 100
   * @ensures this.items.length === old(this.items.length) + 1 */
  ${method}
}`);
  expect(bounded.messages).toEqual([]);
  expect(bounded.verified).toContain('Cart.f');
  const unbounded = await check(`${head}  /** @ensures true */
  ${method}
}`);
  expect(unbounded.verified).not.toContain('Cart.f');
  expect(unbounded.messages).toEqual([expect.stringContaining('Type invariant failed: uint32')]);
});

const inArray = 'The changed object can be in the array';
test.each([
  ['a write to the receiver', 'f(items: readonly Item[]): void { this.id = items.length; }', undefined],
  [
    'a write to the receiver with a read after it',
    'f(items: readonly Item[]): number { this.id = 7; return items.length > 0 ? items[0]!.id : 0; }',
    inArray,
  ],
  [
    'a write to a parameter',
    'f(one: Cart): number { one.id = 7; return this.items.some((i) => i.id > 3) ? 1 : 0; }',
    inArray,
  ],
  [
    'a write in another method',
    'set(): void { this.id = 7; }\n  /** @ensures true */\n  f(): number { this.set(); return this.items.some((i) => i.id > 3) ? 1 : 0; }',
    inArray,
  ],
  ['a write to an element', 'f(): void { this.items[0]!.id = 7; }', 'Assignment only supported for let locals'],
  [
    'push after reading a record',
    `f(): void { if (this.items.some(i => i.id > 0)) this.items.push(${item}); }`,
    'push is supported only on a local array',
  ],
  [
    'reading a record after replacement',
    'f(): number { this.items = []; return this.items[0]!.id; }',
    'Assignment only supported',
  ],
  [
    'a new length',
    'f(): number { this.items.length = 0; return this.items.some((i) => i.id > 3) ? 1 : 0; }',
    'Assignment only supported',
  ],
  ['another name of the field', 'f(): number { const all = this.items; all.pop(); return 1; }', ''],
  ['push to a parameter', `f(items: Item[]): void { items.push(${item}); }`, 'Array parameter items is changed here'],
  [
    'an array that a method passes on',
    'g(items: readonly Item[]): number { return items.length; }\n  /** @ensures true */\n  f(items: readonly Item[]): number { return this.g(items); }',
    '',
  ],
])(
  '%s is refused with such an array',
  async (_, method, message) => {
    const { verified, messages } = await check(`${head}  /** @ensures true */\n  ${method}\n}\n`);
    expect(verified).not.toContain('Cart.f');
    expect(messages.join('\n')).toContain(message ?? inArray);
  },
  200_000,
);

const keeps = `/** @ensures result === old(this.items.length) */`;
const firstKept = `/** @requires this.items.length > 0
   * @ensures Object.is(result, old(this.items[0].price)) */`;
test.each([
  ['length = 0', 'this.items.length = 0;'],
  ['length--', 'this.items.length--;'],
  ['push', `this.items.push(${item});`],
  ['pop', 'this.items.pop();'],
  ['splice', 'this.items.splice(0, 1);'],
  ['sort', 'this.items.sort((a, b) => a.price - b.price);'],
  ['reverse', 'this.items.reverse();'],
  ['another array', 'this.items = this.more;'],
])(
  '%s in a callee, through an alias and through a parameter is no secret',
  async (_, change) => {
    const [alias, other] = ['me', 'c'].map((name) => change.replace('this.', name + '.'));
    const { verified } = await check(`${head}  more: Item[] = [];
  change(): void { ${change} }
  ${keeps}
  callee(): number { this.change(); return this.items.length; }
  ${firstKept}
  calleeElement(): number { this.change(); return this.items[0]!.price; }
  ${keeps}
  alias(): number { const me = this; ${alias} return this.items.length; }
  ${firstKept}
  aliasElement(): number { const me = this; ${alias} return this.items[0]!.price; }
  ${keeps}
  other(c: Cart): number { ${other} return this.items.length; }
  ${firstKept}
  otherElement(c: Cart): number { ${other} return this.items[0]!.price; }
}
`);
    // Neither sort nor reverse changes the length, but methods do not know them.
    expect(verified).toEqual([]);
  },
  200_000,
);

test('a method stores a dictionary by identity without reading an entry (#2958)', async () => {
  const source = `export class Clip {
    private duration = 0;
    private target: Record<string, any> = {};
    /** @ensures target: Object.is(this.duration, duration) && this.target === target */
    to(target: Record<string, any>, duration: number): this {
      this.target = target;
      this.duration = duration;
      return this;
    }
  }`;
  await expectProofPair({
    source,
    name: 'Clip.to',
    property: 'Object.is(this.duration, duration) && this.target === target',
    replacement: 'this.target !== target',
    witness: {},
  });
  const read = await check(source.replace('this.duration = duration;', 'this.duration = target.duration;'));
  expect(read.messages).toContainEqual(expect.stringContaining('elements of the type any in target.duration'));
});

test('a second field or a parameter can be the same array', async () => {
  const { verified, messages } = await check(`${head}  more: Item[] = [];
  /** @requires this.items.length > 0
   * @ensures result > 0 */
  length(): number { this.more.length = 0; return this.items.length; }
  ${firstKept}
  element(): number { this.more.length = 0; return this.items[0]!.price; }
  /** @requires items.length > 0
   * @ensures result > 0 */
  given(items: readonly Item[]): number { this.more.length = 0; return items.length; }
}
`);
  expect(verified).toEqual([]);
  expect(messages.filter((m) => m.includes('A write to an array is unsupported'))).toHaveLength(2);
}, 200_000);

test('a method that needs only the length can change it, and an entry length is that of the field', async () => {
  const { verified, messages } = await check(`${head}  /** @ensures this.items.length === 0 */
  clear(): void { this.items.length = 0; }
  /** @ensures this.items.length === 0 */
  clearByCall(): void { this.drop(); }
  drop(): void { this.items.length = 0; }
  get count(): number { return this.items.length; }
  /** @ensures result === this.items.length */
  viaGetter(): number { return this.count; }
  /** @ensures result === this.items.length */
  viaMethod(): number { return this.size(); }
  /** @ensures result === this.items.length */
  size(): number { return this.items.length; }
  /** @ensures result === this.items.length */
  next(): number { this.id = 3; return this.items.length; }
  /** @ensures Object.is(result, this.items.length > 0 ? this.items[0].price : 0) */
  linked(): number { return this.count > 0 ? this.items[0]!.price : 0; }
  /** @ensures result.length === items.length + 1 && result[items.length].price === 2 */
  more(items: readonly Item[]): readonly Item[] { return [...items, ${item}]; }
}
`);
  const few = await check(`export interface Item { id: number; price: number }
/** @invariant this.list.length <= 5 */
export class Few {
  list: Item[];
  constructor() { this.list = []; }
  /** @ensures result <= 5 */
  size(): number { return this.list.length; }
  /** @ensures this.list.length === 0 */
  clear(): void { this.list.length = 0; }
  /** @requires this.list.length > 5
   * @ensures false */
  never(): number { return this.list[0]!.price; }
}
`);
  const names = ['clear', 'clearByCall', 'viaGetter', 'viaMethod', 'size', 'next', 'linked', 'more'];
  expect(verified.toSorted()).toEqual(names.map((n) => 'Cart.' + n).toSorted());
  expect(messages).toEqual([]);
  expect(few.verified.toSorted()).toEqual(['Few.clear', 'Few.size']);
  expect(few.messages.join('\n')).toContain('Unsatisfiable preconditions');
}, 200_000);

test.each([
  ['items', '() { return []; }', 'C.items is overridden in D'],
  ['price', '() { return 1; }', 'price is an accessor of D'],
])(
  'a subclass with a getter for %s',
  async (name, body, message) => {
    const text = `/** @typedef {{ id: number, price: number }} Item */
export class C {
  /** @type {Item[]} */
  items = [];
  price = 1;
  id = 1;
  /** @returns {boolean}
   * @requires this.items.length > 0
   * @ensures result */
  f() { return Object.is(this.items[0].price, this.items[0].price); }
}
export class D extends C { get ${name}${body} set ${name}(v) {} }
`;
    const { verified, messages } = await check(text, 'js', true);
    expect(verified).toEqual([]);
    expect(messages.join('\n')).toContain(message);
  },
  200_000,
);

test('a private dictionary lookup preserves the entry, including inherited values', async () => {
  const source = `export class Labels {
 private offsets: Record<string, number> = { start: 0 }
 /** @ensures Object.is(result, this.offsets[name]) */
 getLabel(name:string):unknown { return this.offsets[name] }
 }`;
  expect(await check(source)).toEqual({ verified: ['Labels.getLabel'], messages: [] });
  expect((await check(source.replace('Object.is', '!Object.is'))).verified).toEqual([]);
  expect((await check(source.replace(':unknown', ':number | undefined'))).messages.join()).toContain(
    'inherited property',
  );
  expect((await check(source.replace('private offsets', 'offsets'))).verified).toEqual([]);
  for (const post of [
    'result!==undefined',
    'this.offsets[name]!==undefined',
    'result!==null',
    'typeof result==="number"',
  ])
    expect((await check(source.replace('Object.is(result, this.offsets[name])', post))).verified, post).toEqual([]);
});

test('an entry write does not change a separate numeric field', async () => {
  const source = `export class Labels {
 private last=0
 private offsets: Record<string, number> = { start: 0 }
 /** @ensures Object.is(this.last, offset) */
 addLabel(name:string,offset:number):this {
 this.offsets[name]=offset
 this.last=offset
 return this
 }
 }`;
  expect(await check(source)).toEqual({ verified: ['Labels.addLabel'], messages: [] });
  expect((await check(source.replace('this.last=offset', 'this.last=0'))).verified).toEqual([]);
  expect((await check(source.replace('Object.is(this.last', 'Object.is(this.offsets[name]'))).verified).toEqual([]);
});

test('copying opaque entries between private dictionaries preserves a counter', async () => {
  const source = `export class Clip {
 private count=0
 private starts: Record<string, any> = {}
 private ends: Record<string, any> = {}
 /** @ensures Object.is(this.count,old(this.count)) */
 swap(name:string):void {
 const start=this.starts[name]
 this.starts[name]=this.ends[name]
 this.ends[name]=start
 }
 }`;
  expect(await check(source)).toEqual({ verified: ['Clip.swap'], messages: [] });
  expect((await check(source.replace('=start\n', '=start; this.count=0\n'))).verified).toEqual([]);
  expect((await check(source.replace('=start\n', '=this.starts[name]\n'))).verified).toEqual([]);
  expect(
    (await check(source.replace('private count', 'get entries(){return this.starts} private count'))).verified,
  ).toEqual([]);
});

test('elements that can be missing are refused', async () => {
  const { verified, messages } = await check(`export interface Item { id: number }
export class Cart {
  items: (Item | null)[] = [];
  /** @requires this.items.length > 0
   * @ensures result === (this.items[0] === null) */
  own(): boolean { return this.items[0] === null; }
  /** @requires items.length > 0
   * @ensures result === (items[0] === null) */
  given(items: readonly (Item | null)[]): boolean { return items[0] === null; }
}
`);
  expect(verified).toEqual([]);
  for (const message of messages) expect(message).toContain('Elements that can be null or undefined are unsupported');
}, 200_000);

test('toSorted in a method checks order and keeps all elements', async () => {
  const { verified, messages } = await check(`/// <reference lib="es2023" />
${head}  /** @requires items.every(i => !Number.isNaN(i.price))
   * @ensures result.length === items.length
   * @ensures result.length < 2 || result[0].price <= result[1].price */
  sorted(items: readonly Item[]): Item[] { return items.toSorted((a, b) => a.price - b.price); }
  /** @requires this.items.every(i => !Number.isNaN(i.id))
   * @ensures result.length === this.items.length */
  byId(): Item[] { return this.items.toSorted((a, b) => a.id < b.id ? -1 : a.id > b.id ? 1 : 0); }
  /** @requires items.length === 2 && items[0].price > items[1].price
   * @ensures result[0] === items[0] */
  wrong(items: readonly Item[]): Item[] { return items.toSorted((a,b) => a.price - b.price); }
}
`);
  expect(verified).toEqual(['Cart.sorted', 'Cart.byId']);
  expect(messages.join('\n')).toContain('Postcondition failed');
}, 200_000);

test('a getter forwards a scalar property of the same name on its record field', async () => {
  const source = `export class Proxy2D {
  /** @param {{ x: number }} target */
  constructor(target) {
    /** @type {{ x: number }} */
    this.target = target;
  }

  /**
   * The plain object has a field with the same name as this getter.
   * @return {number}
   * @ensures Object.is(result, this.target.x)
   */
  get x() {
    return this.target.x;
  }
}
`;
  const run = (s: string) => check(s, 'js', true);
  expect(await run(source)).toEqual({ verified: ['Proxy2D.get.x'], messages: [] });
  const wrong = await run(source.replace('Object.is', '!Object.is'));
  expect(wrong.messages.join()).toContain('Postcondition failed');
  const other = await run(source + '\nclass Unstable { get x() { return Math.random(); } }');
  expect(other.verified).toEqual([]);
  expect(other.messages.join()).toMatch(/accessor/);
});

test('elements that can have a getter, and a field with a numeric type', async () => {
  const text = `${head}  /** @requires items.length > 0
   * @ensures result */
  f(items: readonly Item[]): boolean { return Object.is(items[0]!.price, items[0]!.price); }
}
export class Lazy implements Item { id = 1; max = null; n = 0; get price(): number { return this.n++; } }`;
  const getter = await check(text);
  expect(getter.verified).toEqual([]);
  expect(getter.messages.join('\n')).toContain('price is an accessor of Lazy');

  const narrow = await check(`import type { uint8 } from '@verifyscript/core';
interface Item { readonly id: uint8 }
export class Cart {
  items: Item[] = [];
  /** @requires this.items.length > 0
   * @ensures result <= 255 */
  own(): number { return this.items[0]!.id; }
  /** @requires items.length > 0
   * @ensures result <= 255 */
  given(items: readonly Item[]): number { return items[0]!.id; }
}`);
  expect(narrow.verified).toEqual(['Cart.given']);
  expect(narrow.messages.join('\n')).toContain('Nothing checks that other code stores only uint8');
}, 200_000);

test.each([false, true])(
  'JavaScript, isolated: %s',
  async (isolated) => {
    const text = `/** @typedef {{ readonly id: number, readonly price: number }} Item */
export class Cart {
  /** @type {Item[]} */
  items = [];
  /** @type {Item[]} */
  static shared = [];
  /** @param {readonly Item[]} items
   * @returns {number}
   * @requires items.length > 0
   * @ensures Object.is(result, items[0].price) */
  first(items) { return items[0].price; }
  /** @param {number} id
   * @returns {Item | undefined}
   * @ensures result === undefined || result.id === id */
  find(id) { return this.items.find((i) => i.id === id); }
  /** @param {readonly Item[]} items
   * @returns {number}
   * @requires items.length > 0
   * @ensures Object.is(result, items[0].price) */
  wrong(items) { return items[0].id; }
  /** @returns {number}
   * @requires this.items.length > 0
   * @ensures result === this.items[0].price */
  wrongOwn() { return this.items[0].price; }
}
`;
    const { verified, messages } = await check(text, 'js', isolated);
    expect(verified.toSorted()).toEqual(['Cart.find', 'Cart.first']);
    expect(messages).toEqual([
      expect.stringContaining('19: Postcondition failed'),
      expect.stringContaining('23: Postcondition failed'),
    ]);
    const field = `export class Shared {
  /** @type {{ readonly id: number }[]} */
  static items = [];
  /** @returns {number}
   * @ensures result >= 0 */
  f() { return this.items.length; }
}`;
    if (isolated) expect((await check(field, 'js', true)).verified).toEqual([]);
  },
  200_000,
);

test('an own property guard excludes inherited dictionary values', async () => {
  const source = `export class Labels {
 private offsets:Record<string,number>={start:0}
 /** @ensures Object.hasOwn(this.offsets,name) ? Object.is(result,this.offsets[name]) : result===undefined */
 getLabel(name:string):number|undefined {
   return Object.hasOwn(this.offsets,name) ? this.offsets[name] : undefined
 }
 }`;
  expect(await check(source)).toEqual({ verified: ['Labels.getLabel'], messages: [] });
  expect(await check(source.replace('private offsets', '#offsets').replaceAll('.offsets', '.#offsets'))).toEqual({
    verified: ['Labels.getLabel'],
    messages: [],
  });
  for (const invalid of [
    source.replace(' : undefined', ' : 0'),
    source.replace('? this.offsets[name]', '? 7'),
    source.replace('return Object.hasOwn', 'return !Object.hasOwn'),
    source.replace('return Object.hasOwn(this.offsets,name)', "return name==='toString'"),
    source.replace('Object.is(result,this.offsets[name])', 'result===this.offsets[name]'),
    source.replace('private offsets', 'offsets'),
    source.replace('private offsets', 'other(){return this.offsets} private offsets'),
    source.replace('start:0', 'get start(){return 0}'),
    source.replace('Record<string,number>', 'Record<string,any>'),
  ])
    expect((await check(invalid)).verified, invalid).toEqual([]);
});

test('a named export leaves one class declaration for the subclass check (#2954)', async () => {
  const result = await check(`export class Clip { duration = 0 }
    type Entry = { node: Clip; offset: number }
    export class Track {
      private entries: Entry[] = [];
      /** @ensures implies(this.entries.length === 0, !result) */
      has(node: Clip): boolean {
        return this.entries.some(entry => entry.node === node);
      }
    }`);
  expect(result.messages).toEqual([
    expect.stringContaining('Cannot check whether a subclass of Clip replaces duration with an accessor'),
  ]);
});

test('replacing a record list gives it a new length and keeps its entry length', async () => {
  const source = (post: string) => `${head}
    /** @requires this.items.length > 0
      * @ensures ${post} */
    clear(): this { this.items = []; return this; }
  }`;
  expect(await check(source('this.items.length === 0 && old(this.items.length) > 0'))).toEqual({
    verified: ['Cart.clear'],
    messages: [],
  });
  expect((await check(source('this.items.length === old(this.items.length)'))).messages).toEqual([
    expect.stringContaining('Postcondition failed'),
  ]);
});
