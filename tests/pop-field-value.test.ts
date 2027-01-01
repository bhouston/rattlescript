import { test } from 'vitest';
import { expectProofPair } from './proof-pair.js';

test('empty pop is undefined and cannot match the supplied character', async () => {
  await expectProofPair({
    source: `export class Brackets {
  private ends: string[] = [];
  /** @ensures target: implies(old(this.ends.length) === 0, !result) */
  close(c: string): boolean { return this.ends.pop() === c; }
}`,
    name: 'Brackets.close',
    property: 'implies(old(this.ends.length) === 0, !result)',
    replacement: 'implies(old(this.ends.length) === 0, result)',
    witness: {},
  });
});

test('pop reads the last cell before shortening the array', async () => {
  await expectProofPair({
    source: `export class Stack {
  items: number[] = [];
  /** @requires this.items.length > 0
   * @ensures this.items.length === old(this.items.length) - 1
   * @ensures target: Object.is(result, old(this.items[this.items.length - 1])) */
  take(): number { return this.items.pop()!; }
}`,
    name: 'Stack.take',
    property: 'Object.is(result, old(this.items[this.items.length - 1]))',
    replacement: '!Object.is(result, old(this.items[this.items.length - 1]))',
    witness: {},
  });
});
