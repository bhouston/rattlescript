import { test } from 'vitest';
import { expectProofPair } from './proof-pair.js';

test('a method can use the length of a slice after checking for undefined', async () => {
  await expectProofPair({
    name: 'Pages.take',
    property: 'implies(result !== undefined, result.length > limit)',
    replacement: 'implies(result !== undefined, result.length <= limit)',
    witness: {},
    source: `export class Pages {
  private readonly rows: number[] = []

  /**
   * @ensures target: implies(result !== undefined, result.length > limit)
   */
  take(limit: number): number[] | undefined {
    const items = this.rows.slice(0, limit + 1)
    return items.length > limit ? items : undefined
  }
}
`,
  });
});
