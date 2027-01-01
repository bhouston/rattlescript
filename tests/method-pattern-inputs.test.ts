import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, expect, test } from 'vitest';
import { verify } from '../packages/core/src/verify.js';

const directory = mkdtempSync(join(tmpdir(), 'verifyscript-method-patterns-'));
afterAll(() => rmSync(directory, { force: true, recursive: true }));

async function check(pattern: string, condition: string, body: string) {
  const path = join(directory, 'model.js');
  writeFileSync(
    path,
    `/**
 * @typedef {Object} Context
 * @property {float64} size
 * @property {float64} height
 */
export class Model {
  constructor() { this.count = 0; }
  /**
   * @param {Context} context
   * @ensures ${condition}
   */
  start({ ${pattern} }) { this.count = ${body}; }
}`,
  );
  return verify([path], { isolated: true, numericMode: 'float64' });
}

test('an object pattern copies scalar method inputs under their bound names', async () => {
  expect(await check('size', 'Object.is(this.count, size)', 'size')).toEqual({
    verified: ['Model.start'],
    diagnostics: [],
  });
  const renamed = 'size: w, height: h';
  expect(await check(renamed, 'Object.is(this.count, w)', 'w')).toEqual({ verified: ['Model.start'], diagnostics: [] });
  const wrong = await check(renamed, 'Object.is(this.count, h)', 'w');
  const example = wrong.diagnostics[0]?.counterexample;
  expect(example?.w).not.toEqual(example?.h);
  expect(wrong.diagnostics[0]).toMatchObject({ message: 'Postcondition failed', line: 10, column: 15 });
});

test('a default in a method pattern still needs its own check', async () => {
  expect((await check('size = 1', 'Object.is(this.count, size)', 'size')).diagnostics[0]?.message).toContain(
    'without defaults',
  );
});
