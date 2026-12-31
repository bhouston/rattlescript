import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test, expect, afterAll } from 'vitest';
import { createVerificationSession, verify } from '../packages/core/src/verify.js';
import { evaluate } from './adversarial-helpers.js';

const dir = mkdtempSync(join(tmpdir(), 'frames-imports-'));
afterAll(() => rmSync(dir, { recursive: true, force: true }));
const pointFile = join(dir, 'point.js');
const pairFile = join(dir, 'pair.js');
const point = `export class Point {
  x = 0;
  /** @param {Point} rhs
   * @returns {Point}
   * @ensures result === this
   * @ensures Object.is(this.x, old(rhs.x))
   */
  copy(rhs) { this.x = rhs.x; return this; }
}`;
const pair = `import { Point } from './point.js';
export class Pair {
  /** @type {Point} */
  left = new Point();
  /** @type {Point} */
  right = new Point();
  /** @param {Pair} src
   * @requires src.right !== this.left
   * @requires this.left !== this.right
   * @ensures Object.is(this.left.x, old(src.left.x))
   * @ensures Object.is(this.right.x, old(src.right.x))
   */
  set(src) {
    this.left.copy(src.left);
    this.right.copy(src.right);
  }
}`;
function fixture(caller = pair, callee = point) {
  writeFileSync(pointFile, callee);
  writeFileSync(pairFile, caller);
  const sites = new Map<number, string>();
  return {
    files: [pairFile, pointFile],
    sites,
    options: {
      isolated: true,
      checkedFrames: true,
      onCheckedFrame: (site: { line: number; callee: string }) => sites.set(site.line, site.callee),
    },
  };
}

test('checked frames link both calls to the verified import and invalidate both on a callee edit', async () => {
  const { files, options, sites } = fixture();
  const session = createVerificationSession();
  const first = await session.verify(files, options);
  expect(first.diagnostics).toEqual([]);
  expect(first.verified.toSorted()).toEqual(['Pair.set', 'Point.copy']);
  expect([...sites.values()]).toEqual(['Point.copy', 'Point.copy']);
  expect((await session.verify(files, options)).reused).toBe(2);
  writeFileSync(pointFile, point.replace('this.x = rhs.x', 'this.x = 0'));
  const broken = await session.verify(files, options);
  expect(broken.verified).toEqual([]);
  expect(broken.diagnostics.map((d) => d.message)).toContain('Postcondition failed');
  expect(broken.diagnostics.map((d) => d.message)).toContain('Unverified callee Point.copy');
});

test('checked frames preserve aliasing across nested receivers', async () => {
  const code = pair.replace('@requires src.right !== this.left', '');
  const { files, options, sites } = fixture(code);
  const report = await verify(files, options);
  expect([...sites.values()]).toEqual(['Point.copy', 'Point.copy']);
  expect(report.verified).toEqual(['Point.copy']);
  expect(report.diagnostics).toMatchObject([{ message: 'Postcondition failed' }]);
  const { Pair } = evaluate(point + '\n' + code.slice(code.indexOf('export class')), 'Pair');
  const src = new Pair();
  const dst = new Pair();
  src.right = dst.left;
  src.left.x = 1;
  const before = src.right.x;
  dst.set(src);
  expect(before).toBe(0);
  expect(dst.right.x).toBe(1);
});

test('checked frames leave imports outside the input list on expansion', async () => {
  const { options, sites } = fixture();
  const report = await verify([pairFile], options);
  expect([...sites.values()]).toEqual([]);
  expect(report.diagnostics).toEqual([]);
  expect(report.verified).toEqual(['Pair.set']);
});

test('checked frames decline calls through a getter', async () => {
  const viaGetter = pair
    .replace(
      'left = new Point();',
      'other = new Point();\n  /** @returns {Point} */\n  get left(){ return this.other; }',
    )
    .replace('    this.right.copy(src.right);', '')
    .replace('* @ensures Object.is(this.right.x, old(src.right.x))', '');
  const { files, options, sites } = fixture(viaGetter);
  const ordinary = await verify(files, { isolated: true });
  const report = await verify(files, options);
  expect([...sites.values()]).toEqual([]);
  expect(report).toEqual(ordinary);
  expect(ordinary.diagnostics).toEqual([]);
});
