import { test, expect } from 'vitest';
import { checker } from './adversarial-helpers.js';
const check = checker('vsc-frame-');
const leaf = `/** @reads none
   * @writes this.x
   * @ensures Object.is(this.x, 0)
   */
  clear(){ this.x=0; }`;
const inferred = `/** @ensures Object.is(this.x, 0) */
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
    onCheckedFrame: (site) => calls.push(site.callee),
  });
  expect(calls).toEqual(Array.from({ length: count }, () => 'Point.clear'));
  return result;
}

test('report each permission source without handing the observer a mutable proof input', async () => {
  const source = point(bump.replace('@writes this.x', ''), '@ensures this.x===3', 'this.x=1; this.clear();');
  const sites: unknown[] = [];
  const result = await check(source, {
    isolated: true,
    onCheckedFrame(site) {
      sites.push({ ...site, reads: [...site.reads], writes: [...site.writes] });
      (site.writes as string[]).pop();
      (site.reads as string[]).pop();
    },
  });
  expect(sites).toMatchObject([
    { callee: 'Point.clear', reads: ['this.x'], writes: ['this.x'], readsSource: 'declared', writesSource: 'inferred' },
  ]);
  expect(result.diagnostics).toMatchObject([{ message: 'Postcondition failed' }]);
});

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
  const guarded = inferred.replace('@ensures', '@requires this.x === 1\n   * @ensures');
  const source = point(guarded, '@ensures this.x===0', 'this.x=1;this.clear();');
  expect((await framed(source)).diagnostics).toEqual([]);
  expect((await framed(source.replace('this.x=1', 'this.x=0'))).diagnostics).toMatchObject([
    { message: expect.stringContaining('Precondition') },
  ]);
});

test('checked frames leave calls without guarantees and conditional returns on expansion', async () => {
  for (const body of [
    'clear(){ this.x=0; }',
    leaf
      .replace('this.x=0;', 'if(this.x===0)return;this.x=0;')
      .replace('@reads none', '@reads this.x')
      .replace('Object.is(this.x, 0)', 'this.x===0'),
  ]) {
    expect((await framed(point(body, '@ensures this.x===0'), 0)).diagnostics).toEqual([]);
  }
});

test('expand once after a weak summary, publishing only the final counts and proofs', async () => {
  const source = point(leaf.replace('Object.is(this.x, 0)', 'this.x>=0'), '@ensures this.x===0');
  const actual: number[] = [];
  const names: string[] = [];
  const progress: string[] = [];
  let retries = 0;
  const options = {
    isolated: true,
    onFrameRetry: () => retries++,
    onProgress: (event: { status: string }) => progress.push(event.status),
    onChecked: (n: number) => actual.push(n),
    onSummary: (s: { name: string }) => names.push(s.name),
  };
  const result = await check(source, options);
  expect(retries).toBe(1);
  expect(progress.filter((s) => s === 'verified')).toHaveLength(2);
  expect(progress).not.toContain('failed');
  expect(actual.reduce((sum, n) => sum + n, 0)).toBe(2);
  expect(names.toSorted()).toEqual(['Point.clear', 'Point.run']);
  expect(result.verified.toSorted()).toEqual(names.toSorted());
  expect(result.diagnostics).toEqual([]);
  const wrong = await check(source.replace('this.x===0', 'this.x===1'), options);
  expect(retries).toBe(2);
  expect(wrong.verified).toEqual(['Point.clear']);
  expect(wrong.diagnostics).toMatchObject([{ message: 'Postcondition failed' }]);
  expect(wrong.diagnostics[0]?.abstract).toBeFalsy();
  const broken = await check(source.replace('this.x=0;', 'this.x=0;this.y=0;'), options);
  expect(broken.diagnostics.map((d) => d.message)).toContainEqual(expect.stringContaining('Undeclared write'));
  expect(retries).toBe(2);
});

test('stream provisional outcomes before retry and allow the consumer to reset', async () => {
  const source = point(leaf.replace('Object.is(this.x, 0)', 'this.x>=0'), '@ensures this.x===0');
  const passes: string[][] = [[]];
  await check(source, {
    isolated: true,
    streamProgress: true,
    onProgress: (event) => {
      if (event.status !== 'checking') passes.at(-1)!.push(event.status);
    },
    onFrameRetry: () => passes.push([]),
  });
  expect(passes).toEqual([
    ['verified', 'failed'],
    ['verified', 'verified'],
  ]);
});

test('expand when a weak summary hides a later precondition, retaining real failures (#3068)', async () => {
  const source = point(
    inferred.replace('Object.is(this.x, 0)', 'this.x >= 0') +
      `
  /** @requires this.x === 0
   * @ensures this.x === 1 */
  bump(){this.x=1;}`,
    '@ensures this.x === 1',
    'this.clear(); this.bump();',
  );
  let retries = 0;
  const options = { isolated: true, onFrameRetry: () => retries++ };
  const ok = await check(source, options);
  expect(ok.diagnostics).toEqual([]);
  expect(ok.verified).toContain('Point.run');
  expect(retries).toBe(1);
  const broken = await check(source.replace('this.x=0;', 'this.x=2;'), options);
  expect(broken.verified).not.toContain('Point.run');
  expect(broken.diagnostics).toMatchObject([{ message: 'Precondition failed calling Point.bump' }]);
  expect(broken.diagnostics[0]?.abstract).toBeFalsy();
  expect(retries).toBe(2);
});

test('an independent failure does not suppress expansion of a weak contract', async () => {
  const source = point(leaf.replace('Object.is(this.x, 0)', 'this.x>=0'), '@ensures this.x===0').replace(
    'y=0;',
    'y=0;\n  /** @ensures this.y === 1 */\n  bad(){this.y=0;}',
  );
  const result = await framed(source);
  expect(result.verified.toSorted()).toEqual(['Point.clear', 'Point.run']);
  expect(result.diagnostics).toMatchObject([{ message: 'Postcondition failed' }]);
});

test('checked frames keep strict store refusals', async () => {
  const source = point(leaf, '@ensures this.x===0');
  const result = await check(source, { isolated: true, strictStores: true });
  expect(result.verified).not.toContain('Point.run');
  expect(result.diagnostics.map((d) => d.message)).toContainEqual(expect.stringMatching(/^Strict stores:/));
});

test('checked frames identify the original TypeScript call', async () => {
  const source = point(leaf, '@ensures this.x===0')
    .replace('run(b)', 'run(b:Point):void')
    .replace('clear(){', 'clear():void{');
  const sites: unknown[] = [];
  const result = await check(source, { onCheckedFrame: (s) => sites.push(s) }, 'ts');
  expect(result.diagnostics).toEqual([]);
  expect(sites).toMatchObject([{ file: expect.stringMatching(/\.ts$/), line: 12, callee: 'Point.clear' }]);
});

test('checked frames resolve calls on a parameter', async () => {
  const source = point(leaf, '@ensures b.x===0', 'b.clear();');
  expect((await framed(source)).diagnostics).toEqual([]);
});

test('checked frames infer both effects for assignments with a verified postcondition', async () => {
  const source = point(inferred, '@ensures Object.is(b.y,old(b.y))');
  expect((await framed(source)).diagnostics).toEqual([]);
  const broken = source.replace('b.y,old(b.y)', 'b.x,old(b.x)');
  const report = await framed(broken);
  expect(report.diagnostics).toMatchObject([
    { message: 'Postcondition failed', counterexample: { 'alias.this.b': 'true' } },
  ]);
});

test('checked frames accept a discarded fluent return only with a proved receiver identity', async () => {
  const fluent = inferred
    .replace('/** @ensures', '/** @returns {Point}\n   * @ensures result === this\n   * @ensures')
    .replace('this.x=0;', 'this.x=0;return this;');
  const source = point(fluent, '@ensures this.x===0');
  expect((await framed(source)).diagnostics).toEqual([]);
  expect((await framed(source.replace('@ensures result === this', ''), 0)).diagnostics).toEqual([]);
});

test('checked frames infer reads from a second class with constructor fields', async () => {
  const source = `class Color {
      constructor() {
        /** @type {number} */
        this.r=1;
      }
    }
    export class Point {
      x=0;
      /** @param {Color} color
       * @ensures Object.is(this.x, color.r) */
      clear(color) { this.x=color.r; }
      /** @param {Color} c
       * @ensures Object.is(this.x, c.r) */
      run(c) { this.clear(c); }
    }`;
  expect((await framed(source)).diagnostics).toEqual([]);
  for (const [tag, message] of [
    ['@reads none', 'Undeclared read of color.r'],
    ['@writes none', 'Undeclared write of this.x'],
  ]) {
    const wrong = source.replace('@param {Color} color', '@param {Color} color\n       * ' + tag);
    const report = await framed(wrong);
    expect(report.verified).toEqual([]);
    expect(report.diagnostics.map((d) => d.message)).toContainEqual(expect.stringContaining(message));
  }
  const wrongCaller = source.replace('@param {Color} c\n', '@param {Color} c\n       * @reads none\n');
  expect((await framed(wrongCaller)).diagnostics).toMatchObject([
    { message: expect.stringContaining('Undeclared read of c.r') },
  ]);
});

test('checked frames keep nested calls on the existing path', async () => {
  const source = point(inferred.replace('this.x=0;', 'this.helper();'), '@ensures this.x===0').replace(
    'y=0;',
    'y=0;\n  helper(){ this.x=0; }',
  );
  expect((await framed(source, 0)).diagnostics).toEqual([]);
});

const transfer = `/** @param {Point} source
   * @ensures Object.is(this.x, old(source.x))
   */
  clear(source) { this.x = source.x; }`;

test('checked frames use the entry heap for each copy, including aliases and signed zero', async () => {
  const code = point(transfer, '@ensures Object.is(this.x, old(b.x))', 'this.clear(b); b.clear(this);');
  expect((await framed(code, 2)).diagnostics).toEqual([]);
  const fresh = point(transfer, '@ensures b.x === 7', 'this.clear(b); this.x = 7; b.clear(this);');
  expect((await framed(fresh, 2)).diagnostics).toEqual([]);
  const self = point(transfer, '@ensures Object.is(this.x, old(this.x))', 'this.clear(this);');
  expect((await framed(self)).diagnostics).toEqual([]);
  // Adding zero changes -0 into +0, and replacing the value with zero also loses NaN.
  for (const [input, expr] of [
    ['Object.is(b.x, -0)', 'this.x + 0'],
    ['Number.isNaN(b.x)', '0'],
  ]) {
    const wrong = point(
      transfer,
      '@requires ' + input + '\n   * @ensures Object.is(' + expr + ',old(b.x))',
      'this.clear(b);',
    );
    expect((await framed(wrong)).diagnostics).toMatchObject([{ message: 'Postcondition failed' }]);
  }
});

test('checked frames still reject a dereference of a nullable receiver', async () => {
  const source = point(transfer, '@ensures true', 'b.clear(this);').replace(
    '@param {Point} b',
    '@param {Point|null} b',
  );
  const r = await framed(source);
  expect(r.verified).toEqual(['Point.clear']);
  expect(r.diagnostics).toMatchObject([{ message: 'b can be null' }]);
  const guarded = source.replace('@ensures true', '@requires b !== null\n   * @ensures true');
  expect((await framed(guarded)).diagnostics).toEqual([]);
});
