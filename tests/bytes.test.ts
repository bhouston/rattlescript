import { expectProofPair } from './proof-pair.js';
import { packErrors, platforms } from './platforms.js';
import { getContext } from '../packages/ir/src/engine.js';
import { decode } from '../packages/ir/src/bytes.js';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, expect, test } from 'vitest';
import { verify } from '../packages/core/src/verify.js';

const dir = mkdtempSync(join(tmpdir(), 'verifyscript-bytes-'));
afterAll(() => rmSync(dir, { recursive: true, force: true }));
function check(code: string, pack: keyof typeof platforms) {
  const path = join(dir, 'read.vts');
  writeFileSync(path, code);
  return verify([path], { numericMode: 'safe-integer', compilerOptions: platforms[pack] });
}

test('reconstructs overlapping Buffer reads from stable indexed bytes', async () => {
  const report = await check(
    `
    export function word(b: Buffer, i: number): number
      requires 0 <= i && i <= b.length - 4;
      ensures result === b[i] + 256 * b[i+1] + 65536 * b[i+2] + 16777216 * b[i+3];
      ensures result === b.readUInt16LE(i) + 65536 * b.readUInt16LE(i + 2);
      ensures 0 <= result && result <= Uint32.MAX_VALUE;
    {
      assert b.readUInt8(i) === b[i];
      assert b.readUInt16BE(i) === 256 * b[i] + b[i+1];
      return b.readUInt32LE(i);
    }`,
    'node',
  );
  expect(report).toEqual({ verified: ['word'], diagnostics: [] });
});

test('signed and unsigned 32-bit reads share the same sign bit', async () => {
  const report = await check(
    `
    export function signed(b: Buffer): number
      requires b.length >= 4;
      ensures result === b.readUInt32BE(0) - (b[0] >= 128 ? 4294967296 : 0);
    { return b.readInt32BE(0); }`,
    'node',
  );
  expect(report).toEqual({ verified: ['signed'], diagnostics: [] });
});

test('DataView defaults to big endian and permits a symbolic byte order flag', async () => {
  const report = await check(
    `
    export function half(v: DataView, little: boolean): number
      requires v.byteLength >= 3;
      ensures result === (little ? v.getUint8(1) + 256 * v.getUint8(2) : v.getUint16(1));
    {
      assert v.getUint16(1) === 256 * v.getUint8(1) + v.getUint8(2);
      assert v.getInt8(1) === v.getUint8(1) - (v.getUint8(1) >= 128 ? 256 : 0);
      return v.getUint16(1, little);
    }`,
    'es',
  );
  expect(report).toEqual({ verified: ['half'], diagnostics: [] });
});

test('detects a swapped byte order even with valid offsets', async () => {
  const report = await check(
    `
    export function wrong(v: DataView): number
      requires v.byteLength >= 4;
      ensures result === v.getInt32(0, true);
    { return v.getInt32(0, false); }`,
    'es',
  );
  expect(report.diagnostics[0]?.message).toBe('Postcondition failed');
});

test('checks bounds in postconditions too', async () => {
  const report = await check(
    `
    export function unsafe(b: Buffer): number
      requires b.length === 1;
      ensures result === b.readUInt16BE(0);
    { return b[0]; }`,
    'node',
  );
  expect(report.diagnostics[0]?.message).toBe('Read out of bounds: readUInt16BE');
});

test.each([
  ['0 255', 1, 'mixed'],
  ['0 254', 1, 'le'],
  ['-128 127', 2, 'be'],
  ['0 16777215', 3, 'be'],
  ['0 4294967295', 5, 'le'],
  ['0 65535', 2, 'view'],
])('rejects inconsistent byte contracts (%s, %s, %s)', async (range, width, encoding) => {
  const pack = join(dir, 'invalid.d.ts');
  writeFileSync(
    pack,
    `interface Packet {
    /** @range 0 1000 */
    readonly length: number;
    /**
     * @range ${range}
     * @reads ${width}
     * @encoding ${encoding}
     */
    read(offset: number): number;
  }`,
  );
  expect(await packErrors(pack)).toMatch(/@encoding|@reads/);
});

