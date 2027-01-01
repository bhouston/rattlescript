import { test } from 'vitest';
import { expectProofPair } from './proof-pair.js';

test('a forEach store keeps the Map size but can change a value reached through another reference', async () => {
  await expectProofPair({
    name: 'PoolGroup.clear',
    property: 'this.pools.size === old(this.pools.size)',
    replacement: 'Object.is(other.size, old(other.size))',
    witness: {},
    source: `export class Pool {
  size: number = 0;
}

export class PoolGroup {
  private readonly pools: Map<string, Pool> = new Map();

  /** @ensures target: this.pools.size === old(this.pools.size) */
  clear(other: Pool): void {
    this.pools.forEach(pool => { pool.size = 0; });
  }
}`,
  });
});
