import { test } from 'vitest';
import { expectProofPair } from './proof-pair.js';
test('read a field under the tag of a record array entry', async () => {
  await expectProofPair({
    source: `type Entry = { readonly kind: 'section'; readonly title: string } | { readonly kind: 'task'; readonly days: number }
type Chart = { readonly entries: readonly Entry[] }
/** @ensures target: result === "" || result.length > 0 */
export function subject(chart: Chart): string {
  const entry = chart.entries[0]
  return entry !== undefined && entry.kind === 'section' ? entry.title : ''
}`,
    property: 'result === "" || result.length > 0',
    replacement: 'result === ""',
    witness: {},
    files: {
      'tsconfig.json': JSON.stringify({
        compilerOptions: {
          strict: true,
          noEmit: true,
          module: 'nodenext',
          target: 'es2022',
          lib: ['es2022'],
          types: [],
          noUncheckedIndexedAccess: true,
        },
      }),
    },
  });
});
