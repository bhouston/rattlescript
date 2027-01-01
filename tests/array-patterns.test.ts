import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, expect, test } from 'vitest';
import { verify } from '../packages/core/src/verify.js';
import { expectProofPair } from './proof-pair.js';

const dir = mkdtempSync(join(tmpdir(), 'verifyscript-array-patterns-'));
afterAll(() => rmSync(dir, { recursive: true, force: true }));
let id = 0;
function check(text: string, isolated: boolean) {
  const file = join(dir, 'input' + ++id + '.js');
  writeFileSync(file, text);
  return verify([file], { isolated });
}

test.each([true, false])('array result patterns prove bounds, isolated %s', async (isolated) => {
  const text = `/** @param {number} v
 * @returns {readonly number[]}
 * @ensures result.length === 2 && Object.is(result[0],v) && Object.is(result[1],v) */
 export function pair(v){return [v,v];}
 /** @param {number} v
 * @returns {number}
 * @ensures Object.is(result,v) */
 export function second(v){const [a,b]=pair(v);return b;}`;
  expect(await check(text, isolated)).toEqual({ verified: ['pair', 'second'], diagnostics: [] });
  expect((await check(text.replace('[a,b]', '[a,,b]'), isolated)).diagnostics[0]?.message).toMatch(/bounds/);
  expect((await check(text.replace('[a,b]', '[a,b=0]'), isolated)).verified).not.toContain('second');
});

test('a rest element gets the tail of a dense array', async () => {
  await expectProofPair({
    source: `/** @ensures target: result === (words.length ? words.length - 1 : 0) */
    export function subject(words:readonly string[]): number {
      if (words.length === 0) return 0;
      const [first,...others] = words;
      return others.length;
    }`,
    property: 'result === (words.length ? words.length - 1 : 0)',
    replacement: 'result === words.length',
    witness: { words: expect.any(String) },
  });
});

test('the head must be in bounds and skipped positions count toward the rest offset', async () => {
  const text = `/** @param {readonly string[]} xs
   * @returns {string}
   * @requires xs.length > 2
   * @ensures result === xs[2] */
   export function third(xs){const [first,, ...tail] = xs; return tail[0];}`;
  expect(await check(text, false)).toEqual({ verified: ['third'], diagnostics: [] });
  const empty = text
    .replace('> 2', '=== 0')
    .replace('result === xs[2]', 'true')
    .replace('return tail[0]', 'return first');
  expect((await check(empty, false)).diagnostics[0]?.message).toMatch(/bounds/);
});

test.each([true, false])('a swap reads both old values before assigning, isolated %s', async (isolated) => {
  const text = `/** @param {number} a
 * @param {number} b
 * @returns {number}
 * @requires Number.isFinite(a) && Number.isFinite(b)
 * @ensures result === Math.min(a,b) */
 export function smaller(a,b){let low=a;let high=b;if(low>high)[low,high]=[high,low];return low;}`;
  expect(await check(text, isolated)).toEqual({ verified: ['smaller'], diagnostics: [] });
  expect((await check(text.replace('min', 'max').replace('return low', 'return high'), isolated)).verified).toEqual([
    'smaller',
  ]);
  expect((await check(text.replace('return low', 'return high'), isolated)).verified).toEqual([]);
  expect((await check(text.replace('let low', 'const low'), isolated)).verified).toEqual([]);
});

test('an array literal supplies each constant in order', async () => {
  await expectProofPair({
    source: `/** @ensures target: result === text + ',' */
    export const subject = (text: string): string => {
      const [comma, _dot] = [',', '.'];
      return text + comma;
    }`,
    property: "result === text + ','",
    replacement: "result === text + '.'",
    witness: { text: '""' },
  });
});

test('a conditional chooses a single array literal', async () => {
  await expectProofPair({
    source: `/** @ensures target: result <= 0 */
    export const subject = (name: string, other: string) => {
      const [shorter, longer] = name.length <= other.length ? [name, other] : [other, name];
      return shorter.length - longer.length;
    };`,
    property: 'result <= 0',
    replacement: 'result > 0',
    witness: { name: expect.any(String), other: expect.any(String) },
  });
});

test('a pattern with a default on a literal is refused', async () => {
  const text = `/** @returns {string}
   * @ensures true */
   export function mark(){const [a = 'x'] = ['y'];return a;}`;
  expect((await check(text, false)).diagnostics[0]?.message).toMatch(/plain names/);
});

test('a skipped element still checks bounds on the chosen branch', async () => {
  const text = `/** @param {readonly string[]} xs
   * @returns {string}
   * @ensures result === 'y' */
   export function mark(xs){const [,a] = xs.length ? [xs[0], 'y'] : ['x', 'y'];return a;}`;
  expect(await check(text, false)).toEqual({ verified: ['mark'], diagnostics: [] });
  expect((await check(text.replace('xs.length ?', '!xs.length ?'), false)).diagnostics[0]?.message).toMatch(/bounds/);
});
