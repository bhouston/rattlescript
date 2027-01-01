import { test } from 'vitest';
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
