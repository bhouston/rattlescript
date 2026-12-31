import { test } from 'vitest';
import { expectProofPair } from './proof-pair.js';

test('a readonly template string field keeps its number and undefined alternatives', async () => {
  await expectProofPair({
    source: `interface Size { readonly width: number | \`\${number}%\` | undefined }
    /** @ensures target: implies(result, size.width !== undefined) */
    export function subject(size: Size): boolean { return size.width !== undefined; }`,
    property: 'implies(result, size.width !== undefined)',
    replacement: "implies(size.width === '50%', !result)",
    witness: {},
  });
});
