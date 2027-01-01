import { test } from 'vitest';
import { expectProofPair } from './proof-pair.js';

test('a typed array alias retains the view length', async () => {
  await expectProofPair({
    source: `export type Noise = Float32Array;
    /** @ensures target: result === lut.length */
    export function subject(lut: Noise): number { return lut.length; }`,
    property: 'result === lut.length',
    replacement: 'result !== lut.length',
    witness: {},
  });
});

test('a project interface named Float32Array keeps its own fields through an alias', async () => {
  await expectProofPair({
    source: `interface Float32Array { readonly length: string }
    type Noise = Float32Array;
    /** @ensures target: result === lut.length */
    export function subject(lut: Noise): string { return lut.length; }`,
    property: 'result === lut.length',
    replacement: 'result !== lut.length',
    witness: {},
  });
});

test('a default reads the byte length of an earlier typed array', async () => {
  await expectProofPair({
    source: `/**
 * @requires Number.isFinite(remaining)
 * @ensures target: result >= 0
 */
export function subject(bytes: Uint8Array, offset: number, remaining = bytes.byteLength - offset): number {
  return Math.max(0, remaining);
}`,
    property: 'result >= 0',
    replacement: 'result < 0',
    witness: {},
  });
});
