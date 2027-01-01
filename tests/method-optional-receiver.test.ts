import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test, expect } from 'vitest';
import { verify } from '../packages/core/src/verify.js';
import { expectProofPair } from './proof-pair.js';

test('a call on an optional class field preserves an unrelated field', async () => {
  await expectProofPair({
    source: `export class Group {
   count = 0;
   /** @ensures this.count === 0 */
   clear(): void { this.count = 0; }
 }
 export class Clip {
   private duration = 0;
   private group?: Group;
   /** @ensures target: Object.is(this.duration, old(this.duration)) */
   remove(): this { this.group?.clear(); return this; }
 }`,
    property: 'Object.is(this.duration, old(this.duration))',
    replacement: '!Object.is(this.duration, old(this.duration))',
    name: 'Clip.remove',
    witness: {},
  });
});

test('the optional receiver can be the object running the method', async () => {
  await expectProofPair({
    source: `export class Clip {
   duration = 0;
   next?: Clip;
   clear(): void { this.duration = 0; }
   /** @ensures target: this.duration === 0 || Object.is(this.duration, old(this.duration)) */
   remove(): this { this.next?.clear(); return this; }
 }`,
    property: 'this.duration === 0 || Object.is(this.duration, old(this.duration))',
    replacement: 'Object.is(this.duration, old(this.duration))',
    name: 'Clip.remove',
    witness: {},
  });
});

test('a callee cannot replace an optional receiver while the method relies on its identity', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'optional-receiver-'));
  try {
    const path = join(dir, 'case.ts');
    writeFileSync(
      path,
      `export class Clip {
      next?: Clip;
      clear(): void { this.next = undefined; }
      /** @ensures true */
      remove(): this { this.next?.clear(); return this; }
    }`,
    );
    const { verified, diagnostics } = await verify([path]);
    expect(verified).toEqual([]);
    expect(diagnostics[0]?.message).toMatch(/must leave the receiver field unchanged/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
