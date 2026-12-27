import { node } from './platforms.js';
import { Buffer } from 'node:buffer';
import * as crypto from 'node:crypto';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { SocketAddress } from 'node:net';
import * as os from 'node:os';
import { join } from 'node:path';
import { afterAll, expect, test } from 'vitest';
import { compile, verify } from '../packages/core/src/verify.js';

const dir = mkdtempSync(join(os.tmpdir(), 'rattlescript-node-'));
afterAll(() => rmSync(dir, { recursive: true, force: true }));

function fixture(code: string) {
  const path = join(dir, 'node.rts');
  writeFileSync(path, code);
  return path;
}

async function load(code: string) {
  const report = await compile([fixture(code)], { compilerOptions: node });
  expect(report.diagnostics).toEqual([]);
  return import(/* @vite-ignore */ 'data:text/javascript,' + encodeURIComponent(report.outputs[0].javascript));
}

test('signed reads preserve both endpoints for each width and byte order', async () => {
  const widths = [1, 2, 3, 4, 5, 6];
  for (const order of ['BE', 'LE'] as const) {
    const read = await load(
      widths
        .map((width) => {
          const bound = 2 ** (width * 8 - 1);
          return `
        export function last${width}(b: Buffer): int
          requires b.length >= ${width};
          ensures -${bound} <= result && result <= ${bound - 1};
        { return b.readInt${order}(b.length - ${width}, ${width}); }
      `;
        })
        .join('\n'),
    );
    for (const width of widths) {
      const bound = 2 ** (width * 8 - 1);
      const bytes = Buffer.alloc(width + 1);
      for (const value of [-bound, bound - 1]) {
        bytes[`writeInt${order}`](value, 1, width);
        expect(read[`last${width}`](bytes)).toBe(value);
      }
    }
  }
});

test('64-bit reads return bigint and fixed-width Uint aliases share byte semantics', async () => {
  const { signed, unsigned, aliases } = await load(`
    export function signed(b: Buffer): bigint
      requires b.length >= 8;
      ensures -9223372036854775808n <= result && result <= 9223372036854775807n;
    { return b.readBigInt64LE(b.length - 8); }
    export function unsigned(b: Buffer): bigint
      requires b.length >= 8;
      ensures 0n <= result && result <= 18446744073709551615n;
    { return b.readBigUint64BE(0); }
    export function aliases(b: Buffer): int
      requires b.length >= 4;
      ensures result === b.readUInt32BE(0);
    { return b.readUint32BE(0); }
  `);
  const bytes = Buffer.alloc(8, 255);
  expect(unsigned(bytes)).toBe(2n ** 64n - 1n);
  expect(aliases(bytes)).toBe(4294967295);
  bytes.fill(0);
  bytes[7] = 128;
  expect(signed(bytes)).toBe(-(2n ** 63n));
});

test('a byte search result can guard an access, including a negative relative index', async () => {
  const { match, empty } = await load(`
    export function match(b: Buffer): int
      ensures -1 <= result && result <= 255;
    {
      const i = b.lastIndexOf(255);
      if (i === -1) return -1;
      return b.at(i - b.length);
    }
    export function empty(b: Buffer): boolean
      requires b.length === 0;
      ensures result;
    { return b.indexOf(0) === -1 && !b.includes(0); }
  `);
  expect(match(Buffer.from([0, 255, 7]))).toBe(255);
  expect(match(Buffer.from([0, 7]))).toBe(-1);
  expect(empty(Buffer.alloc(0))).toBe(true);
});

test('Node module objects and socket addresses supply bounds to callers', async () => {
  const { pick, workers, port } = await load(`
    export function pick(c: NodeCrypto, b: Buffer): int
      requires 1 <= b.length && b.length < 281474976710656;
      ensures 0 <= result && result <= 255;
    { return b[c.randomInt(0, b.length)]; }
    export function workers(os: NodeOS): int
      ensures result >= 1;
    { return os.availableParallelism(); }
    export function port(address: SocketAddress): int
      ensures 0 <= result && result <= 65535;
    { return address.port; }
  `);
  expect(pick(crypto, Buffer.from([51]))).toBe(51);
  expect(workers(os)).toBeGreaterThan(0);
  expect(port(new SocketAddress({ port: 65535 }))).toBe(65535);
});

test('rejects invalid widths, offsets, relative indices, byte values and random ranges', async () => {
  const file = fixture(`
    function short(b: Buffer): bigint
      requires b.length === 7;
    { return b.readBigUInt64LE(0); }
    function zero(b: Buffer): int { return b.readIntLE(0, 0); }
    function long(b: Buffer): int { return b.readIntBE(0, 7); }
    function negative(b: Buffer): int { return b.readUintLE(-1, 2); }
    function empty(b: Buffer): int
      requires b.length === 0;
    { return b.at(-1); }
    function byte(b: Buffer): boolean { return b.includes(256); }
    function reversed(c: NodeCrypto): int { return c.randomInt(3, 3); }
    function wide(c: NodeCrypto): int { return c.randomInt(0, 281474976710656); }
  `);
  const report = await verify([file], { compilerOptions: node });
  expect(report.verified).toEqual([]);
  expect(report.diagnostics.map((d) => d.message)).toEqual(
    [
      'Buffer.readBigUInt64LE',
      'Buffer.readIntLE',
      'Buffer.readIntBE',
      'Buffer.readUintLE',
      'Buffer.at',
      'Buffer.includes',
      'NodeCrypto.randomInt',
      'NodeCrypto.randomInt',
    ].map((name) => 'Precondition failed calling ' + name),
  );
});
