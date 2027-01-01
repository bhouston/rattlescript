import { mkdtempSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { verify } from '../packages/core/src/verify.js';

import { expect, test } from 'vitest';
import { expectProofPair } from './proof-pair.js';

test('Array.isArray checks the presence of an optional list in a callback', async () => {
  await expectProofPair({
    source: `interface Cue {
  readonly text: string;
  readonly words?: readonly { readonly text: string }[];
}
/** @ensures target: result === (cues.length > 0 && cues.every(cue => cue.words !== undefined && cue.words.length > 0)) */
export function subject(cues: readonly Cue[]): boolean {
  return cues.length > 0 && cues.every(cue => Array.isArray(cue.words) && cue.words.length > 0);
}`,
    property: 'result === (cues.length > 0 && cues.every(cue => cue.words !== undefined && cue.words.length > 0))',
    replacement: 'result === (cues.length > 0)',
    witness: {},
  });
});

test('testing a list still needs the containing record', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'vts-record-required-'));
  try {
    const path = join(dir, 'missing.ts');
    writeFileSync(
      path,
      `interface Cue {words?: string[]}
 /** @ensures result === result */
 export function hasLists(cues:(Cue|null)[]):boolean {return cues.every(cue => Array.isArray(cue!.words) && cue!.words.length > 0);}`,
    );
    const report = await verify([path]);
    expect(report.verified).toEqual([]);
    expect(report.diagnostics.map((d) => d.message).join()).toContain('cues[] can be null');
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
