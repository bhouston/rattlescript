import { test, expect } from 'vitest';
import { checker } from './adversarial-helpers.js';
const check = checker('vsc-frame-');
const leaf = `/** @reads none
   * @writes this.x
   * @ensures Object.is(this.x, 0)
   */
  clear(){ this.x=0; }`;
const point = (
  change = leaf,
  clause = '@ensures Object.is(b.y,old(b.y))',
  body = 'this.clear();',
) => `export class Point {
  x=0;
  y=0;
  ${change}
  /** @param {Point} b
   * ${clause}
   */
  run(b){ ${body} }
}`;
const bump = `/** @reads this.x
   * @writes this.x
   * @ensures Object.is(this.x, old(this.x)+1)
   */
  clear(){ this.x=this.x+1; }`;
const dual = `/** @param {Point} b
   * @reads none
   * @writes this.x, b.x
   * @ensures Object.is(b.x, 2)
   */
   clear(b){this.x=1;b.x=2;}`;
async function framed(source: string, count = 1) {
  const calls: string[] = [];
  const result = await check(source, {
    isolated: true,
    checkedFrames: true,
    onCheckedFrame: (site) => calls.push(site.callee),
  });
  expect(calls).toEqual(Array.from({ length: count }, () => 'Point.clear'));
  return result;
}

test('checked frames take a fresh old snapshot on each call', async () => {
  const source = point(bump, '@ensures this.x === 3', 'this.x=1;this.clear();this.clear();');
  expect((await framed(source, 2)).diagnostics).toEqual([]);
  expect((await framed(source.replace('=== 3', '=== 2'), 2)).diagnostics).toMatchObject([
    { message: 'Postcondition failed' },
  ]);
});

test('checked frames allow the same object in both write paths', async () => {
  expect((await framed(point(dual, '@ensures this.x === 2', 'this.clear(this);'))).diagnostics).toEqual([]);
});

test('checked frames apply preconditions at the call site', async () => {
  const guarded = leaf.replace('@reads none', '@requires this.x === 1\n   * @reads none');
  const source = point(guarded, '@ensures this.x===0', 'this.x=1;this.clear();');
  expect((await framed(source)).diagnostics).toEqual([]);
  expect((await framed(source.replace('this.x=1', 'this.x=0'))).diagnostics).toMatchObject([
    { message: expect.stringContaining('Precondition') },
  ]);
});

test('checked frames leave unannotated effects and conditional returns on expansion', async () => {
  for (const body of [
    leaf.replace('@reads none', ''),
    leaf
      .replace('this.x=0;', 'if(this.x===0)return;this.x=0;')
      .replace('@reads none', '@reads this.x')
      .replace('Object.is(this.x, 0)', 'this.x===0'),
  ]) {
    expect((await framed(point(body, '@ensures this.x===0'), 0)).diagnostics).toEqual([]);
  }
});

test('checked frames can lose a proof with a weak postcondition', async () => {
  const source = point(leaf.replace('Object.is(this.x, 0)', 'this.x>=0'), '@ensures this.x===0');
  expect((await check(source)).diagnostics).toEqual([]);
  const report = await framed(source);
  expect(report.verified).toEqual(['Point.clear']);
  expect(report.diagnostics).toMatchObject([{ message: 'Postcondition failed', abstract: true }]);
});

test('checked frames keep strict store refusals', async () => {
  const source = point(leaf, '@ensures this.x===0');
  const result = await check(source, { isolated: true, checkedFrames: true, strictStores: true });
  expect(result.verified).not.toContain('Point.run');
  expect(result.diagnostics.map((d) => d.message)).toContainEqual(expect.stringMatching(/^Strict stores:/));
});

test('checked frames identify the original TypeScript call', async () => {
  const source = point(leaf, '@ensures this.x===0')
    .replace('run(b)', 'run(b:Point):void')
    .replace('clear(){', 'clear():void{');
  const sites: unknown[] = [];
  const result = await check(source, { checkedFrames: true, onCheckedFrame: (s) => sites.push(s) }, 'ts');
  expect(result.diagnostics).toEqual([]);
  expect(sites).toMatchObject([{ file: expect.stringMatching(/\.ts$/), line: 12, callee: 'Point.clear' }]);
});

test('checked frames resolve calls on a parameter', async () => {
  const source = point(leaf, '@ensures b.x===0', 'b.clear();');
  expect((await framed(source)).diagnostics).toEqual([]);
});