test('byte reads need an explicit encoding before accessing any cells', async () => {
  const ctx = await getContext();
  expect(() =>
    decode(ctx, { width: 2, min: 0, max: 65535 }, ctx.Int.val(0), undefined, () => {
      throw new Error('unexpected byte read');
    }),
  ).toThrow('Byte decoding requires @encoding');
});

test('a guarded next-byte index stays in range under the default solver budget', async () => {
  const file = join(dir, 'index.ts');
  const checkIndex = async (guard: string) => {
    writeFileSync(
      file,
      `/**
      * @requires Number.isSafeInteger(offset) && offset >= 0 && offset < data.length
      * @requires Number.isSafeInteger(offset + 1) ${guard}
      * @ensures result >= 0 && result <= 255
      */
      export function next(data: Uint8Array, offset: number): number { return data[offset + 1]; }`,
    );
    return verify([file]);
  };
  expect(await checkIndex('&& offset + 1 < data.length')).toMatchObject({ verified: ['next'], diagnostics: [] });
  expect((await checkIndex('')).diagnostics[0]?.message).toBe('Array index out of bounds');
});

const plain = join(dir, 'plain.ts');
async function checkPlain(text: string) {
  writeFileSync(plain, text);
  const { verified, diagnostics } = await verify([plain]);
  return { verified, messages: diagnostics.map((d) => d.message) };
}

const word = `/** @numeric int
 * @requires 0 <= at && at <= bytes.length - 2
 * @ensures result === bytes[at] * 256 + bytes[at + 1] */
export function word(bytes: Uint8Array, at: number): number { return bytes[at]! * 256 + bytes[at + 1]!; }
`;
const size = `/** @ensures result === values.length */
export function size(values: Uint8Array | readonly number[]): number { return values.length; }
`;
const isArray = `/** @ensures result === Array.isArray(x) */
export function isArray(x: unknown): boolean { return Array.isArray(x); }
`;

test.each([
  [
    'a call that reads the bytes',
    word,
    `/** @numeric int
 * @requires bytes.length >= 4
 * @ensures 0 <= result && result <= 131070 */
export function f(bytes: Uint8Array): number { return word(bytes, 0) + word(bytes, 2); }`,
    ['131070', '131069'],
  ],
  [
    'the precondition of such a call',
    word,
    `/** @requires bytes.length >= 4 */
export function f(bytes: Uint8Array): number { return word(bytes, 2); }`,
    ['>= 4', '>= 3'],
  ],
  [
    'a missing byte as false',
    '',
    `/** @ensures result || bytes.length > 0 */
export function f(bytes: Uint8Array): boolean { return !bytes[0]; }`,
    ['bytes.length > 0', 'bytes.length > 1'],
  ],
  [
    'a missing byte as zero',
    '',
    `/** @ensures 0 <= result && result <= 255 */
export function f(bytes: Uint8Array): number { return bytes[7] || 0; }`,
    ['<= 255', '< 255'],
  ],
  [
    'every in a contract',
    '',
    `/** @ensures result === bytes.every((b) => b === 0) */
export function f(bytes: Uint8Array): boolean {
  for (let i = 0; i < bytes.length; i++) if (bytes[i] !== 0) return false;
  return true;
}`,
    ['return true', 'return bytes.length > 0'],
  ],
  [
    'some and for...of',
    '',
    `/** @ensures result === bytes.some((b) => b > 7) */
export function f(bytes: Uint8Array): boolean {
  for (const b of bytes) if (b > 7) return true;
  return false;
}`,
    ['if (b > 7)', 'if (b > 6)'],
  ],
  [
    'a parameter for bytes or an array, and calls with both',
    size,
    `/** @requires bytes.length < 1000
 * @ensures result === bytes.length + xs.length */
export function f(bytes: Uint8Array, xs: readonly number[]): number { return size(bytes) + size(xs); }`,
    ['+ size(xs)', '- size(xs)'],
  ],
])('a function reads a Uint8Array: %s', async (_, helper, text, [from, to]) => {
  const names = [...helper.matchAll(/function (\w+)/g)].map(([, name]) => name);
  expect(await checkPlain(helper + text)).toEqual({ verified: [...names, 'f'], messages: [] });
  expect(text).toContain(from);
  const wrong = await checkPlain(helper + text.replace(from!, to!));
  expect(wrong.verified).toEqual(names);
  expect(wrong.messages).toHaveLength(1);
});

