import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test, expect, afterAll } from 'vitest';
import { verifyWithAssumptions, createVerificationSession } from '../packages/core/src/verify.js';
const dir = mkdtempSync(join(tmpdir(), 'permissions-'));
afterAll(() => rmSync(dir, { recursive: true, force: true }));
const options = { isolated: true, numericMode: 'float64' } as const;
const path = join(dir, 'vector.js');
function write(source: string) {
  writeFileSync(path, source);
  return [path];
}
const source = `class Vector {
  x = 0;
  count = 0;
  /** @param {number} n
   * @requires writesOnly(this.notify, this.count)
   * @reads none
   * @writes this.x, this.count
   * @ensures Object.is(this.x, n)
   */
  set(n){ this.x=n; this.notify(); return this; }
  /** @requires writesOnly(this.notify, this.count)
   * @reads none
   * @writes this.x, this.count
   * @ensures Object.is(this.x, 0)
   */
  reset(){ return this.set(0); }
  notify(){ const self = this; self.count = 1; }
}`;
const check = (text: string) => verifyWithAssumptions(write(text), options);
test('permissions describe helper and callback stores and admit preserving replacements', async () => {
  const report = await check(source);
  expect(report.diagnostics).toEqual([]);
  expect(report.assumptions[1]).toMatchObject({
    fields: [{ root: 'this', read: [], write: ['count', 'x'] }],
    permissions: { reads: [], writes: ['this.x', 'this.count'], notification: 'writesOnly(this.notify, this.count)' },
  });
  expect((await check(source.replace('self.count = 1;', ''))).diagnostics).toEqual([]);
});
test.each([
  ['self.count = 1;', 'self.x = 1;', 'Undeclared callback'],
  ['self.count = 1;', 'this.reset();', 'reentrancy'],
  ['notify(){', 'notify(input){', 'placeholder'],
  ['this.count\n   * @ensures', 'this.other\n   * @ensures', 'Undeclared write'],
  ['Object.is(this.x, n)', 'Object.is(this.count, old(this.count))', 'Postcondition failed'],
  ['notify(){', '/** @requires this.x > 0 */ notify(){', 'placeholder'],
])('rejects invalid permissions and stale postconditions %s %s', async (a, b, error) => {
  expect((await check(source.replace(a, b))).diagnostics[0]?.message).toContain(error);
});
test('resolve aliases and inlined method reads and writes to the original argument', async () => {
  const text = `class V {
    x = 0;
    /** @param {number} n */
    put(n){this.x=n;return this;}
    /** @param {V} other
     * @reads this.x
     * @writes other.x
     * @ensures result === other
     */
    copy(other){const out=other; return out.put(this.x);}
  }`;
  expect((await check(text)).diagnostics).toEqual([]);
  expect((await check(text.replace('@reads this.x', '@reads none'))).diagnostics[0].message).toContain(
    'Undeclared read',
  );
  expect((await check(text.replace('@writes other.x', '@writes this.x'))).diagnostics[0].message).toContain(
    'Undeclared write',
  );
});
test('a permission change rechecks its method, and a body change also the callers that inline it', async () => {
  const session = createVerificationSession();
  expect((await session.verify(write(source), options)).checked).toBe(2);
  expect((await session.verify(write(source), options)).reused).toBe(2);
  expect((await session.verify(write(source.replace('@reads none', '@reads this.x')), options)).checked).toBe(1);
  await session.verify(write(source), options);
  expect((await session.verify(write(source.replace('this.x=n;', 'this.x=n; this.x=n;')), options)).checked).toBe(2);
});
// The direct lowering checks the class in float64 mode and the rewriter in safe-integer mode.
test.each(['float64', 'safe-integer'] as const)(
  'the default of a parameter is a read in %s mode',
  async (numericMode) => {
    const text = (reads: string) => `class Item {
  constructor() {
    /** @type {string} */
    this.kind = 'a';
    /** @type {string} */
    this.last = 'b';
  }
  /** @param {string} t
   * @reads ${reads}
   * @writes this.last
   * @ensures this.last === t
   */
  put(t = this.kind) { this.last = t; return this; }
}`;
    const run = (reads: string) => verifyWithAssumptions(write(text(reads)), { ...options, numericMode });
    expect((await run('this.kind')).diagnostics).toEqual([]);
    expect((await run('none')).diagnostics.map((d) => d.message)).toEqual([
      expect.stringContaining('Undeclared read of this.kind'),
    ]);
  },
);

