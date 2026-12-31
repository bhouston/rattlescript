import { test } from 'vitest';
import { expectProofPair } from './proof-pair.js';

test.each(['Intl.Segmenter', 'Intl.NumberFormat'])('test for an omitted %s', async (type) => {
  await expectProofPair({
    source: `/** @ensures target: result === (segmenter === undefined) */
export function subject(segmenter?: ${type}): boolean { return segmenter === undefined; }`,
    property: 'result === (segmenter === undefined)',
    replacement: '!result',
    witness: { segmenter: 'undefined' },
  });
});

test('distinguish an error from a string without inspecting fields', async () => {
  await expectProofPair({
    source: `/** @ensures target: result === (typeof error === 'string') */
export function subject(error: string | Error): boolean { return typeof error === 'string'; }`,
    property: "result === (typeof error === 'string')",
    replacement: '!result',
    witness: {},
  });
});
