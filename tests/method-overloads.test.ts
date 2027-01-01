import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test, expect } from 'vitest';
import { verify } from '../packages/core/src/verify.js';
import { expectProofPair } from './proof-pair.js';

const source = `export class Clip {
  private track = 0
  move(track: number): this
  move(): this
  /** @ensures target: implies(track === undefined, Object.is(this.track, old(this.track))) */
  move(track?: number): this {
    if (track !== undefined) this.track = track
    return this
  }
}`;

test('checks the implementation over all argument lists of a method', async () => {
  await expectProofPair({
    source,
    name: 'Clip.move',
    property: 'implies(track === undefined, Object.is(this.track, old(this.track)))',
    replacement: 'implies(track === undefined, !Object.is(this.track, old(this.track)))',
    witness: { track: 'undefined' },
  });
});

test.each([
  [source.replace('move(track: number)', 'move(track: any)'), /Duplicate or potentially shadowed method/],
  [
    source.replace('move(): this', '/** @ensures false */\n  move(): this'),
    /Expected a contract on a function or instance method/,
  ],
])('retains unsupported overloads', async (program, message) => {
  const dir = mkdtempSync(join(tmpdir(), 'method-overloads-'));
  try {
    const path = join(dir, 'case.ts');
    writeFileSync(path, program);
    const { verified, diagnostics } = await verify([path]);
    expect(verified).toEqual([]);
    expect(diagnostics[0]?.message).toMatch(message);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
