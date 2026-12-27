import { node, platform, packErrors } from './platforms.js';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, expect, test } from 'vitest';
import { verify } from '../packages/core/src/verify.js';

const dir = mkdtempSync(join(tmpdir(), 'rattlescript-platform-'));
afterAll(() => rmSync(dir, { recursive: true, force: true }));

function fixture(name: string, code: string) {
  const path = join(dir, name);
  writeFileSync(path, code);
  return path;
}

test('proves both platform examples with explicit packs', async () => {
  const report = await verify(['examples/platform/canvas.rts', 'examples/platform/buffer.rts'], {
    compilerOptions: platform,
  });
  expect(report.diagnostics).toEqual([]);
  expect(report.verified.toSorted()).toEqual(['readUInt24LE', 'rightAlignedX']);
}, 30_000);

test('does not silently load the Node pack', async () => {
  const report = await verify(['examples/platform/buffer.rts']);
  expect(report.verified).toEqual([]);
  expect(report.diagnostics.length).toBeGreaterThan(0);
});

test('rejects a read one byte beyond the last valid offset', async () => {
  const source = fixture(
    'past-end.rts',
    `
    export function pastEnd(bytes: Buffer): number {
      return bytes.readUInt8(bytes.length);
    }`,
  );
  const report = await verify([source], { compilerOptions: node });
  expect(report.verified).toEqual([]);
  expect(report.diagnostics[0]?.message).toBe('Read out of bounds: readUInt8');
});

test.each([
  ['readUInt8', 1, 255],
  ['readUInt16BE', 2, 65535],
  ['readUInt16LE', 2, 65535],
  ['readUInt32BE', 4, 4294967295],
  ['readUInt32LE', 4, 4294967295],
] as const)('checks the last legal %s read and its result range', async (method, width, max) => {
  const source = fixture(
    'boundary.rts',
    `
    export function last(bytes: Buffer): int
      requires bytes.length >= ${width};
      ensures 0 <= result && result <= ${max};
    {
      return bytes.${method}(bytes.length - ${width});
    }`,
  );
  expect(await verify([source], { compilerOptions: node })).toEqual({ verified: ['last'], diagnostics: [] });
});

test('requires enough bytes for the entire read', async () => {
  const source = fixture(
    'short.rts',
    `
    export function truncated(bytes: Buffer): number
      requires bytes.length === 3;
    {
      return bytes.readUInt32LE(0);
    }`,
  );
  const report = await verify([source], { compilerOptions: node });
  expect(report.diagnostics[0]?.message).toBe('Read out of bounds: readUInt32LE');
});

test('accepts an explicit local declaration file and uses both endpoints', async () => {
  const pack = fixture(
    'sensor.d.ts',
    `
    interface Sensor {
      /** @range 0 100 */
      readonly humidity: number;
    }`,
  );
  const source = fixture(
    'sensor.rts',
    `
    export function deficit(sensor: Sensor): int
      ensures 0 <= result && result <= 100;
    {
      return 100 - sensor.humidity;
    }`,
  );
  expect(await verify([source, pack])).toEqual({ verified: ['deficit'], diagnostics: [] });
});

test.each([
  ['/** @range 5 4 */\nreadonly count: number;', /Invalid safe integer range/],
  ['/** @range 0 9007199254740992 */\nreadonly count: number;', /Invalid safe integer range/],
  ['/** @range 0 255 */\ncount: number;', /Expected readonly/],
  ['/** @range 0 255\n * @reads 0 */\nread(offset: number): number;', /Expected @reads/],
  ['/** @range 0 255\n * @reads 1 */\nread(offset: number): number;', /nonnegative length/],
] as const)('rejects a malformed pack member %s', async (member, reason) => {
  const pack = fixture('invalid.d.ts', `interface Invalid {\n${member}\n}`);
  expect(await packErrors(pack)).toMatch(reason);
});

test('verifies pixel clamping with a typed array and Math functions', async () => {
  expect(await verify(['examples/platform/pixel.rts'])).toEqual({
    verified: ['adjustChannel'],
    diagnostics: [],
  });
});

test('uses exact integer semantics for Math in contracts', async () => {
  const source = fixture(
    'math.rts',
    `
    export function magnitude(x: number): number
      ensures result === Math.max(-x, x);
      ensures result === Math.abs(x);
    {
      assert Math.floor(x) === Math.ceil(x) && Math.round(x) === Math.trunc(x);
      return x * Math.sign(x);
    }`,
  );
  expect((await verify([source], { numericMode: 'safe-integer' })).diagnostics).toEqual([]);
});

test('never applies global Math semantics to a shadowing parameter', async () => {
  const source = fixture(
    'shadow.rts',
    `
    export function shadow(Math: Math, x: number): number {
      return Math.abs(x);
    }`,
  );
  expect((await verify([source])).verified).toEqual([]);
});

test('checks typed array indices and signed element ranges', async () => {
  const source = fixture(
    'samples.rts',
    `
    export function signed(samples: Int16Array): int
      requires samples.length > 0;
      ensures -32768 <= result && result <= 32767;
    { return samples[0]; }
    export function bad(samples: Int16Array): int { return samples[samples.length]; }`,
  );
  const report = await verify([source]);
  expect(report.verified).toEqual(['signed']);
  expect(report.diagnostics[0].message).toMatch(/out of bounds/);
});
