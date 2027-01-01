import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, expect, test } from 'vitest';
import { firstMaximum, firstMinimum, noNaN, someAtLeast, uintRange } from '../packages/core/src/annotations.js';
import { verify } from '../packages/core/src/verify.js';

const dir = mkdtempSync(join(tmpdir(), 'verifyscript-reductions-'));
afterAll(() => rmSync(dir, { recursive: true, force: true }));
let id = 0;
function check(text: string, numericMode: 'float64' | 'safe-integer' = 'float64') {
  const path = join(dir, 'reduce' + id++ + '.js');
  writeFileSync(path, text);
  return verify([path], { isolated: true, numericMode });
}
const scan = `/** @param {Array<number>} data
 * @ensures result === someAtLeast(data, 65535)
 */
function large(data){
 for(let j=data.length-1;j>=0;--j){
  if(data[j]>=65535)return true;
 }
 return false;
}`;
const min = `/** @param {Array<number>} items
 * @requires noNaN(items)
 * @ensures Object.is(result,firstMinimum(items))
 */
function least(items){
 if(items.length===0)return Infinity;
 let v=items[0];
 for(let j=1,n=items.length;j<n;++j){
  if(items[j]<v)v=items[j];
 }
 return v;
}`;
test('checks arbitrary array lengths with separate extremum and threshold obligations', async () => {
  const max = min
    .replace('least', 'greatest')
    .replace('firstMinimum', 'firstMaximum')
    .replace('return Infinity', 'return -Infinity')
    .replace('[j]<v', '[j]>v');
  expect(await check([scan, min, max].join('\n'))).toEqual({
    verified: ['large', 'least', 'greatest'],
    diagnostics: [],
  });
  expect((await check(scan, 'safe-integer')).diagnostics).toHaveLength(1);
});
test('strict threshold comparison misses the primitive restart value', async () => {
  const result = await check(
    scan
      .replace('@ensures ', '@ensures threshold: ')
      .replace('data, 65535', 'data, Uint16.MAX_VALUE')
      .replace('>=65535', '>65535'),
  );
  expect(result.diagnostics[0]).toMatchObject({
    clause: 'threshold',
    line: 2,
    message: expect.stringContaining('Postcondition failed'),
  });
});
test('replacing strict order can lose the sign of the first zero', async () => {
  const loose = min.replace('[j]<v', '[j]<=v');
  expect((await check(loose)).diagnostics).toMatchObject([
    { message: expect.stringContaining('Postcondition failed'), line: 3 },
  ]);
  // The same loop has the right value, apart from the sign.
  const value = loose.replace('Object.is(result,firstMinimum(items))', 'result === firstMinimum(items)');
  expect(await check(value)).toEqual({ verified: ['least'], diagnostics: [] });
});

