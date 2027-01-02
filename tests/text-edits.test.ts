import { expect, test } from 'vitest';
import { applyEdits, compose, TextBuilder } from '../packages/core/src/text-edits.js';

test('edits at one offset retain order and a deletion maps its boundary past the removed text', () => {
  const first = applyEdits('a😀bc', [
    { start: 3, end: 3, text: '++' },
    { start: 3, end: 4, text: '-' },
  ]);
  expect(first.text).toBe('a😀++-c');
  const second = applyEdits(first.text, [{ start: 4, end: 6, text: '' }]);
  const result = compose(first, second);
  expect(result.text).toBe('a😀+c');
  expect([0, 1, 2, 3, 4, 5].map(result.origin)).toEqual([0, 1, 2, 3, 4, 5]);
  expect(first.origin(5)).toBe(3);
  expect(first.origin(6)).toBe(4);
});

test('copied fragments keep relative offsets and inserted syntax points to its tag', () => {
  const output = new TextBuilder();
  output.copy('ab', 7);
  output.append('()', 3);
  output.copy('cd', 1);
  const result = output.finish();
  expect([0, 1, 2, 3, 4, 5, 6].map(result.origin)).toEqual([7, 8, 3, 3, 1, 2, 3]);
});