const frameSource = `class Point {
  x=0;
  y=0;
  /** @reads none
   * @writes this.x
   * @ensures Object.is(this.x, 0)
   */
  clear(){ this.x=0; }
  /** @ensures this.x === 0 */
  run(){ this.clear(); }
}`;
test('cache only the expansion after retrying an insufficient summary', async () => {
  const session = createVerificationSession();
  const opts = { ...options, checkedFrames: true };
  const weak = frameSource.replace('Object.is(this.x, 0)', 'this.x>=0');
  const paths = write(weak);
  expect((await session.verify(paths, opts)).diagnostics).toEqual([]);
  expect((await session.verify(paths, { ...opts, checkedFrames: false })).reused).toBe(2);
  expect((await session.verify(paths, opts)).reused).toBe(0);
  const changed = await session.verify(write(weak.replace('this.x=0;', 'this.x=1;')), opts);
  expect(changed.verified).toEqual(['Point.clear']);
  expect(changed.diagnostics).toMatchObject([{ message: 'Postcondition failed' }]);
});

test('checked frames require a current proof even when only the callee body changes', async () => {
  const session = createVerificationSession();
  const opts = { ...options, checkedFrames: true };
  expect((await session.verify(write(frameSource), { ...options, checkedFrames: false })).diagnostics).toEqual([]);
  expect((await session.verify(write(frameSource), opts)).reused).toBe(0);
  expect((await session.verify(write(frameSource), options)).reused).toBe(2);
  for (const [change, reason] of [
    ['this.x=1;', 'Postcondition failed'],
    ['this.y=1; this.x=0;', 'Undeclared write of this.y'],
    ['this.x=this.y; this.x=0;', 'Undeclared read of this.y'],
  ]) {
    const report = await session.verify(write(frameSource.replace('this.x=0;', change)), opts);
    expect(report.verified).toEqual([]);
    expect(report.diagnostics.map((d) => d.message)).toEqual([
      expect.stringContaining(reason),
      'Unverified callee Point.clear',
    ]);
  }
});
test('checked frames retain preservation checks even for a restored write', async () => {
  const code = frameSource
    .replace('this.x=0;', 'this.x=1; this.x=0;')
    .replace(
      '/** @ensures this.x === 0 */',
      '/** @requires this.x === 0\n   * @preserves this.x\n   * @ensures this.x === 0 */',
    );
  const report = await verifyWithAssumptions(write(code), { ...options, checkedFrames: true });
  expect(report.diagnostics).toMatchObject([{ message: 'Cannot prove the preservation of this.x' }]);
});

test('checked frames invalidate a cached caller when inferred writes grow', async () => {
  const session = createVerificationSession();
  const code = frameSource
    .replace('@reads none\n   * @writes this.x\n   * ', '')
    .replace('/** @ensures this.x === 0 */', '/** @preserves this.y\n   * @ensures this.x === 0 */');
  const opts = { ...options, checkedFrames: true };
  expect((await session.verify(write(code), opts)).diagnostics).toEqual([]);
  expect((await session.verify(write(code), opts)).reused).toBe(2);
  const restored = code.replace('this.x=0;', 'this.x=0; this.y=1; this.y=0;');
  const report = await session.verify(write(restored), opts);
  expect(report.verified).toEqual(['Point.clear']);
  expect(report.diagnostics).toMatchObject([{ message: 'Cannot prove the preservation of this.y' }]);
  const invalid = await session.verify(write(code.replace('this.x=0;', 'this.x=1;')), opts);
  expect(invalid.verified).toEqual([]);
  expect(invalid.diagnostics.map((d) => d.message)).toEqual(['Postcondition failed', 'Unverified callee Point.clear']);
});