// A typed array is no array for these, and can have more elements than one.
test.each([
  ['Array.isArray', '/** @ensures result */', '(b: Uint8Array): boolean { return Array.isArray(b); }'],
  [
    'Array.isArray of a union',
    '/** @ensures result */',
    '(b: Uint8Array | number[]): boolean { return Array.isArray(b); }',
  ],
  ['a call with unknown', '/** @ensures result */', '(b: Uint8Array): boolean { return isArray(b); }'],
  ['the length', '/** @ensures result < 4294967296 */', '(b: Uint8Array): number { return b.length; }'],
  [
    'the length of a union',
    '/** @ensures result < 4294967296 */',
    '(b: Uint8Array | number[]): number { return b.length; }',
  ],
  [
    'an element of a union',
    '/** @ensures result <= 255 */',
    '(b: Uint8Array | number[]): number { return b[0] || 0; }',
  ],
  ['a byte past the end', '/** @ensures true */', '(b: Uint8Array): number { return b[0]!; }'],
  ['a new object with it', '/** @ensures true */', '(b: Uint8Array): { b: Uint8Array } { return { b }; }'],
  ['Array.isArray in a contract', '/** @ensures Array.isArray(b) */', '(b: Uint8Array): number { return b.length; }'],
  ['identity', '/** @ensures result */', '(a: Uint8Array, b: Uint8Array): boolean { return a === b; }'],
])('a claim about a Uint8Array is refused: %s', async (_, claim, code) => {
  const { verified, messages } = await checkPlain(`${isArray}${claim}\nexport function f${code}`);
  expect(verified).toEqual(['isArray']);
  expect(messages).not.toEqual([]);
});

const writers = `/** @requires Number.isSafeInteger(at) && 0 <= at && at < bytes.length && Number.isInteger(value) && 0 <= value && value <= 255
 * @ensures bytes[at] === value */
export function put(bytes: Uint8Array, at: number, value: number): void { bytes[at] = value; }
/** @requires Number.isSafeInteger(size) && 0 <= size && size <= 1000
 * @ensures result.length === size */
export function blank(size: number): Uint8Array { return new Uint8Array(size); }
`;

