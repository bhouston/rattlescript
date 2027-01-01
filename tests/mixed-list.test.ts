import { test } from 'vitest';
import { expectProofPair } from './proof-pair.js';
test('a dynamic table lookup distinguishes a numeric entry from its text', async () => {
  await expectProofPair({
    source: `const PATH = ["counterexample", "action", "element", 1, "context"];
/** @requires Number.isInteger(depth) && depth <= 100
 * @ensures depth >= 0 || result === -1
 * @ensures target: implies(depth === 3 && step === "1", result === -1) */
export const subject = (depth: number, step: string | number) => (depth >= 0 && PATH[depth] === step ? depth + 1 : -1);`,
    property: 'implies(depth === 3 && step === "1", result === -1)',
    replacement: 'implies(depth === 3 && step === "1", result === 4)',
    witness: { depth: '3' },
  });
});
