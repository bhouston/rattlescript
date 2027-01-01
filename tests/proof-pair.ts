import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect } from 'vitest';
import { verify } from '../packages/core/src/verify.js';

export interface Pair {
  source: string;
  name?: string;
  property: string;
  replacement: string;
  witness: Record<string, string>;
  files?: Record<string, string>;
  packs?: string[];
}

/** One marked postcondition. A parser error, a timeout or a different failing goal does not count. */
export async function expectProofPair(pair: Pair, check: typeof verify = verify) {
  const { source, property, replacement, witness, files = {}, packs = [] } = pair;
  const marker = '@ensures target: ';
  expect(source.split(marker)).toHaveLength(2);
  expect(source).toContain(marker + property);
  const line = source.slice(0, source.indexOf(marker)).split('\n').length;
  const dir = mkdtempSync(join(tmpdir(), 'vts-pair-'));
  try {
    const file = join(dir, 'subject.ts');
    for (const [path, body] of Object.entries(files)) writeFileSync(join(dir, path), body);
    const run = async (body: string) => {
      writeFileSync(file, body);
      return check([file, ...packs.map((p) => join(dir, p))]);
    };
    const positive = await run(source);
    expect(positive.diagnostics, source).toEqual([]);
    expect(positive.verified, source).toContain(pair.name ?? 'subject');
    const negative = source.replace(marker + property, marker + replacement);
    const failure = await run(negative);
    expect(failure.verified, negative).not.toContain(pair.name ?? 'subject');
    expect(failure.diagnostics, negative).toMatchObject([
      {
        file,
        line,
        clause: 'target',
        message: expect.stringMatching(/^Postcondition failed\b/),
        counterexample: witness,
      },
    ]);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}
