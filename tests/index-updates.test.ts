import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, expect, test } from 'vitest';
import { verify } from '../packages/core/src/verify.js';

const dir = mkdtempSync(join(tmpdir(), 'rattlescript-index-updates-'));
afterAll(() => rmSync(dir, { recursive: true, force: true }));
let index = 0;
async function check(code: string, isolated = false) {
  const path = join(dir, `case${++index}.js`);
  writeFileSync(path, code);
  const { verified, diagnostics } = await verify([path], { isolated });
  return { verified, messages: diagnostics.map((d) => d.message).join('\n') };
}
const f = (body: string, ensures: string, requires = 'xs.length >= 3') => `/** @param {readonly number[]} xs
 * @returns {number}
 * @requires ${requires}
 * @ensures ${ensures} */
export function f(xs) {
  let i = 0;
  let j = 2;
  ${body}
}
`;

test.each([
  ['a postfix update', 'const a = xs[i++]; return i === 1 ? a : 9;', 'Object.is(result, xs[0])'],
  ['a prefix update', 'const a = xs[++i]; return i === 1 ? a : 9;', 'Object.is(result, xs[1])'],
  ['a postfix decrement', 'const a = xs[j--]; return j === 1 ? a : 9;', 'Object.is(result, xs[2])'],
  ['a prefix decrement', 'const a = xs[--j]; return j === 1 ? a : 9;', 'Object.is(result, xs[1])'],
  ['a return', 'return xs[i++];', 'Object.is(result, xs[0])'],
  ['two updates', 'const a = xs[i++] + xs[--j]; return i + j === 2 ? a : 9;', 'Object.is(result, xs[0] + xs[1])'],
  ['an assignment', 'let a = xs[2]; a = xs[++i]; return a;', 'Object.is(result, xs[1])'],
  ['a condition', 'const a = xs[i++] > 0 ? 1 : 2; return a;', 'result === (xs[0] > 0 ? 1 : 2)'],
])('checks %s in an index', async (_, body, ensures) => {
  const { f: run } = await import(`data:text/javascript,${encodeURIComponent(f(body, ensures))}`);
  const xs = [5, 7, 11];
  expect(new Function('xs', 'result', `return ${ensures}`)(xs, run(xs))).toBe(true);
  for (const isolated of [false, true]) {
    expect(await check(f(body, ensures), isolated)).toEqual({ verified: ['f'], messages: '' });
    // The same code with the claim of the other order.
    const wrong = ensures.replace(/xs\[(\d)\]/, (__, at) => `xs[${(Number(at) + 1) % 3}]`);
    expect((await check(f(body, wrong), isolated)).verified).toEqual([]);
  }
});

test.each([
  ['the variable twice', 'const a = xs[i++] + i; return a;'],
  ['the assigned variable', 'i = xs[i++]; return i;'],
  ['two updates of a variable', 'const a = xs[i++] - xs[i++]; return a;'],
  ['a right operand', 'const a = j === 2 && xs[i++] > 0; return a ? 1 : 0;'],
  ['a branch', 'const a = j === 2 ? xs[i++] : 0; return a;'],
  ['a test of if', 'if (xs[i++] > 0) return 1; return 0;'],
  ['an argument', 'const a = Math.abs(xs[i++]); return a;'],
  ['a try block', 'try { const a = xs[i++]; return a; } catch { return i; }'],
])('refuses an update with %s', async (_, body) => {
  const { verified, messages } = await check(f(body, 'true'));
  expect(verified).toEqual([]);
  expect(messages).toMatch(/Unsupported (?:\+\+ as a value|statement)/);
});

test('finds an index out of bounds', async () => {
  expect((await check(f('return xs[i++];', 'true', 'xs.length >= 0'))).messages).toBe('Array index out of bounds');
  expect((await check(f('return xs[--i];', 'true'))).messages).toBe('Array index out of bounds');
});

const positives = (store: string, ensures: string) => `/** @param {readonly number[]} xs
 * @returns {readonly number[]}
 * @ensures ${ensures} */
export function positives(xs) {
  let index = -1, count = 0;
  /** @type {number[]} */
  const result = [];
  /** @invariant index >= 0 && index <= xs.length && count === result.length && count <= index
   * @invariant forall(0, count, (k) => result[k] > 0)
   * @decreases xs.length - index */
  while (++index < xs.length) {
    const value = xs[index];
    if (value > 0) {
      ${store}
    }
  }
  return result;
}
`;
test.each([false, true])('adds elements at the end of an array, isolated: %s', async (isolated) => {
  const all = 'result.length <= xs.length && forall(0, result.length, (k) => result[k] > 0)';
  expect(await check(positives('result[count++] = value;', all), isolated)).toEqual({
    verified: ['positives'],
    messages: '',
  });
  const atLength = positives('result[result.length] = value; count++;', all);
  expect(await check(atLength, isolated)).toEqual({ verified: ['positives'], messages: '' });
  expect(
    (await check(positives('result[count++] = value;', 'result.length === xs.length'), isolated)).verified,
  ).toEqual([]);
  // The element after the end would leave a hole.
  expect((await check(positives('result[++count] = value;', 'true'), isolated)).messages).toContain(
    'Array index out of bounds',
  );
});

test('a store in the array keeps its length', async () => {
  const code = (length: number) => `/** @returns {readonly number[]}
 * @ensures result.length === ${length} && result[0] === 9 */
export function g() {
  let i = 0;
  /** @type {number[]} */
  const r = [1, 2];
  r[i++] = 9;
  return r;
}
`;
  expect(await check(code(2))).toEqual({ verified: ['g'], messages: '' });
  expect((await check(code(3))).verified).toEqual([]);
});
