import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, test, expect } from 'vitest';
import { verify } from '../packages/core/src/verify.js';
const root = mkdtempSync(join(tmpdir(), 'vs-map-subclass-'));
afterAll(() => rmSync(root, { recursive: true, force: true }));
async function check(property: string, extra = '') {
  const file = join(root, 'registry.js');
  writeFileSync(
    file,
    `export class Registry extends Map {
  /** @type {boolean} */
  dirty = false;
  /** @ensures target: ${property} */
  markDirty() {
    this.dirty = true;
  }
  ${extra}
}
export class Cache {
  constructor() {
    /** @type {Map<string,string>} */
    this.map = new Map();
  }
  /** @ensures this.map.size === 0 */
  reset(){ this.map.clear(); }
}`,
  );
  return verify([file], { isolated: true });
}
test('a Map subclass can change its own fields without overriding any Map methods', async () => {
  expect(await check('this.dirty')).toMatchObject({
    verified: expect.arrayContaining(['Registry.markDirty', 'Cache.reset']),
    diagnostics: [],
  });
  expect((await check('!this.dirty')).diagnostics).toMatchObject([
    {
      message: expect.stringMatching(/^Postcondition failed/),
      line: 4,
      clause: 'target',
      counterexample: expect.any(Object),
    },
  ]);
});
test.each(['clear() {}', 'get size() {return 1;}', '[Symbol.iterator]() {}'])(
  'rejects an override %s',
  async (extra) => {
    const result = await check('this.dirty', extra);
    expect(result.verified).not.toContain('Cache.reset');
    expect(result.diagnostics.map((d) => d.message).join()).toMatch(/extends Map/);
  },
);