test.each([
  [
    'the conversion of a value',
    `/** @requires b.length > 2
 * @ensures b[0] === 44 && b[1] === 255 && b[2] === (old(b[2]) + 1) % 256 */
export function f(b: Uint8Array): void { b[0] = 300; b[1] = -1; b[2]++; }`,
    ['=== 44', '=== 300'],
  ],
  [
    'two parameters that can be the same array',
    `/** @requires a.length > 0 && b.length > 0
 * @ensures a[0] === 7 */
export function f(a: Uint8Array, b: Uint8Array): void { b[0] = 1; a[0] = 7; }`,
    ['b[0] = 1; a[0] = 7;', 'a[0] = 7; b[0] = 1;'],
  ],
  [
    'calls that create and write',
    `/** @ensures result === 5 */
export function f(): number { const b = blank(4); put(b, 1, 5); return b[1]! + b[0]!; }`,
    ['b[1]! + b[0]!', 'b[0]!'],
  ],
  [
    'two new arrays',
    `/** @ensures result === 0 */
export function f(): number { const a = new Uint8Array(1); const b = new Uint8Array(1); b[0] = 2; return a[0]!; }`,
    ['b[0] = 2', 'a[0] = 2'],
  ],
  [
    'a write in a loop',
    `/** @requires b.length >= 13
 * @ensures b.length === old(b.length) && b[9] === old(b[9]) */
export function f(b: Uint8Array): void {
  const ninth = b[9];
  /** @invariant 0 <= i && i <= 4 && b[9] === ninth */
  for (let i = 0; i < 4; i++) b[i] = i * 100;
}`,
    ['b[i] = i * 100', 'b[i + 9] = i * 100'],
  ],
  [
    'an array that is returned',
    `/** @requires b.length > 0
 * @ensures result === b && b[0] === (old(b[0]) | 1) */
export function f(b: Uint8Array): Uint8Array { b[0] |= 1; return b; }`,
    ['|= 1', '|= 2'],
  ],
  [
    'an array of another kind',
    `/** @requires d.length > 0
 * @ensures d[0] === 0.5 */
export function f(d: Float64Array): void { d[0] = 0.5; }`,
    ['d[0] = 0.5', 'd[0] = 0.25'],
  ],
  [
    'two elements that change places, also with a conversion',
    `/** @requires b.length > 2
 * @ensures b[0] === old(b[1]) && b[1] === old(b[0]) && b[2] === 1 */
export function f(b: Uint8Array): void { [b[0], b[1], b[2]] = [b[1]!, b[0]!, 257]; }`,
    ['[b[1]!, b[0]!, 257]', '[b[0]!, b[0]!, 257]'],
  ],
])('a function writes to a typed array: %s', async (_, text, [from, to]) => {
  expect(await checkPlain(writers + text)).toEqual({ verified: ['put', 'blank', 'f'], messages: [] });
  expect(text).toContain(from);
  const wrong = await checkPlain(writers + text.replace(from!, to!));
  expect(wrong.verified).toEqual(['put', 'blank']);
  expect(wrong.messages).not.toEqual([]);
});

test.each([
  ['another part of a shared buffer', 'a.length > 0 && b.length > 1 && a !== b', 'a[0] === old(a[0])', 'b[1] = 1;'],
  ['a second name', 'b.length > 0', 'b[0] === 1', 'const c = b; b[0] = 1; c[0] = 2;'],
  ['a write past the end', 'b.length === 3', 'b[0] === 1', 'b[0] = 1; b[3] = 1;'],
  ['a negative index', 'b.length === 3', 'true', 'b[-1] = 1;'],
  ['a new array of numbers', 'true', 'true', 'const xs = [1, 2]; const c = new Uint8Array(xs); c[0] = 1;'],
  ['a new view of a buffer', 'b.length > 0', 'b[0] === 1', 'b[0] = 1; const c = new Uint8Array(b.buffer); c[0] = 2;'],
  ['subarray', 'b.length > 0', 'b[0] === 1', 'b[0] = 1; const c = b.subarray(0, 1); c[0] = 2;'],
  ['fill', 'b.length > 0', 'b[0] === 1', 'b[0] = 1; b.fill(0);'],
  ['a fill of shared memory', 'a.length > 3 && b.length > 3', 'a[0] === old(a[0])', 'b.fill(1, 1, 2);'],
  ['a source that does not fit', 'b.length === 3', 'true', 'b.set([1, 2], 2);'],
  ['an empty source past the end', 'b.length === 3', 'true', 'b.set([], 4);'],
  ['a negative offset', 'a.length === 3', 'true', 'a.set(a, -1);'],
  ['a source that shares memory', 'a.length === 3 && b.length === 5', 'b[2] === a[0]', 'b.set(a, 2);'],
  [
    'a contradiction',
    'b.length === 4',
    'false',
    'b.fill(1, 1, 3); const c = new Uint8Array(b.subarray(1)); b.set(c, 1); c.fill(3);',
  ],
])('a write to a typed array is refused: %s', async (_, requires, ensures, body) => {
  const { verified, messages } = await checkPlain(
    `/** @requires ${requires}\n * @ensures ${ensures} */\nexport function f(a: Uint8Array, b: Uint8Array): void { ${body} }`,
  );
  expect(verified).toEqual([]);
  expect(messages).not.toEqual([]);
});

