import { packErrors, platforms } from './platforms.js';
import { getContext } from '../packages/core/src/engine.js';
import { decode } from '../packages/core/src/bytes.js';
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
  expect((await checkIndex('')).diagnostics[0]?.message).toBe('Read out of bounds: indexed read');
});
