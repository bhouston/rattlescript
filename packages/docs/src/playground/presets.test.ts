import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { verify } from '@rattlescript/core';
import { afterAll, expect, test } from 'vitest';
import { presets } from './presets.js';

const directory = mkdtempSync(join(tmpdir(), 'playground-'));
afterAll(() => rmSync(directory, { recursive: true }));

test.each(presets)('$name', async ({ language, source, expect: expected }) => {
  const file = join(directory, 'playground.' + language);
  writeFileSync(file, source);
  const { verified, diagnostics } = await verify([file]);
  expect(verified).toEqual(expected.verified ?? []);
  if (expected.verified) expect(diagnostics).toEqual([]);
  else expect(diagnostics).toEqual([expect.objectContaining({ file, message: expected.message })]);
  expect(diagnostics[0]?.counterexample).toEqual(expected.counterexample);
});
