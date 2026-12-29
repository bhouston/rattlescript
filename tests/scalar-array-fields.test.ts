import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, expect, test } from 'vitest';
import { verify } from '../packages/core/src/verify.js';

const dir = mkdtempSync(join(tmpdir(), 'verifyscript-array-fields-'));
afterAll(() => rmSync(dir, { force: true, recursive: true }));
let count = 0;
async function check(source: string, ts = false) {
  const file = join(dir, 'input' + ++count + (ts ? '.ts' : '.js'));
  writeFileSync(file, source);
  const { verified, diagnostics } = await verify([file], { ...(!ts && { isolated: true }), numericMode: 'float64' });
  return { verified, messages: diagnostics.map((d) => d.message) };
}

const label = (methods: string) => `export class Label {
  constructor() {
    /** @type {Array<number>} */
    this.xs = [];
  }
  ${methods}
}`;

test('reads a numeric array field in both code and contracts', async () => {
  const source = label(`
  /** @param {number} y
   * @returns {boolean}
   * @ensures result === this.xs.includes(y) */
  has(y) { return this.xs.includes(y); }
  /** @returns {boolean}
   * @ensures result === this.xs.some(x => x > 0) */
  positive() { return this.xs.some(x => x > 0); }
  /** @returns {readonly number[]}
   * @ensures result.length === this.xs.length */
  copy() { return this.xs.slice(); }
  /** @returns {readonly number[]}
   * @ensures result.length === this.xs.length */
  all() { return this.xs; }`);
  expect(await check(source)).toEqual({
    verified: ['Label.has', 'Label.positive', 'Label.copy', 'Label.all'],
    messages: [],
  });
});

test('uses SameValueZero for includes and handles empty arrays', async () => {
  const source = label(`
  /** @param {number} y
   * @returns {boolean}
   * @requires !Number.isNaN(y)
   * @ensures result === this.xs.some(x => x === y) */
  has(y) { return this.xs.includes(y); }`);
  expect(await check(source)).toEqual({ verified: ['Label.has'], messages: [] });
  expect((await check(source.replace('@requires !Number.isNaN(y)', ''))).verified).toEqual([]);
  expect((await check(source.replace('x === y', 'x !== y'))).messages).toContain('Postcondition failed');
});

test.each(['this.xs[0] = 1;', 'this.xs = [];', 'this.xs.push(1);', 'this.reset();'])(
  'cannot use the initial contents after %s',
  async (change) => {
    const source = label(`
  reset() { this.xs = []; }
  /** @returns {boolean}
   * @ensures result */
  changed() {
    const before = this.xs.includes(1);
    ${change}
    return before === this.xs.includes(1);
  }`);
    expect((await check(source)).verified).toEqual([]);
  },
);

test('TypeScript fields of strings and numbers', async () => {
  const source = `
export class Catalog {
  names: string[] = [];
  prices: number[] = [];
  /** @ensures result === this.names.includes(s) */
  has(s: string): boolean { return this.names.includes(s); }
  /** @ensures result.length === this.prices.length */
  copy(): readonly number[] { return this.prices.map(x => x); }
}`;
  expect(await check(source, true)).toEqual({ verified: ['Catalog.has', 'Catalog.copy'], messages: [] });
  expect((await check(source.replace('return this.names.includes(s);', 'return false;'), true)).verified).toEqual([
    'Catalog.copy',
  ]);
});

test('a readonly scalar field can be a result, but a missing field cannot', async () => {
  const src = `export class Box {
    xs: readonly number[] = [];
    /** @ensures result.length === this.xs.length */
    values(): readonly number[] { return this.xs; }
  }`;
  expect(await check(src, true)).toEqual({ verified: ['Box.values'], messages: [] });
  expect((await check(src.replace('return this.xs;', 'return [];'), true)).messages).toContain('Postcondition failed');
  expect((await check(src.replace('xs: readonly number[] = [];', 'xs!: readonly number[];'), true)).verified).toEqual(
    [],
  );
});

test('another array field may alias the field being read', async () => {
  const source = `export class Alias {
    xs: number[] = [];
    ys: number[] = [];
    /** @requires this.ys.length === 1
     * @ensures result */
    changed(): boolean {
      const before = this.xs.includes(1);
      this.ys[0] = 1;
      return before === this.xs.includes(1);
    }
  }`;
  expect((await check(source, true)).verified).toEqual([]);
});

test('a reset replaces the array between two reads', async () => {
  const source = label(`
  /** @returns {boolean}
   * @ensures result === old(this.xs.includes(1))
   * @ensures this.xs.length === 0
   * @ensures !this.xs.includes(1) */
  clear() {
    const before = this.xs.includes(1);
    this.xs = [];
    return before && !this.xs.includes(1);
  }`);
  expect(await check(source)).toEqual({ verified: ['Label.clear'], messages: [] });
  expect((await check(source.replace('old(this.xs.includes(1))', 'this.xs.includes(1)'))).messages).toContain(
    'Postcondition failed',
  );
  expect(
    (await check(source.replace('@returns {boolean}', '@returns {boolean}\n   * @writes none'))).messages,
  ).toContain('Undeclared write of this.xs in clear');
  expect((await check(source.replace('before && !', 'before && '))).messages).toContain('Postcondition failed');
});

test('a conditional reset leaves the earlier binding alone on the other path', async () => {
  const source = `export class Catalog {
    names: string[] = [];
    /** @requires this.names.includes(s)
     * @ensures this.names.includes(s) === !clear
     * @ensures result.length === (clear ? 0 : old(this.names.length)) */
    choose(s: string, clear: boolean): readonly string[] {
      if (clear) this.names = [];
      return this.names;
    }
  }`;
  expect(await check(source, true)).toEqual({ verified: ['Catalog.choose'], messages: [] });
  expect((await check(source.replace('if (clear)', 'if (!clear)'), true)).messages).toContain('Postcondition failed');
  expect((await check(source.replace('if (clear)', ''), true)).messages).toContain('Postcondition failed');
  expect((await check(source.replace('old(this.names.length)', '0'), true)).messages).toContain('Postcondition failed');
});

test('a direct reset does not legitimize writes through another receiver', async () => {
  const source = `export class Catalog {
    names: string[] = [];
    /** @requires this.names.includes(s)
     * @ensures this.names.includes(s) === !clear */
    choose(s: string, clear: boolean, other: Catalog): void {
      if (clear) this.names = [];
      else other.names = [];
    }
  }`;
  expect((await check(source.replace('else other.names = [];', ''), true)).verified).toEqual(['Catalog.choose']);
  expect((await check(source, true)).verified).toEqual([]);
});

test('the field on the heap and a local holding its original array stay distinct after replacement', async () => {
  const source = label(`
  get size() { return this.xs.length; }
  /** @requires this.xs.includes(1)
   * @ensures result */
  clear() {
    const saved = this.xs;
    this.xs = [];
    return saved.includes(1) && this.size === 0;
  }`);
  expect(await check(source)).toEqual({ verified: ['Label.clear'], messages: [] });
  expect((await check(source.replace('saved.includes', 'this.xs.includes'))).messages).toContain(
    'Postcondition failed',
  );
  expect((await check(source.replace('this.size === 0', 'this.size > 0'))).messages).toContain('Postcondition failed');
});