const postcondition = 'Postcondition failed';
const invariant = 'Supply an explicit loop invariant';
const unsupported = 'Unsupported loop';
const bounds = 'Array index out of bounds';
test.each([
  [scan, '--j', '++j', unsupported],
  [scan, '--j', 'j-=2', postcondition],
  [scan, '--j', 'j=5', unsupported],
  [scan, 'data.length-1', 'data.length', bounds],
  [scan, 'data.length-1', 'data.length-2', postcondition],
  [scan, 'j>=0', 'j>0', postcondition],
  [scan, 'j>=0', 'j>=1', postcondition],
  [scan, 'j>=0', 'j>=data.length', postcondition],
  [scan, 'j>=0', 'j+1>=0', bounds],
  [scan, 'let j=data.length-1;j>=0;--j){\n  if(data[j]', 'let j=5n;j>=0n;--j){\n  if(data[0]', bounds],
  [scan, 'return true;', 'return true; --j;', invariant],
  [scan, 'return true;', 'return true; break;', postcondition],
  [scan, 'return true', 'return\ntrue', 'Unsupported statement'],
  [scan, 'return false', 'return true', postcondition],
  [scan, '>=65535', '>=65536', postcondition],
  [scan, '>=65535', '<65535', postcondition],
  [scan, 'if(data[j]>=65535)', 'if(!(data[j]<65535))', postcondition],
  [scan, 'data[j]', 'data[j-1]', bounds],
  [scan, 'let j', 'let data', 'TS'],
  [scan, 'function large', 'async function large', 'Other code can change data before the caller'],
  [scan, 'data){', 'data=[0]){', 'default'],
  [scan, 'Array<number>', 'Array<string>', 'TS2345'],
  [scan, 'Array<number>', 'Array<int>', 'Expected an array of float64 values'],
  [scan, 'someAtLeast(data', 'someAtLeast(other', 'TS2304'],
  [scan, 'someAtLeast(data', 'someAtLeast([1]', 'Expected an array of float64 values'],
  [scan, 'for(', 'data[0]=1; for(', 'data is an object that this function or its callers can change'],
  [scan, 'return false', 'return noNaN(data)', 'noNaN is proof-only'],
  [min, '@requires noNaN(items)', '', postcondition],
  [min, 'j<n', 'j<=n', bounds],
  [min, 'j<n', 'j<n-1', postcondition],
  [min, 'n=items.length', 'n=items.length-1', postcondition],
  [min, 'j=1', 'j=2', postcondition],
  [min, 'v=items[j]', 'v=items[0]', postcondition],
  [min, '[j]<v', '[j]>v', postcondition],
  [min, 'return Infinity', 'return -Infinity', postcondition],
  [min, 'items[0]', 'items[1]', bounds],
  [min, 'return v', 'return 0', postcondition],
  [min, 'firstMinimum', 'firstMaximum', postcondition],
  [min, 'Object.is(result,firstMinimum(items))', 'firstMinimum(items) < firstMaximum(items)', postcondition],
])('rejects a wrong reduction %#', async (source, before, after, message) => {
  expect(source).toContain(before);
  const report = await check(source.replace(before, after));
  expect(report.verified).toEqual([]);
  expect(report.diagnostics.map((d) => d.message).join('\n')).toContain(message);
});

test.each([
  ['an empty array default', scan.replace('data){', 'data=[]){')],
  ['a decrement as an assignment', scan.replace('--j', 'j-=1')],
  ['a forward scan', scan.replace('let j=data.length-1;j>=0;--j', 'let j=0,n=data.length;j<n;j++')],
  ['another precondition', scan.replace('@ensures', '@requires data.length > 3\n * @ensures')],
  [
    'a complement without NaN',
    scan.replace('@ensures', '@requires noNaN(data)\n * @ensures').replace('data[j]>=65535', '!(data[j]<65535)'),
  ],
  [
    'a limit parameter',
    scan
      .replace('*/', '* @param {float64} k */')
      .replace('data, 65535', 'data, k')
      .replace('large(data', 'large(data, k')
      .replace('>=65535', '>=k'),
  ],
  [
    'the length of another array',
    scan
      .replace('*/', '* @param {Array<number>} other\n * @requires other.length === data.length */')
      .replace('large(data', 'large(data, other')
      .replace('data.length-1', 'other.length-1'),
  ],
  ['an accumulator that starts at infinity', min.replace('v=items[0]', 'v=Infinity').replace('j=1', 'j=0')],
  ['an arrow', min.replace('function least(items)', 'const least = (items) =>') + ';'],
])('verifies %s', async (_, source) => {
  expect((await check(source)).diagnostics).toEqual([]);
});

test('a caller uses the reduction of the array that it passes', async () => {
  const call = (requires: string, array: string) =>
    min +
    `\n/** @param {Array<number>} a\n * @param {Array<number>} b\n * @returns {number}\n${requires} * @ensures Object.is(result, firstMinimum(${array}))\n */\nfunction caller(a, b) { return least(a); }`;
  const safe = ' * @requires noNaN(a)\n';
  expect((await check(call(safe, 'a'))).verified).toEqual(['least', 'caller']);
  expect((await check(call(safe, 'b'))).verified).toEqual(['least']);
  expect((await check(call('', 'a'))).diagnostics[0]?.message).toContain('Precondition failed calling least');
});

