import { test } from 'vitest';
import { expectProofPair } from './proof-pair.js';

const curve = `export class Curve {
  private length = 1
  /** @ensures target: implies(distance !== null, Object.is(result, distance)) */
  target(u: number, distance: number | null = null): number {
    return distance ?? u * this.length
  }
}`;

test('a scalar method input includes both null and the supplied value', async () => {
  await expectProofPair({
    source: curve,
    name: 'Curve.target',
    property: 'implies(distance !== null, Object.is(result, distance))',
    replacement: 'distance !== null',
    witness: { distance: 'null' },
  });
});

test('omitting a method argument supplies its null default', async () => {
  await expectProofPair({
    source: `export class Curve {
      target(distance: number | null = null): number { return distance ?? 7; }
      /** @ensures target: result === 7 */
      call(): number { return this.target(); }
    }`,
    name: 'Curve.call',
    property: 'result === 7',
    replacement: 'result !== 7',
    witness: {},
  });
});
