import { mkdtempSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test, expect } from 'vitest';
import { isolatedUnits } from '../packages/cli/src/isolated-units.js';

test('a selected TypeScript helper and its transitive callers stay in the same unit', () => {
  const dir = mkdtempSync(join(tmpdir(), 'vsc-units-'));
  try {
    const files = ['a.js', 'b.ts', 'c.mts', 'other.ts'].map((name) => join(dir, name));
    const sources = [
      "import {b} from './b.js';",
      "export {c as b} from './c.mjs';",
      'export const c=1;',
      'export const d=2;',
    ];
    files.forEach((file, i) => writeFileSync(file, sources[i]!));
    expect(isolatedUnits(files)).toEqual([files.slice(0, 3), files.slice(3)]);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