test.each([
  [
    'every on a new array',
    `/** @requires Number.isSafeInteger(size) && 0 <= size && size <= 1000
 * @ensures result.every((x) => x === 0) */
export function f(size: number): Uint8Array { return new Uint8Array(size); }`,
    ['x === 0', 'x === 1'],
  ],
  [
    'forall in a loop',
    `import { forall, invariant } from '@verifyscript/core';
/** @ensures b.every((x) => x === 7) */
export function f(b: Uint8Array): void {
  for (let i = 0; i < b.length; i++) {
    invariant(0 <= i && i <= b.length);
    invariant(forall(0, i, (k) => b[k] === 7));
    b[i] = 7;
  }
}`,
    ['b[i] = 7', 'b[i] = i < 3 ? 7 : 6'],
  ],
  [
    'the elements that a write leaves',
    `/** @requires b.length > 2
 * @ensures b.every((x, i) => i === 2 || x === old(b[i])) */
export function f(b: Uint8Array): void { b[2] = 5; }`,
    ['i === 2', 'i === 1'],
  ],
  [
    'some in the code',
    `/** @requires b.length > 0
 * @ensures result */
export function f(b: Uint8Array): boolean { b[0] = 5; return b.some((x) => x === 5); }`,
    ['x === 5', 'x === 4'],
  ],
  [
    'a test before a write',
    `/** @requires b.length > 0
 * @ensures result === old(b.every((x) => x > 3)) */
export function f(b: Uint8Array): boolean { const r = b.every((x) => x > 3); b[0] = 5; return r; }`,
    ['return r', 'return b.every((x) => x > 3)'],
  ],
  [
    'an array that can share the memory',
    `/** @requires a.length > 0 && b.length > 0 && a.every((x) => x === 1)
 * @ensures a.every((x) => x === 1) */
export function f(a: Uint8Array, b: Uint8Array): void { b[0] = 1; }`,
    ['b[0] = 1', 'b[0] = 2'],
  ],
  [
    'an array of another kind',
    `/** @requires d.length > 1 && d.every((x) => x > 0)
 * @ensures d.every((x) => x > 0) */
export function f(d: Float64Array): void { d[1] = 0.5; }`,
    ['d[1] = 0.5', 'd[1] = NaN'],
  ],
  [
    'a swap by a pattern',
    `/** @requires b.length > 1
 * @ensures b.every((x, i) => x === old(b[i === 0 ? 1 : i === 1 ? 0 : i])) */
export function f(b: Uint8Array): void { [b[0], b[1]] = [b[1]!, b[0]!]; }`,
    ['[b[1]!, b[0]!]', '[b[1]!, b[1]!]'],
  ],
  [
    'a swap that a test follows',
    `/** @requires b.length === 2
 * @ensures result === old(b[1] === 5) */
export function f(b: Uint8Array): boolean { [b[0], b[1]] = [b[1]!, 0]; return b.some((x) => x === 5); }`,
    ['old(b[1] === 5)', 'old(b[0] === 5)'],
  ],
  [
    'a write through a second name',
    `/** @requires b.length > 0 && b.every((x) => x === 1)
 * @ensures b.every((x) => x === 1) */
export function f(b: Uint8Array): void { const c = b; c[0] = 1; }`,
    ['c[0] = 1', 'c[0] = 2'],
  ],
  [
    'a test through a second name',
    `/** @requires b.length > 0
 * @ensures result */
export function f(b: Uint8Array): boolean { const c = b; b[0] = 5; return c.some((x) => x === 5); }`,
    ['x === 5', 'x === 4'],
  ],
  [
    'a write in one arm',
    `/** @requires b.length > 0 && b.every((x) => x === 1)
 * @ensures b.every((x) => x === 1 || t) */
export function f(b: Uint8Array, t: boolean): void { if (t) b[0] = 2; else b[0] = 1; }`,
    ['else b[0] = 1', 'else b[0] = 3'],
  ],
  [
    'a write that an early return skips',
    `/** @ensures !t || b.every((x, i) => x === old(b[i])) */
export function f(b: Uint8Array, t: boolean): void {
  if (t) return;
  if (b.length > 0) b[0] = 9;
}`,
    ['if (t) return', 'if (!t) return'],
  ],
  [
    'some with a write in a loop',
    `/** @requires b.length > 3
 * @ensures b.some((x) => x === 9) */
export function f(b: Uint8Array): void { for (let i = 0; i < 3; i++) b[i] = 1; b[3] = 9; }`,
    ['b[3] = 9', 'b[2] = 9; b[2] = 1'],
  ],
])('a claim about all elements of a typed array that changes: %s', async (_, text, [from, to]) => {
  expect(await checkPlain(text)).toEqual({ verified: ['f'], messages: [] });
  expect(text).toContain(from);
  const wrong = await checkPlain(text.replace(from!, to!));
  expect(wrong.verified).toEqual([]);
  expect(wrong.messages.join()).toMatch(/Postcondition failed|Loop invariant not preserved/);
});

