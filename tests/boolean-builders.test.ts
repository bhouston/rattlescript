import { test } from 'vitest';
import { expectProofPair } from './proof-pair.js';

test.each([
  "return lines.map(line => line !== '');",
  "const marked: boolean[] = []; for(const line of lines) marked.push(line !== ''); return marked;",
])('boolean array length with %s', async (body) => {
  await expectProofPair({
    source: `/** @ensures target: result.length === lines.length */
export function subject(lines:readonly string[]):readonly boolean[]{${body}}`,
    property: 'result.length === lines.length',
    replacement: 'result.length !== lines.length',
    witness: {},
  });
});
