import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, test, expect } from 'vitest';
import { verify } from '../packages/core/src/verify.js';

const root = mkdtempSync(join(tmpdir(), 'vs-first-map-key-'));
afterAll(() => rmSync(root, { recursive: true, force: true }));
async function check(property: string, key = 'string') {
  const file = join(root, 'cache.js');
  writeFileSync(
    file,
    `export class Cache {
  constructor() {
    /** @type {Map<${key}, string>} */
    this.map = new Map();
  }
  /**
   * @returns {${key} | undefined}
   * @ensures target: ${property}
   */
  oldest() {
    return this.map.keys().next().value;
  }
}`,
  );
  return verify([file], {});
}
test('a fresh iterator has no first key on an empty Map', async () => {
  expect(await check('implies(this.map.size === 0, result === undefined)')).toMatchObject({
    verified: ['Cache.oldest'],
    diagnostics: [],
  });
  expect((await check('result !== undefined')).diagnostics).toMatchObject([
    {
      message: expect.stringMatching(/^Postcondition failed/),
      line: 8,
      clause: 'target',
      counterexample: expect.any(Object),
    },
  ]);
});
test('a numeric key is unsupported', async () => {
  expect((await check('result !== undefined', 'number')).diagnostics[0]?.message).toMatch(/string keys/);
});
test('a nonempty Map may contain undefined through an alias with wider keys', async () => {
  const file = join(root, 'wider.ts');
  writeFileSync(
    file,
    `export class Cache {
  map: Map<string,string> = new Map();
  /** @ensures this.map.size === 0 || result !== undefined */
  oldest(): string | undefined {return this.map.keys().next().value;}
}
export function fill(c:Cache) {
  const wider: Map<string | undefined,string> = c.map;
  wider.set(undefined,'a');
}`,
  );
  const result = await verify([file]);
  expect(result.verified).not.toContain('Cache.oldest');
  expect(result.diagnostics).toContainEqual(
    expect.objectContaining({ line: 3, message: expect.stringMatching(/^Postcondition failed/) }),
  );
});
