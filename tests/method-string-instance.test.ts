import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test, expect } from 'vitest';
import { verify } from '../packages/core/src/verify.js';

test('compares one parameter with both the receiver and a string', async () => {
  const source = `export class Space {
    /** @param {string} id */
    constructor(id) { this.id = id; }
    /** @param {string | Space} space
     * @returns {boolean}
     * @ensures target: space !== this || result */
    equals(space) {
      return this === space || this.id === space;
    }
  }`;
  const dir = mkdtempSync(join(tmpdir(), 'method-union-'));
  try {
    const file = join(dir, 'space.js');
    const run = (text: string) => {
      writeFileSync(file, text);
      return verify([file]);
    };
    expect(await run(source)).toMatchObject({ verified: ['Space.equals'], diagnostics: [] });
    for (const property of ['space !== this || !result', 'this.id !== space || !result']) {
      const wrong = await run(source.replace('space !== this || result', property));
      expect(wrong.diagnostics).toMatchObject([
        { clause: 'target', line: 6, message: 'Postcondition failed', counterexample: expect.any(Object) },
      ]);
    }
    const read = await run(source.replace('this.id === space', "typeof space !== 'string' && this.id === space.id"));
    expect(read.diagnostics[0]?.message).toMatch(/Expected a parameter with a supported JSDoc type/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
