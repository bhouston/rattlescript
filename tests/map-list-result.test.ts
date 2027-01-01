import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, test, expect } from 'vitest';
import { verify } from '../packages/core/src/verify.js';

const root = mkdtempSync(join(tmpdir(), 'vs-map-list-'));
afterAll(() => rmSync(root, { recursive: true, force: true }));
async function check(property: string) {
  const file = join(root, 'cache.js');
  writeFileSync(
    file,
    `export class Cache {
  constructor() {
    /** @type {Map<string, string[]>} */
    this.map = new Map();
  }
  /**
   * @param {string} key
   * @returns {string[] | undefined}
   * @ensures target: ${property}
   */
  get(key) {
    return this.map.get(key);
  }
}`,
  );
  return verify([file], {});
}
test('a missing key cannot give an array', async () => {
  expect(await check('implies(!this.map.has(key), result === undefined)')).toMatchObject({
    verified: ['Cache.get'],
    diagnostics: [],
  });
  expect((await check('result !== undefined')).diagnostics).toMatchObject([
    {
      message: expect.stringMatching(/^Postcondition failed/),
      line: 9,
      clause: 'target',
      counterexample: expect.any(Object),
    },
  ]);
});
