import { test } from 'vitest';
import { expectProofPair } from './proof-pair.js';

test('satisfies preserves the returned value even when the type permits another value', async () => {
  await expectProofPair({
    source: `type Direction = 'LR' | 'TB';
/** @ensures target: result === 'LR' */
export function subject(): Direction { return 'LR' satisfies Direction; }`,
    property: "result === 'LR'",
    replacement: "result === 'TB'",
    witness: {},
  });
});
