import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, expect, test } from 'vitest';
import { verify } from '../packages/core/src/verify.js';

const dir = mkdtempSync(join(tmpdir(), 'verifyscript-regressions-'));
afterAll(() => rmSync(dir, { recursive: true, force: true }));
test.each([false, true])('#1751 isolated=%s', async (isolated) => {
  const file = join(dir, '1751.js');
  writeFileSync(
    file,
    String.raw`/** @type {Record<string, string>} */
const plain = {
        a: 'one item',
        b: 'one box',
        c: 'one car',
        cc: '%d cars',
        d: 'one road',
        e: 'one tree',
        ee: '%d trees',
        f: 'one bird',
        ff: '%d birds',
    },
    /** @type {Record<string, string>} */
    marked = {
        a: 'any item',
        b: 'any box',
        c: 'any car',
        cc: '%d of the cars',
        d: 'any road',
        e: 'any tree',
        ee: '%d of the trees',
        f: 'any bird',
        ff: '%d of the birds',
    };

/**
 * @param {string} key
 * @param {int} count
 * @param {boolean} mark
 * @returns {string}
 * @requires 0 <= count
 * @requires key === 'a' || key === 'b' || key === 'c' || key === 'cc' || key === 'd' || key === 'e' || key === 'ee' || key === 'f' || key === 'ff'
 * @ensures cars: implies(key === 'cc' && mark, result === String(count) + ' of the cars')
 * @ensures start: implies(key === 'cc' || key === 'ee' || key === 'ff', result.startsWith(String(count) + ' '))
 */
export function describe(key, count, mark) {
    const text = mark ? marked[key] : plain[key];
    return text.replace('%d', String(count));
}
`,
  );
  const report = await verify([file], { isolated });
  expect(report.diagnostics).toEqual([]);
  expect(report.verified.length).toBeGreaterThan(0);
});
test.each([false, true])('#1752 isolated=%s', async (isolated) => {
  const file = join(dir, '1752.js');
  writeFileSync(
    file,
    String.raw`/** @type {Record<string, string>} */
const units = {
${Array.from({ length: 60 }, (_, index) => `k${index}: 'v${Math.floor(index / 3)}'`).join(',\n')}
};

/**
 * @param {string} key
 * @returns {string}
 * @requires Object.hasOwn(units, key)
 * @ensures first: implies(key === 'k0' || key === 'k1' || key === 'k2', result === 'v0')
 */
export function unit(key) {
    return units[key] || units[key.toLowerCase()];
}
`,
  );
  const report = await verify([file], { isolated });
  expect(report.diagnostics).toEqual([]);
  expect(report.verified.length).toBeGreaterThan(0);
});

test.each([false, true])('keeps the second key and an empty value, isolated=%s', async (isolated) => {
  const file = join(dir, 'wrong.js');
  writeFileSync(
    file,
    `/** @type {Record<string,string>} */
 const labels={a:'yes',b:''};
 /** @param {string} key
  * @returns {string}
  * @requires Object.hasOwn(labels,key)
  * @ensures implies(key==='a' || key==='b',result==='yes') */
 export function f(key){return labels[key] || 'no';}`,
  );
  const report = await verify([file], { isolated });
  expect(report.verified).toEqual([]);
  expect(report.diagnostics[0]?.message).toContain('Postcondition failed');
});

test('first fixed-width match across a choice of literal templates', async () => {
  const file = join(dir, 'templates.js');
  writeFileSync(
    file,
    `/** @param {int} n
 * @param {string} key
 * @returns {string}
 * @requires 0 <= n
 * @ensures implies(key === 'minutes', result === String(n) + ' मिनिटे')
 * @ensures implies(key === 'hours', result === 'at ' + String(n) + ' %d')
 * @ensures implies(key === 'other', result === 'none') */
 export function format(n,key) {
   let template='none';
   switch(key) {
    case 'minutes': template='%d मिनिटे'; break;
    case 'hours': template='at %D %d'; break;
   }
   return template.replace(/%d/i,String(n));
 }
 /** @param {boolean} flag
 * @returns {string}
 * @ensures result === 'xy' */
 export function wrong(flag) {
   return (flag ? '%D%D' : 'xy').replace(/%d/i,'xy');
 }`,
  );
  const report = await verify([file], { isolated: true });
  expect(report.verified).toEqual(['format']);
  expect(report.diagnostics.map((d) => d.message)).toEqual(['Postcondition failed']);
});

test('#2300 keeps a claim that only joins the guarded text', async () => {
  const file = join(dir, '2300.js');
  const code = (sep: string) => `/**
 * @param {string} str
 * @param {int} size
 * @param {int} secondary
 * @param {string} sep
 * @returns {string}
 * @requires size >= 0 && secondary >= 0 && size <= 1000000000 && secondary <= 1000000000
 * @ensures digits: implies(sep === '${sep}', result === str)
 */
export function groupDigits(str, size, secondary, sep) {
  const i = str.length - size;
  if (size === 0 || i <= 0) return str;
  const next = secondary || size;
  let k = i % next || next;
  let res = str.slice(0, k);
  /**
   * @invariant 0 < k && k <= i
   * @invariant (i - k) % next === 0
   * @invariant res.length >= k
   * @invariant implies(sep === '${sep}', res === str.slice(0, k))
   * @decreases i - k
   */
  for (; k < i; k += next) res += sep + str.slice(k, k + next);
  return res + sep + str.slice(i);
}`;
  writeFileSync(file, code(''));
  expect(await verify([file], { isolated: true })).toMatchObject({ verified: ['groupDigits'], diagnostics: [] });
  writeFileSync(file, code('x'));
  const wrong = await verify([file], { isolated: true });
  expect(wrong.verified).toEqual([]);
  expect(wrong.diagnostics.length).toBeGreaterThan(0);
});
