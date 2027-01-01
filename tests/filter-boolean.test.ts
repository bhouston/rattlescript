import { test, expect } from 'vitest';
import { expectProofPair } from './proof-pair.js';
import { checker } from './adversarial-helpers.js';
const check = checker('vs-filter-');
test('filter(Boolean) keeps only nonempty strings', async () => {
  await expectProofPair({
    source: `/**
 * @ensures result.length <= words.length
 * @ensures target: implies(words.length === 1 && words[0] === "", result.length === 0)
 */
export const subject = (words: readonly string[]): string[] => words.filter(Boolean);`,
    property: 'implies(words.length === 1 && words[0] === "", result.length === 0)',
    replacement: 'implies(words.length === 1 && words[0] === "", result.length === 1)',
    witness: {},
  });
});
test('a shadowing predicate is not the global Boolean', async () => {
  const report = await check(
    `function Boolean(word:string): boolean { return true; }
/** @ensures implies(words.length === 1 && words[0] === "", result.length === 0) */
export const subject = (words: readonly string[]): string[] => words.filter(Boolean);`,
    {},
    'ts',
  );
  expect(report.diagnostics.map((d) => d.message)).toContainEqual(expect.stringContaining('Postcondition failed'));
});
