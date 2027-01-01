import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import ts from 'typescript';
import { afterAll, expect, test } from 'vitest';
import { verify } from '../packages/core/src/verify.js';
import { evaluate } from './adversarial-helpers.js';

const dir = mkdtempSync(join(tmpdir(), 'verifyscript-typed-array-fields-'));
afterAll(() => rmSync(dir, { recursive: true, force: true }));
let id = 0;
async function check(text: string) {
  const file = join(dir, `case${++id}.ts`);
  writeFileSync(file, text);
  const { verified, diagnostics } = await verify([file]);
  return { verified, messages: diagnostics.map((d) => d.message) };
}
const failed = 'Postcondition failed';
const index = 'Number.isSafeInteger(i) && 0 <= i && i < this.items.length';

test('a method writes and reads a typed array at a calculated index', async () => {
  const text = `export class Lengths {
  used = 0;
  items: Uint32Array = new Uint32Array(16);
  /**
   * @requires Number.isSafeInteger(this.used) && 0 <= this.used && this.used < this.items.length
   * @ensures this.used === old(this.used) + 1
   */
  add(length: number): void { this.items[this.used] = length; this.used += 1; }
  /**
   * @requires Number.isSafeInteger(i) && 0 <= i && i < this.items.length
   * @ensures result >= 0
   */
  at(i: number): number { return this.items[i]; }
}`;
  expect(await check(text)).toEqual({ verified: ['Lengths.add', 'Lengths.at'], messages: [] });
  expect(await check(text.replace('result >= 0', 'result > 0'))).toEqual({
    verified: ['Lengths.add'],
    messages: [failed],
  });
});

// Each kind converts the value that it stores. Node gives the expected values.
const values = [-1, 0.5, 1.5, 2.5, 254.5, 255.5, 256, 32768, 65535.9, 2 ** 31, 2 ** 32 + 3, -(2 ** 31) - 1, 0.1];
const special = ['NaN', '-0', 'Infinity', '-Infinity', '1e300', '5e-324'];
test.each([
  Float64Array,
  Float32Array,
  Int8Array,
  Uint8Array,
  Uint8ClampedArray,
  Int16Array,
  Uint16Array,
  Int32Array,
  Uint32Array,
])('a write converts its value: %o', async (kind) => {
  const stored = (text: string) => {
    const [value] = new kind([Number(text)]);
    return Object.is(value, -0) ? '-0' : String(value);
  };
  const text = (claim: (value: string) => string) => `export class Box {
  items: ${kind.name} = new ${kind.name}(1);
  ${[...values.map(String), ...special]
    .map(
      (value, i) => `/** @requires this.items.length === 1
   * @ensures ${claim(value)} */
  f${i}(): void { this.items[0] = ${value}; }`,
    )
    .join('\n  ')}
}`;
  const names = [...values, ...special].map((_, i) => `Box.f${i}`);
  expect(await check(text((value) => `Object.is(this.items[0], ${stored(value)})`))).toEqual({
    verified: names,
    messages: [],
  });
  const wrong = await check(text((value) => `!Object.is(this.items[0], ${stored(value)})`));
  expect(wrong).toEqual({ verified: [], messages: names.map(() => failed) });
});

test.each([
  ['Uint32Array', 'v >>> 0', 'v'],
  ['Int32Array', 'v | 0', 'v'],
  ['Uint16Array', 'v & 65535', 'v'],
  ['Int8Array', '(v << 24) >> 24', 'v & 255'],
  ['Float32Array', 'Math.fround(v)', 'v'],
])('a write to a %s stores %s', async (kind, right, wrong) => {
  const text = (value: string) => `export class Box {
  items: ${kind} = new ${kind}(16);
  /** @requires ${index} && Number.isFinite(v)
   * @ensures this.items[i] === (${value}) */
  set(i: number, v: number): void { this.items[i] = v; }
}`;
  expect(await check(text(right))).toEqual({ verified: ['Box.set'], messages: [] });
  expect(await check(text(wrong))).toEqual({ verified: [], messages: [failed] });
});

const box = (members: string) => `export class Box {
  items = new Uint32Array(16);
  other = new Uint32Array(16);
  bytes = new Uint8Array(16);
  used = 0;
  next(): number { this.used = 5; return 7; }
  ${members}
}`;

test('the index is read before the value', async () => {
  const text = (at: number) =>
    box(`/** @requires this.used === 0 && this.items.length === 16
   * @ensures this.items[${at}] === 7 */
  f(): void { this.items[this.used] = this.next(); }`);
  expect((await check(text(0))).messages).toEqual([]);
  expect((await check(text(5))).messages).toEqual([failed]);
  const { Box } = evaluate(ts.transpile(text(0), { target: ts.ScriptTarget.ES2022 }), 'Box');
  const object = new (Box as new () => { items: Uint32Array; f(): void })();
  object.f();
  expect([object.items[0], object.items[5]]).toEqual([7, 0]);
});

test.each([
  ['another element', 'this.items[1] === old(this.items[1])', true],
  // Two fields can hold one array, two views of one buffer, or two kinds of views of one buffer.
  ['an array of the same kind', 'this.other[0] === old(this.other[0])', false],
  ['an array of another kind', 'this.bytes[0] === old(this.bytes[0])', false],
  ['the range of another kind', 'this.bytes[0] <= 255', true],
])('after a write, a method knows %s: %s', async (_, claim, holds) => {
  const { messages } = await check(
    box(`/** @requires this.items.length === 16 && this.other.length === 16 && this.bytes.length === 16
   * @ensures ${claim} */
  f(): void { this.items[0] = 1; }`),
  );
  expect(messages).toEqual(holds ? [] : [failed]);
});

