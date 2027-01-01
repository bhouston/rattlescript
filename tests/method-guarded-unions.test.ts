import { test } from 'vitest';
import { expectProofPair } from './proof-pair.js';

test('a typeof test distinguishes number and text', async () => {
  await expectProofPair({
    source: `export class Clip {
      private count = 0
      /** @ensures target: implies(typeof end !== 'string', Object.is(result, end)) */
      resolve(start: number, end: number | string): number {
        if (typeof end !== 'string') return end;
        return start + parseFloat(end);
      }
    }`,
    property: "implies(typeof end !== 'string', Object.is(result, end))",
    replacement: "implies(typeof end !== 'string', !Object.is(result, end))",
    name: 'Clip.resolve',
    witness: {},
  });
});

test('an array guard runs on the same value in the contract and the body', async () => {
  await expectProofPair({
    source: `export class Clip { duration = 0; }
    export class Track {
      private count = 0
      /** @ensures target: implies(Array.isArray(node), Object.is(this.count, old(this.count))) */
      add(node: Clip | Array<Clip>): this {
        if (!Array.isArray(node)) this.count++;
        return this;
      }
    }`,
    property: 'implies(Array.isArray(node), Object.is(this.count, old(this.count)))',
    replacement: 'implies(Array.isArray(node), !Object.is(this.count, old(this.count)))',
    name: 'Track.add',
    witness: {},
  });
});
