import { test } from 'vitest';
import { expectProofPair } from './proof-pair.js';

test.each([
  [
    `/** @ensures target: implies(text === '', result === '') */
export function subject<T extends string>(text: T): Capitalize<T> {
  return (text.charAt(0).toUpperCase() + text.slice(1)) as Capitalize<T>;
}`,
    "implies(text === '', result === '')",
  ],
  [
    `/** @ensures target: implies(text === '', result === '') */
export function subject<T extends string = string>(text?: T): Uppercase<T> {
  return (text ?? '').toUpperCase() as Uppercase<T>;
}`,
    "implies(text === '', result === '')",
  ],
  [
    `/** @ensures target: text !== 'a' || result === 'A' */
export function subject<T extends string>(text: T): string extends T ? string : Uppercase<T> {
  return text.toUpperCase() as string extends T ? string : Uppercase<T>;
}`,
    "text !== 'a' || result === 'A'",
  ],
])('verify string contracts on %s', async (source, property) => {
  await expectProofPair({ source, property, replacement: `!(${property})`, witness: {} });
});
