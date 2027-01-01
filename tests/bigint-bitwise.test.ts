import { test } from 'vitest';
import { expectProofPair } from './proof-pair.js';

test.each(['|', '^'])('BigInt %s keeps every bit', async (op) => {
  await expectProofPair({
    source: `/** @requires left >= 0n && right >= 0n
 * @ensures target: result >= 0n */
export const subject = (left: bigint, right: bigint) => left ${op} right;`,
    property: 'result >= 0n',
    replacement: 'left !== 7n || right !== 3n || result === 0n',
    witness: { left: '7', right: '3' },
  });
  const x = -(2n ** 75n) + 31n;
  const y = 23n;
  const property = `result === ${op === '|' ? x | y : x ^ y}n`;
  await expectProofPair({
    source: `/** @requires a === ${x}n && b === ${y}n
 * @ensures target: ${property} */
export function subject(a: bigint, b: bigint): bigint { a ${op}= b; return a; }`,
    property,
    replacement: 'result >= 0n',
    witness: { a: String(x), b: String(y) },
  });
});