test.each([
  ['a write', 'b[0] = 7;', 'b[0] = 8;'],
  ['a swap', '[b[0], b[1]] = [b[1]!, b[0]!];', '[b[0], b[1]] = [b[1]!, 8];'],
])('a claim about all elements sees what a callee does: %s', async (_, right, wrong) => {
  const program = (body: string) => `/** @requires b.length > 1 */
export function change(b: Uint8Array): void { ${body} }
/** @requires b.length > 1 && b.every((x) => x === 7)
 * @ensures b.every((x) => x === 7) */
export function f(b: Uint8Array): void { change(b); }
/** @requires b.length > 1 && b.every((x) => x === 7)
 * @ensures result */
export function g(b: Uint8Array): boolean { change(b); return b.every((x) => x === 7); }`;
  expect(await checkPlain(program(right))).toEqual({ verified: ['change', 'f', 'g'], messages: [] });
  expect((await checkPlain(program(wrong))).verified).toEqual(['change']);
});

test('a callback that writes to a typed array is refused', async () => {
  const { verified, messages } = await checkPlain(`/** @requires b.length > 0 && b.every((x) => x === 7)
 * @ensures b.every((x) => x === 7) */
export function f(b: Uint8Array, xs: readonly number[]): void { xs.forEach((x) => { b[0] = x; }); }
/** @requires b.length > 0
 * @ensures b.every((x) => x === old(b[0])) */
export function g(b: Uint8Array): boolean { return b.every((x) => { b[0] = 1; return x > 0; }); }`);
  expect(verified).toEqual([]);
  expect(messages.length).toBeGreaterThan(1);
});

test('a function that writes to a typed array calls one with a quantifier over typed arrays', async () => {
  const program = (claim: string, more = '') => `
/** @ensures result === (a.length === b.length && forall(0, a.length, (i) => a[i] === b[i])) */
function same(a: Uint8Array, b: Uint8Array): boolean {
  if (a.length !== b.length) return false;
  /** @invariant i >= 0 && i <= a.length
   * @invariant forall(0, i, (k) => a[k] === b[k]) */
  for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) return false;
  return true;
}
/** @ensures result === (a.length >= prefix.length && prefix.every((x, i) => a[i] === x)) */
function starts(a: Uint8Array, prefix: readonly number[]): boolean {
  return a.length >= prefix.length && prefix.every((x, i) => a[i] === x);
}
/** @requires a.length > 0 && b.length > 0
 * @ensures ${claim} */
export function first(a: Uint8Array, b: Uint8Array, prefix: readonly number[]): Uint8Array {
  const out = new Uint8Array(4);
  if (same(a, b)) out[0] = 1;
  ${more}
  return out;
}`;
  const right = 'result[0] === 0 || a[0] === b[0]';
  expect(await checkPlain(program(right, 'if (starts(a, prefix)) out[1] = 1;'))).toEqual({
    verified: ['same', 'starts', 'first'],
    messages: [],
  });
  const wrong = await checkPlain(program('result[0] === 1 || a[0] !== b[0]'));
  expect(wrong).toEqual({ verified: ['same', 'starts'], messages: ['Postcondition failed'] });
});

