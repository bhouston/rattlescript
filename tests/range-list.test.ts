import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, expect, test } from 'vitest';
import { verify } from '../packages/core/src/verify.js';

const dir = mkdtempSync(join(tmpdir(), 'verifyscript-range-list-'));
afterAll(() => rmSync(dir, { recursive: true, force: true }));
let id = 0;
function check(text: string) {
  const path = join(dir, 'buffer' + id++ + '.js');
  writeFileSync(path, text);
  return verify([path], { isolated: true, numericMode: 'float64' });
}
const append = `class Queue {
  /** @param {number} start
   * @param {number} count
   * @requires writableRanges(this.list)
   * @requires this.list.length < 4294967295
   * @ensures appendedRange(this.list, start, count)
   */
  add(start,count){this.list.push({start,count});}
}`;
const clear = `class Queue {
  /** @requires writableRanges(this.list)
   * @ensures this.list.length === 0
   */
  clear(){this.list.length=0;}
}`;

test('appends one range without changing the existing prefix', async () => {
  for (const text of [
    append,
    append.replace('4294967295', 'Uint32.MAX_VALUE'),
    append.replace('{start,count}', '{count: count, start: start}'),
  ])
    expect(await check(text)).toEqual({ verified: ['Queue.add'], diagnostics: [] });
  const bad = await check(append.replace('{start,count}', '{start:count,count:start}'));
  expect(bad.diagnostics[0]?.message).toBe('Postcondition failed');
  expect(bad.diagnostics[0]?.counterexample).toBeDefined();
});
test('clears an existing list', async () => {
  // A method that stores the list makes it a field of the class, which needs a value in a new object.
  const field = '/** @type {Array<{start: number, count: number}>} */\n  list = [];';
  const store = clear.replace('class Queue {', 'class Queue {\n  ' + field);
  for (const text of [clear, store.replace('this.list.length=0', 'this.list=[]')])
    expect(await check(text)).toEqual({ verified: ['Queue.clear'], diagnostics: [] });
  const shorter = '@requires this.list.length > 1\n   * @ensures empty: ';
  const labeled = await check(clear.replace('@ensures ', shorter).replace('length=0', 'length=1'));
  expect(labeled.diagnostics[0]).toMatchObject({ clause: 'empty', line: 4 });
  for (const replacement of ['length=1', 'length=4294967296', 'length+=0', 'other=0', 'length=start'])
    expect((await check(clear.replace('length=0', replacement))).verified).toEqual([]);
  expect((await check(store.replace('this.list.length=0', 'this.list=[1]'))).verified).toEqual([]);
});
test.each([
  ['this.list.length < 4294967295', 'this.list.length <= 4294967295'],
  ['4294967295', '4294 967295'],
  ['this.list.length', 'this.other.length'],
  ['@requires this.list.length < 4294967295', ''],
  ['this.list.push', 'this.other.push'],
  ['this.list.push', 'this.list.unshift'],
  ['this.list.push', 'this.list.length=0; this.list.push'],
  ['{start,count}', '{start,count},{}'],
  ['{start,count}', '{start, ...count}'],
  ['{start,count}', '{start, count: count++}'],
  ['{start,count}', '{start, start}'],
  ['{start,count}', '{start, [count]:count}'],
  ['appendedRange(this.list', 'appendedRange(this.other'],
  ['appendedRange(this.list', 'appendedRange(this.list, count'],
  ['{number}', '{string}'],
])('rejects unsafe range operation %s -> %s', async (from, to) => {
  const result = await check(append.replace(from, to));
  expect(result.verified).toEqual([]);
  expect(result.diagnostics.length).toBeGreaterThan(0);
});

test('both append contracts preserve binary64 payloads and reject unmodeled domains', async () => {
  for (const source of [
    append,
    append
      .replace('4294967295', 'Uint32.MAX_VALUE')
      .replace('appendedRange(this.list, start, count)', 'appended(this.list, {start, count})'),
  ]) {
    const typed = source.replaceAll('{number}', '{float64}');
    expect(await check(typed)).toEqual({ verified: ['Queue.add'], diagnostics: [] });
    expect((await check(typed.replace('{float64}', '{uint8}'))).verified).toEqual(['Queue.add']);
    expect((await check(typed.replace('@requires', '@return {float64}\n * @requires'))).verified).toEqual([]);
    expect(
      (await check(typed.replace('push({start,count})', 'push({start:count,count:start})'))).diagnostics[0]?.message,
    ).toBe('Postcondition failed');
  }
});

test('an empty range list precondition is diagnosed', async () => {
  const report = await check(append.replace('this.list.length < 4294967295', ''));
  expect(report.diagnostics[0]?.message).toBe('Expected one contract argument');
});

test('a contract can name a getter that returns the field', async () => {
  const members = (getter: string) => `class Queue {
  constructor(){
    /** @type {Array<{start: number, count: number}>} */
    this.items=[];
    /** @type {Array<{start: number, count: number}>} */
    this.others=[];
    this.n=0;
  }
  ${getter}`;
  const returns = 'get list(){return this.items;}';
  for (const source of [append, clear]) {
    const through = source.replace('class Queue {', members(returns));
    const name = source === append ? 'Queue.add' : 'Queue.clear';
    expect(await check(through)).toEqual({ verified: [name], diagnostics: [] });
    // The body uses the field that the getter returns, or another one.
    const body = /(\{)this\.list(?=[^{}]*[{;])/;
    expect((await check(through.replace(body, '$1this.items'))).verified).toEqual([name]);
    expect(
      (await check(through.replace(returns, 'get list(){return this.others;}').replace(body, '$1this.items'))).verified,
    ).toEqual([]);
    for (const getter of [
      'return this.n>0?this.items:this.others;',
      'this.n=1;return this.items;',
      'return this.list;',
    ])
      expect((await check(source.replace('class Queue {', members(`get list(){${getter}}`)))).verified).toEqual([]);
  }
  const swapped = append
    .replace('{start,count}', '{start:count,count:start}')
    .replace('class Queue {', members(returns));
  expect((await check(swapped)).diagnostics[0]?.message).toBe('Postcondition failed');
});
