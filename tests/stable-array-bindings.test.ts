import { test, expect } from 'vitest';
import { expectProofPair } from './proof-pair.js';
import { verify } from '../packages/core/src/verify.js';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

test('a preallocated var retains its checked length', async () => {
  await expectProofPair({
    source: `/** @ensures target: result.length === 2 */
export function subject(): number[] {
 var a = Array(2);
 for (var i = 0; i < 2; i++) a[i] = i;
 return a;
}`,
    property: 'result.length === 2',
    replacement: 'result.length !== 2',
    witness: {},
  });
});
const source = `/** @requires text === ''
 * @ensures target: result === '' */
export function subject(text:string):string {
 var m = text.match(/(a)/);
 return m ? m[1] ?? '' : '';
}`;
test('a stable match binding retains the capture and null cases', async () => {
  await expectProofPair({
    source,
    property: "result === ''",
    replacement: "result !== ''",
    witness: { text: expect.any(String) },
  });
});
test('reassigning a match invalidates its captures', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'match-var-'));
  try {
    const path = join(dir, 'input.ts');
    writeFileSync(path, source.replace('return m', 'm = null; return m'));
    expect((await verify([path])).diagnostics).toMatchObject([
      { message: expect.stringContaining('never assigned again') },
    ]);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