test('a loop forgets the elements of another kind', async () => {
  const { messages } = await check(
    box(`/** @requires this.items.length === 16 && this.bytes.length === 16
   * @ensures this.bytes[0] === old(this.bytes[0]) */
  f(): void {
    /** @invariant 0 <= i && i <= 16
     * @decreases 16 - i */
    for (let i = 0; i < 16; i++) this.items[i] = 1;
  }`),
  );
  expect(messages).toEqual([failed]);
});

test.each([
  ['a negative index', 'i < this.items.length', 'Array index out of bounds'],
  ['an index at the end', '0 <= i && i <= this.items.length', 'Array index out of bounds'],
])('%s is refused', async (_, range, message) => {
  const { messages } = await check(
    box(`/** @requires Number.isSafeInteger(i) && ${range}
   * @ensures true */
  f(i: number): number { return this.items[i]; }`),
  );
  expect(messages).toEqual([message]);
});

test.each([
  ['the size and the zeros', 'this.items.length === 4 && this.items[3] === 0 && this.items[1] === 7', true],
  ['the elements of other arrays', 'this.other[2] === old(this.other[2])', true],
  ['no element that was written', 'this.items[1] === 0', false],
])('a new typed array in a field has %s', async (_, claim, holds) => {
  const { messages } = await check(
    box(`/** @requires this.other.length === 16
   * @ensures ${claim} */
  f(): void { this.items = new Uint32Array(4); this.items[1] = 7; }`),
  );
  expect(messages).toEqual(holds ? [] : [failed]);
});

test('a new typed array needs a length that is an integer from 0', async () => {
  const f = (requires: string) =>
    box(`/** @requires ${requires}
   * @ensures this.items.length === n */
  f(n: number): void { this.items = new Uint32Array(n); }`);
  expect((await check(f('Number.isSafeInteger(n) && n >= 0'))).messages).toEqual([]);
  expect((await check(f('Number.isSafeInteger(n)'))).messages).toEqual(['Type invariant failed: NonNegativeInteger']);
  const shared = box(`/** @ensures true */
  f(): void { this.items = new Uint32Array(this.bytes.buffer); }`);
  expect((await check(shared)).messages).not.toEqual([]);
});

test('a constructor establishes an invariant with the length', async () => {
  const text = (size: number) => `/** @invariant this.items.length === 16 */
export class Pool {
  items: Uint32Array;
  constructor() { this.items = new Uint32Array(${size}); }
  /** @requires Number.isSafeInteger(i) && 0 <= i && i < 16
   * @ensures this.items[i] === 1 */
  mark(i: number): void { this.items[i] = 1; }
}`;
  expect(await check(text(16))).toEqual({ verified: ['Pool.constructor', 'Pool.mark'], messages: [] });
  expect((await check(text(15))).verified).not.toContain('Pool.constructor');
});

test('a loop that changes the length of an array keeps that of a typed array', async () => {
  const text = (at: number) => `import type { int } from '@verifyscript/core';
export class Mix {
  view: Float64Array;
  list: Array<number> = [];
  constructor() { this.view = new Float64Array(3); }
  /** @requires this.view.length === 3 && k >= 0 && k < 9
   * @ensures result === result || result !== result */
  read(k: int): number {
    for (let i = 0; i < k; i++) if (this.list.length < 99) this.list.push(1);
    return this.view[${at}]!;
  }
}`;
  expect((await check(text(1))).verified).toContain('Mix.read');
  const { verified, messages } = await check(text(3));
  expect(verified).not.toContain('Mix.read');
  expect(messages).toEqual(['Array index out of bounds']);
});

test('a typed array field fill converts the value and reaches the last element', async () => {
  const code = `export class Scanner {
    private memo: Int32Array = new Int32Array(0);
    /** @ensures implies(size <= 0, result) */
    find(size: number): boolean {
      this.memo.fill(-1);
      return size <= 0;
    }
    /** @requires this.memo.length > 0
     * @ensures last: this.memo[this.memo.length - 1] === -1 */
    clear(): void {
      this.memo.fill(4294967295);
    }
  }`;
  expect(await check(code)).toEqual({ verified: ['Scanner.find', 'Scanner.clear'], messages: [] });
  expect(await check(code.replace('=== -1', '=== 0'))).toEqual({ verified: ['Scanner.find'], messages: [failed] });
  expect((await check(code.replace('fill(-1)', 'fill(-1, 2)'))).messages).toContain(
    'Use fill(value) on a typed array field',
  );
});

test('a linked function receives a typed array field with the right length and element type', async () => {
  const source = `/** @requires bytes.length > 0
    * @ensures result >= 0 && result <= 255 */
  function first(bytes: Uint8Array): number { return bytes[0]!; }
  export class Reader {
    constructor(bytes: Uint8Array) { this.bytes = bytes; }
    private readonly bytes: Uint8Array;
    /** @requires this.bytes.length > 0
     * @ensures result >= 0 && result <= 255 */
    peek(): number { return first(this.bytes); }
  }`;
  expect(await check(source)).toEqual({ verified: ['first', 'Reader.peek'], messages: [] });
  expect((await check(source.replace('result <= 255 */\n    peek', 'result < 255 */\n    peek'))).messages).toEqual([
    failed,
  ]);
  expect((await check(source.replace('this.bytes.length > 0', 'true'))).messages).toEqual([
    'Precondition failed calling first',
  ]);
  const written = source.replace('return first(this.bytes);', 'this.bytes[0] = 0; return first(this.bytes);');
  expect((await check(written)).messages).toEqual([expect.stringContaining('changes this.bytes')]);
});
