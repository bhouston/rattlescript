import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, test } from 'vitest';
import { verify } from '../packages/core/src/verify.js';

test('a method checks presence before reading each coordinate of an optional tuple', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'method-tuple-'));
  try {
    const file = join(dir, 'case.js');
    const run = (body: string, claim = 'result || this.range === undefined') => {
      writeFileSync(
        file,
        `export class Type {
      /** @param {[number, number] | undefined} range */
      constructor(range) {
        /** @type {[number, number] | undefined} */
        this.range = range;
      }
      /** @returns {boolean}
       * @ensures target: ${claim} */
      hasRange() { ${body} }
    }`,
      );
      return verify([file], { isolated: true });
    };
    const body = 'return this.range !== undefined && this.range[0] <= this.range[1] ? true : this.range !== undefined;';
    expect(await run(body)).toMatchObject({ verified: ['Type.hasRange'], diagnostics: [] });
    expect((await run(body, 'result')).diagnostics).toMatchObject([
      { line: 8, clause: 'target', message: 'Postcondition failed', counterexample: expect.any(Object) },
    ]);
    expect((await run('return this.range[0] <= this.range[1];')).diagnostics[0]?.message).toMatch(
      /range can be undefined/,
    );
    expect((await run(body.replace('[1]', '[2]'))).diagnostics[0]?.message).toMatch(/valid tuple index/);
    expect((await run('this.range = undefined; ' + body)).diagnostics[0]?.message).toMatch(/without writes/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
