import { test } from 'vitest';
import { expectProofPair } from './proof-pair.js';
test('flattening returns the one row length with one input', async () => {
  await expectProofPair({
    source: `type Item={id:string;tags:string[]}
 /** @ensures target: result.length >= 0 && (items.length !== 1 || result.length === items[0].tags.length) */
 export function subject(items:readonly Item[]):string[]{return items.flatMap(item=>item.tags);}`,
    property: 'result.length >= 0 && (items.length !== 1 || result.length === items[0].tags.length)',
    replacement: 'result.length === 0',
    witness: {},
  });
});
test('flattening a direct array field has a length', async () => {
  await expectProofPair({
    source: `type Item={id:string;tags:string[]}
 /** @ensures target: result.length >= 0 */
 export function subject(items:readonly Item[]):string[]{return items.flatMap(item=>item.tags);}`,
    property: 'result.length >= 0',
    replacement: 'result.length === 0',
    witness: {},
  });
});