test.each([
  [
    'a part that fill changes',
    `/** @requires b.length > 5
 * @ensures b.every((x, i) => x === (2 <= i && i < 5 ? 44 : old(b[i]))) */
export function f(b: Uint8Array): void { b.fill(300, 2, 5); }`,
    ['i < 5', 'i < 6'],
  ],
  [
    'a negative start',
    `/** @requires b.length > 5
 * @ensures b.every((x, i) => x === (i < b.length - 2 ? old(b[i]) : 1)) */
export function f(b: Uint16Array): void { b.fill(1, -2); }`,
    ['fill(1, -2)', 'fill(1, -1)'],
  ],
  [
    'slice',
    `/** @requires b.length === 4
 * @ensures result.length === 2 && result[0] === b[1] && result[1] === b[2] */
export function f(b: Uint8Array): Uint8Array { return new Uint8Array(b.subarray(1, 3)); }`,
    ['subarray(1, 3)', 'subarray(0, 2)'],
  ],
  [
    'a slice with an end before its start',
    `/** @ensures result.length === 0 */
export function f(b: Uint8Array): Uint8Array { const c = new Uint8Array(b); return c.slice(3, 2); }`,
    ['slice(3, 2)', 'slice(2, 3)'],
  ],
  [
    'a copy that a later write does not change',
    `/** @requires b.length > 2
 * @ensures result === old(b[1]) */
export function f(b: Uint8Array): number { const c = new Uint8Array(b); b[1] = 9; return c[1]!; }`,
    ['return c[1]!', 'return b[1]!'],
  ],
  [
    'a new array of a literal',
    `/** @ensures result.length === 3 && result[0] === 1 && result[1] === 0 && result[2] === 255 */
export function f(): Uint8Array { return new Uint8Array([1, 256, -1]); }`,
    ['result[1] === 0', 'result[1] === 256'],
  ],
  [
    'a returned slice',
    `/** @requires b.length === 4
 * @ensures result.length === 2 && result[1] === b[1] */
export function f(b: Uint8Array): Uint8Array { return b.slice(0, 2); }`,
    ['0, 2', '0, 3'],
  ],
  [
    'nested subarrays sharing writes and reads',
    `/** @requires b.length === 4
 * @ensures b[2] === 7 && b[3] === 8 && result === 8 */
export function f(b: Uint8Array): number { const a=b.subarray(1); const c=a.subarray(1,3); c.fill(7); b[3]=8; return c[1]!; }`,
    ['b[2] === 7', 'b[2] === 8'],
  ],
  [
    'a subarray of a new allocation',
    `/** @ensures result === 9 */
export function f(): number { const b=new Uint8Array(3); const a=b.subarray(-2); b.set([9],1); return a[0]!; }`,
    ['[9],1', '[9],2'],
  ],
  [
    'two views of a buffer',
    `/** @requires b.byteLength > 0
 * @ensures result === 8 */
export function f(b: ArrayBuffer): number { const a=new Uint8Array(b); const c=new Uint8Array(b); a[0]=8; return c[0]!; }`,
    ['a[0]=8', 'a[0]=9'],
  ],
  [
    'set with a literal',
    `/** @requires b.length > 3
 * @ensures b[0] === old(b[0]) && b[1] === 7 && b[2] === 8 && b[3] === old(b[3]) */
export function f(b: Uint8Array): void { b.set([7, 8], 1); }`,
    ['8], 1', '8], 2'],
  ],
  [
    'set with an array that can share the memory',
    `/** @requires a.length === 3 && b.length === 5
 * @ensures b[2] === old(a[0]) && b[4] === old(a[2]) */
export function f(a: Uint8Array, b: Uint8Array): void { b.set(a, 2); }`,
    ['b[4] === old(a[2])', 'b[4] === a[2]'],
  ],
])('a typed array is filled or copied: %s', async (_, text, [from, to]) => {
  expect(await checkPlain(text)).toEqual({ verified: ['f'], messages: [] });
  expect(text).toContain(from);
  const wrong = await checkPlain(text.replace(from!, to!));
  expect(wrong.verified).toEqual([]);
  expect(wrong.messages).not.toEqual([]);
});

