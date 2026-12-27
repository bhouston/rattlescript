/* oxlint-disable no-underscore-dangle -- Three.js notification and backing fields */
import { readFileSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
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
test('fork Quaternion replacement may preserve or invalidate the set postcondition', async () => {
  const file = resolve('submodules/three.js/src/math/Quaternion.js');
  const js = readFileSync(file, 'utf8');
  const start = js.indexOf('set( x, y, z, w ) {');
  const method = js.slice(js.lastIndexOf('/**', start), js.indexOf('}', start) + 1);
  const adapted =
    'class Quaternion {\n' +
    method.replace('preservesState( this._onChangeCallback )', 'writesOnly(this._onChangeCallback, this.count)') +
    ' _onChangeCallback(){const q=this; q.count=1;} }';
  expect((await check(adapted)).diagnostics).toEqual([]);
  expect((await check(adapted.replace('q.count=1', 'q._x=9'))).diagnostics[0].message).toContain('Undeclared callback');
  const { Quaternion } = await import(pathToFileURL(file).href);
  const q = new Quaternion();
  q._onChange(() => {
    q.count = 1;
  });
  q.set(1, 2, 3, 4);
  expect(q._x).toBe(1);
  expect(q.count).toBe(1);
  q._onChange(() => {
    q._x = 9;
  });
  q.set(1, 2, 3, 4);
  expect(q._x).toBe(9);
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
