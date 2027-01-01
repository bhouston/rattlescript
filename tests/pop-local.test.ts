import { test } from 'vitest';
import { expectProofPair } from './proof-pair.js';

test('pop can remove a trailing empty line from a split', async () => {
  await expectProofPair({
    source: `/** @ensures target: result.length <= text.length + 1 */
export function subject(text: string): string[] {
  const lines = text.split('\\n');
  if (lines[lines.length - 1] === '') lines.pop();
  return lines;
}`,
    property: 'result.length <= text.length + 1',
    replacement: 'result.length > text.length + 1',
    witness: {},
  });
});

test('empty pop is a no-op and a later push replaces the removed element', async () => {
  await expectProofPair({
    source: `/** @ensures target: result.length === 1 && result[0] === 'new' */
export function subject(): string[] {
  const items = ['old'];
  items.pop();
  items.pop();
  items.push('new');
  return items;
}`,
    property: "result.length === 1 && result[0] === 'new'",
    replacement: "result[0] === 'old'",
    witness: {},
  });
});
