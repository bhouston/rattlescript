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

test('a nullable array getter preserves the presence of its field', async () => {
  await expectProofPair({
    name: 'Stroke.getLineDash',
    property: '(result === null) === (this.lineDash_ === null)',
    replacement: '(result === null) !== (this.lineDash_ === null)',
    witness: {},
    source: `export class Stroke {
  private lineDash_: number[] | null = null;
  /** @ensures target: (result === null) === (this.lineDash_ === null) */
  getLineDash(): number[] | null {
    return this.lineDash_;
  }
}`,
  });
});

test('unknown parameters can be undefined even if the caller must supply them', async () => {
  await expectProofPair({
    name: 'Store.present',
    source: `export class Store {
      /** @ensures target: result === (value !== undefined) */
      present(value: unknown): boolean { return value !== undefined; }
    }`,
    property: 'result === (value !== undefined)',
    replacement: 'result',
    witness: { value: 'undefined' },
  });
});
