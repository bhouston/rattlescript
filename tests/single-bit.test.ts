import { test } from 'vitest';
import { expectProofPair } from './proof-pair.js';

const property = 'n <= 1 || (n & 1) === 0 || !result';
const valid = 'Number.isSafeInteger(n) && 0 <= n && n <= 4294967295';
const source = (requires: string, claim: string) => `/** @requires ${requires}
 * @ensures target: ${claim} */
export function subject(n: number) { return (n & (n-1)) === 0 && n !== 0; }`;

test('an odd unsigned word greater than one has another set bit', async () => {
  await expectProofPair({
    source: source(valid, property),
    property,
    replacement: 'n < 1 || (n & 1) === 0 || !result',
    witness: { n: '1' },
  });
});

test.each(['1.5', '4294967297'])('the single-bit test also accepts %s outside the guard', async (n) => {
  await expectProofPair({
    source: source('n === ' + n, 'result'),
    property: 'result',
    replacement: property,
    witness: { n },
  });
});
