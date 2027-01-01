import { mkdtempSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { verify } from '../packages/core/src/verify.js';
import { expect, test } from 'vitest';
import { expectProofPair } from './proof-pair.js';
test('project fields into a list with space for every record', async () => {
  await expectProofPair({
    source: `type Item = {name:string}
 /** @requires errors.length + items.length <= 4294967295
 * @ensures target: items.length === old(items.length) && errors.length === old(errors.length) + items.length */
 export function subject(items:Item[], errors:string[]):void {for(const item of items)errors.push(item.name);}`,
    property: 'items.length === old(items.length) && errors.length === old(errors.length) + items.length',
    replacement: 'errors.length === old(errors.length)',
    witness: {},
  });
});
test('an unbounded projection can overflow the destination', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'vts-projection-'));
  try {
    const path = join(dir, 'case.ts');
    writeFileSync(
      path,
      `type Item = {name:string};
 /** @ensures items.length === old(items.length) */
 export function f(items:Item[], errors:string[]):void {for(const item of items)errors.push(item.name);}`,
    );
    const result = await verify([path]);
    expect(result.diagnostics.map((d) => d.message).join()).toContain('errors.length + items.length <= 4294967295');
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
