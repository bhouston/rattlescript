import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test, expect } from 'vitest';
import { verify } from '../packages/core/src/verify.js';
test('a plain or typed array length (#3007)', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'array-choice-'));
  try {
    const file = join(dir, 'subject.js');
    const run = (array: string) => {
      writeFileSync(
        file,
        `/** @param {boolean} plain
 * @returns {Float32Array | number[]}
 * @ensures size: result.length === 2
 */
export function create(plain) { return plain ? [0, 0] : ${array}; }`,
      );
      return verify([file]);
    };
    expect(await run('new Float32Array(2)')).toMatchObject({ verified: ['create'], diagnostics: [] });
    expect((await run('new Float32Array(1)')).diagnostics).toMatchObject([
      { file, line: 3, clause: 'size', message: 'Postcondition failed', counterexample: { plain: 'false' } },
    ]);
    expect((await run('[0, Math.random()]')).diagnostics).toMatchObject([
      { message: expect.stringContaining('dense literal') },
    ]);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
