import { test } from 'vitest';
import { expectProofPair } from './proof-pair.js';

test('a loop carries the inferred literal union of a record field', async () => {
  await expectProofPair({
    name: 'summary',
    source: `type Kind = 'exact' | 'typo'
type Hit = { kind: Kind; rank: number }

/**
 * @requires hits.length > 0
 * @ensures target: result.count === hits.length
 */
export function summary(hits: readonly Hit[]): { kind: Kind; count: number } {
  let kind = hits[0].kind
  let rank = hits[0].rank
  for (let index = 1; index < hits.length; index += 1) {
    const hit = hits[index]
    if (hit.rank > rank) {
      rank = hit.rank
      kind = hit.kind
    }
  }
  return { kind, count: hits.length }
}
`,
    property: 'result.count === hits.length',
    replacement: 'result.count !== hits.length',
    witness: {},
  });
});