test('a Buffer cannot be passed to a Uint8Array parameter', async () => {
  const report = await check(
    `
    function size(b: Uint8Array): number
      ensures result === b.length;
    { return b.length; }
    export function caller(b: Buffer): number
      ensures result === b.length;
    { return size(b); }`,
    'node',
  );
  expect(report.diagnostics.map((d) => d.message)).toEqual([expect.stringContaining('Buffer.slice')]);
  expect(report.verified).not.toContain('caller');
});

test.each([
  'const c = b.slice(); b[0] = 1; return c[0]!;',
  'const c = b.slice(); c[0] = 1; return b[0]!;',
  'const alias = b; const c = alias.slice(); a.fill(1); return c[0]!;',
  'b.fill(1, -1); return 0;',
  'b.fill(1, 0, 5); return 0;',
])('refuses behavior that differs for a Buffer: %s', async (body) => {
  const result = await checkPlain(`/** @requires b.length === 4
   * @ensures true */
  export function f(a: Uint8Array, b: Uint8Array): number { ${body} }`);
  expect(result).toEqual({
    verified: [],
    messages: [expect.stringContaining(body.startsWith('b.fill') ? 'Buffer.fill' : 'Buffer.slice')],
  });
});

test('a slice can be read when no write can change its bytes', async () => {
  expect(
    await checkPlain(`/** @requires b.length === 4
   * @ensures result === b[1] */
  export function f(b: Uint8Array): number { const c = b.slice(1); return c[0]!; }`),
  ).toEqual({ verified: ['f'], messages: [] });
});

test('a slice of a parameter cannot escape as a fresh copy', async () => {
  const result = await checkPlain(`/** @ensures result.length === b.length */
    export function f(b: Uint8Array): Uint8Array { return b.slice(); }
    /** @requires b.length > 0
     * @ensures result === old(b[0]) */
    export function caller(b: Uint8Array): number { const copy=f(b); b[0]=1; return copy[0]!; }`);
  expect(result.verified).not.toContain('caller');
  expect(result.messages).toContainEqual(expect.stringContaining('new Uint8Array(bytes.subarray(start, end))'));
});

test('a fresh Uint8Array clamps fill positions and copies sliced bytes', async () => {
  expect(
    await checkPlain(`/** @ensures result === 7 */
    export function f(): number {
      const b = new Uint8Array(2);
      b.fill(7, -1, 3);
      const c = b.slice(1);
      b[1] = 0;
      return c[0]!;
    }`),
  ).toEqual({ verified: ['f'], messages: [] });
});

test('pushing to an ordinary array cannot grow a typed array parameter', async () => {
  await expectProofPair({
    source: `/**
 * @requires input.length === 4 && out.length <= 1000
 * @ensures target: input.length === 4
 */
export function subject(input: Uint16Array, out: number[]): void {
  out.push(input[0]!);
}`,
    property: 'input.length === 4',
    replacement: 'input.length === 5',
    witness: { 'input.length': '4' },
  });
});

test('two ordinary parameters can still alias beside a typed array', async () => {
  await expectProofPair({
    source: `/**
 * @requires a.length === 4 && b.length === 4 && view.length === 4
 * @ensures target: b.length === 4 || b.length === 5
 */
export function subject(a: number[], b: number[], view: Uint16Array): void {
  a.push(view[0]!);
}`,
    property: 'b.length === 4 || b.length === 5',
    replacement: 'b.length === 4',
    witness: { 'alias.a.b': 'true', 'b.length': '4' },
  });
});

test.each(['Uint8Array', 'Int8Array', 'Uint8ClampedArray'])('%s byte length guards an element read', async (type) => {
  await expectProofPair({
    source: `/** @ensures target: result === data.length */
    export function subject(data: ${type}): number {return data.byteLength;}
    /** @ensures implies(result, data.length >= 2) */
    export function startsWithTwo(data: ${type}): boolean {
      if(data.byteLength < 2) return false;
      return data[0] === 1 && data[1] === 2;
    }`,
    property: 'result === data.length',
    replacement: 'result > data.length',
    witness: {},
  });
});
