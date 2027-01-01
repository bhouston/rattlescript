import { test } from 'vitest';
import { expectProofPair } from './proof-pair.js';

test('shorten a parameter by one when nonempty', async () => {
  await expectProofPair({
    source: `/** @ensures target: arr.length <= old(arr.length) */
export function subject(arr: number[]): void {
  if (arr.length > 0) arr.length = arr.length - 1;
}`,
    property: 'arr.length <= old(arr.length)',
    replacement: 'arr.length === old(arr.length)',
    witness: {},
  });
});

test('shorten a local array in a loop', async () => {
  await expectProofPair({
    source: `/** @ensures target: implies(text === '', result.length === 0) */
export function subject(text: string): string[] {
  const words: string[] = [];
  const chars: string[] = [];
  for (let i = 0; i < text.length; i++) {
    if (text[i] === ' ') {
      words.push(chars.join(''));
      chars.length = 0;
    } else {
      chars.push(text[i]);
    }
  }
  return words;
}`,
    property: "implies(text === '', result.length === 0)",
    replacement: "implies(text === '', result.length === 1)",
    witness: {},
  });
});