test('verified reductions agree with execution', async () => {
  const values = [0, -0, 1, 5, Infinity, -Infinity, NaN];
  const arrays = [
    [],
    ...values.flatMap((x) => [[x], ...values.flatMap((y) => [[x, y], ...values.map((z) => [x, y, z])])]),
  ];
  let verified = 0;
  for (const compare of ['<', '<=', '>', '>='])
    for (const head of ['let i=1,l=a.length;i<l;++i', 'let i=a.length-1;i>=0;--i'])
      for (const post of ['Object.is(result, firstMinimum(a))', 'result === firstMaximum(a)'])
        for (const pre of ['noNaN(a)', 'a.length >= 0']) {
          const empty = post.includes('Min') ? 'Infinity' : '-Infinity';
          const code = `function f(a){ if(a.length===0)return ${empty}; let m=a[0]; for(${head}){ if(a[i]${compare}m)m=a[i]; } return m; }`;
          const text = `/** @param {Array<number>} a\n * @returns {number}\n * @requires ${pre}\n * @ensures ${post}\n */\n${code}`;
          if (!(await check(text)).verified.length) continue;
          verified++;
          const holds = new Function(
            'a',
            'noNaN',
            'firstMinimum',
            'firstMaximum',
            `${code} const result = f(a); return !(${pre}) || ${post};`,
          );
          for (const a of arrays) expect(holds(a, noNaN, firstMinimum, firstMaximum), text + a).toBe(true);
        }
  expect(verified).toBeGreaterThanOrEqual(3);
}, 120_000);

test('the contract functions run', () => {
  expect([someAtLeast([1, 5], 5), someAtLeast([NaN, 4], 5), someAtLeast([], 5)]).toEqual([true, false, false]);
  expect([uintRange(5, 5), uintRange(6, 5), uintRange(-1, 5), uintRange(0.5, 5)]).toEqual([true, false, false, false]);
  expect([noNaN([]), noNaN([1, NaN])]).toEqual([true, false]);
  expect([firstMinimum([]), firstMinimum([1, -0, 0])]).toEqual([Infinity, -0]);
  expect([firstMaximum([]), firstMaximum([-1, 0, -0])]).toEqual([-Infinity, 0]);
});

test('array reductions accept explicit binary64 values and preserve result kinds', async () => {
  const typed = min.replace('Array<number>', 'Array<float64>').replace('@requires', '@return {float64}\n * @requires');
  expect(await check(typed)).toEqual({ verified: ['least'], diagnostics: [] });
  expect((await check(typed.replace('{float64}', '{FiniteNumber}'))).verified).toEqual([]);
  expect((await check(scan.replace('@ensures', '@return {float64}\n * @ensures'))).verified).toEqual([]);
});

test('reduction postconditions must provide a predicate', async () => {
  const report = await check(scan.replace('result === someAtLeast(data, 65535)', ''));
  expect(report.verified).toEqual([]);
  expect(report.diagnostics[0]?.message).toContain('one expression on one line after @ensures');
});

test.each(['bigint', 'number'])(
  'infers the exact left sum of %s arrays',
  async (type) => {
    const zero = type === 'bigint' ? '0n' : '0';
    const sum = `xs.reduce((acc, x) => acc + x, ${zero})`;
    const post = type === 'bigint' ? `result === ${sum}` : `Object.is(result, ${sum})`;
    const code = `/** @param {readonly ${type}[]} xs
 * @returns {${type}}
 * @ensures ${post}
 */
export function total(xs) {
  let s = ${zero};
  for (let i = 0; i < xs.length; i++) s += xs[i];
  return s;
}`;
    expect(await check(code)).toEqual({ verified: ['total'], diagnostics: [] });
    expect((await check(code.replace('s +=', 's -='))).verified).toEqual([]);
  },
  60000,
);

test('a zero-seeded float sum preserves the order of rounding and the sign of its seed', async () => {
  const sum = (xs: number[]) => xs.reduce((s, x) => s + x, 0);
  expect(sum([1e20, -1e20, 1])).toBe(1);
  expect(sum([1, -1e20, 1e20])).toBe(0);
  const code = `/** @param {readonly number[]} xs
 * @returns {number}
 * @ensures Object.is(result, xs.reduce((s, x) => s + x, 0))
 */
export function total(xs) {
  let s = 0;
  for (let i = 0; i < xs.length; i++) s += xs[i];
  return s;
}`;
  expect((await check(code.replace('let s = 0;', 'let s = -0;'))).verified).toEqual([]);
  expect((await check(code.replace('xs[i]', 'xs[xs.length - 1 - i]'))).verified).toEqual([]);
}, 60_000);
