import { test } from 'vitest';
import { expectProofPair } from './proof-pair.js';

test('an array of records in Index.withNew', async () => {
  await expectProofPair({
    name: 'Index.withNew',
    property: 'result === 2',
    replacement: 'result === 1',
    witness: {},
    source: `type Claim = { readonly id: string; readonly size: number }

export class Index {
  private readonly claims: readonly Claim[]

  constructor(claims: readonly Claim[]) {
    this.claims = claims
  }

  /** @ensures result >= 0 */
  count(): number {
    return this.claims.length
  }

  /** @ensures target: result === 2 */
  withNew(claim: Claim): number {
    return new Index([claim]).count() + 1
  }
}
`,
  });
});
test('an array of records in Index.add', async () => {
  await expectProofPair({
    name: 'Index.add',
    property: 'Object.is(this.total, claims.length)',
    replacement: '!Object.is(this.total, claims.length)',
    witness: {},
    source: `type Claim = { readonly id: string; readonly size: number }

export class Index {
  total = 0

  /** @ensures target: Object.is(this.total, claims.length) */
  add(...claims: readonly Claim[]): void {
    this.total = claims.length
  }
}
`,
  });
});
