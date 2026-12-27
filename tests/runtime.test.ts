import { platforms } from './platforms.js';
import { Buffer } from 'node:buffer';
import { expect, test } from 'vitest';
import { compile } from '../packages/core/src/verify.js';

async function load(name: string, pack: keyof typeof platforms) {
  const report = await compile([`examples/platform/${name}.rts`], { compilerOptions: platforms[pack] });
  expect(report.diagnostics).toEqual([]);
  expect(report.outputs).toHaveLength(1);
  const source = report.outputs[0].javascript;
  return import(/* @vite-ignore */ 'data:text/javascript,' + encodeURIComponent(source));
}

test('emitted buffer decoder agrees with Node for every valid offset', async () => {
  const { readUInt24LE } = await load('buffer', 'node');
  for (const bytes of [
    Buffer.alloc(3),
    Buffer.alloc(3, 255),
    Buffer.from([0xff, 0x12, 0x34, 0x56, 0, 0x80, 0xff, 0xff]).subarray(1),
    Buffer.from(Array.from({ length: 256 }, (_, i) => i)),
  ]) {
    for (let offset = 0; offset <= bytes.length - 3; offset++) {
      expect(readUInt24LE(bytes, offset)).toBe(bytes.readUIntLE(offset, 3));
    }
  }
});

test('emitted pixel adjustment agrees with native clamped byte conversion', async () => {
  const { adjustChannel } = await load('pixel', 'es');
  const rgb = Uint8Array.from({ length: 256 }, (_, i) => i);
  for (const amount of [-255, -128, -1, 0, 1, 128, 255]) {
    const actual = Array.from(rgb, (_, i) => adjustChannel(rgb, i, amount));
    const expected = Uint8ClampedArray.from(rgb, (value) => value + amount);
    expect(actual).toEqual([...expected]);
  }
});

test('emitted canvas placement aligns the right edge on structural dimension fixtures', async () => {
  const { rightAlignedX } = await load('canvas', 'dom');
  // Only the two modeled fields are needed. No browser or rendering context is involved.
  for (const width of [1, 2, 640, 1920, 4294967295]) {
    const canvas = { width, height: 480 };
    for (const image of [{ width: 1, height: 1 }, { width: Math.ceil(width / 2), height: 240 }, { ...canvas }]) {
      const x = rightAlignedX(canvas, image);
      expect(x).toBeGreaterThanOrEqual(0);
      expect(x + image.width).toBe(width);
    }
  }
});
