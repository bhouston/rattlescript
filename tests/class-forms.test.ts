import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, expect, test } from 'vitest';
import { verify } from '../packages/core/src/verify.js';

const directory = mkdtempSync(join(tmpdir(), 'verifyscript-class-forms-'));
afterAll(() => rmSync(directory, { force: true, recursive: true }));
writeFileSync(
  join(directory, 'point.js'),
  `export class Point {
  constructor() { this.x = 0; }
  /** @returns {Point} */
  clone() { const p = new Point(); p.x = this.x; return p; }
}`,
);
let index = 0;
const check = (members: string) => {
  const path = join(directory, `case${++index}.js`);
  writeFileSync(
    path,
    `import { Point } from './point.js';
export class Holder {
  constructor() {
    /** @type {Point} */
    this.p = new Point();
    this.n = 1;
  }
  get inner() { return this.p.x; }
  get outer() { return this.inner + this.n; }
  /** @param {number} [k] */
  add(k = 2) { this.n += k; return this; }
  ${members}
}`,
  );
  return verify([path], { isolated: true, numericMode: 'float64' });
};

test.each([
  ['a getter that reads a getter', 'return this.outer;', 'result, this.p.x + this.n', 'result, this.p.x'],
  ['an omitted argument', 'return this.add();', 'this.n, old(this.n) + 2', 'this.n, old(this.n) + 3'],
  [
    'a local that gets an object later',
    'let q; q = this.p; q.x = 4; return q.x;',
    'this.p.x, 4',
    'this.p.x, old(this.p.x)',
  ],
  [
    'a local that gets another object',
    'let q; q = this.p.clone(); q.x = 4; return q.x;',
    'this.p.x, old(this.p.x)',
    'this.p.x, 4',
  ],
  ['a field of the result of an imported method', 'return this.p.clone().x;', 'result, this.p.x', 'result, this.n'],
])('checks %s', async (_, body, right, wrong) => {
  const method = (claim: string) => `/** @ensures Object.is(${claim}) */\n  run() { ${body} }`;
  expect(await check(method(right))).toEqual({ verified: ['Holder.run'], diagnostics: [] });
  const report = await check(method(wrong));
  expect(report.verified).toEqual([]);
  expect(report.diagnostics[0]?.message).toBe('Postcondition failed');
});

test('a precondition is enough to check a method', async () => {
  expect((await check('/** @requires this.n === 1 */\n  run() { return this.add(1); }')).verified).toEqual([
    'Holder.run',
  ]);
});

test('a method with the result type this', async () => {
  const method = (body: string) => `/** @return {this}\n  * @ensures result === this */\n  run(p) { ${body} }`;
  expect(await check(method('return this;'))).toEqual({ verified: ['Holder.run'], diagnostics: [] });
  expect(await check(method('return this.add();'))).toEqual({ verified: ['Holder.run'], diagnostics: [] });
  expect((await check(method('return new Holder();'))).verified).toEqual([]);
});
