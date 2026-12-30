import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, expect, test } from 'vitest';
import { verify } from '../packages/core/src/verify.js';

// `f(x = value)` is checked as `x = value` before the statement, so the order of evaluation decides what is accepted.
const dir = mkdtempSync(join(tmpdir(), 'verifyscript-nested-assignments-'));
afterAll(() => rmSync(dir, { recursive: true, force: true }));
let index = 0;
async function check(code: string, isolated = true) {
  const path = join(dir, `case${++index}.js`);
  writeFileSync(path, code);
  const { verified, diagnostics } = await verify([path], isolated ? { isolated } : { numericMode: 'float64' });
  return { verified, diagnostics, messages: diagnostics.map((d) => d.message).join('\n') };
}
const f = (body: string, ensures: string) => `/** @param {float64} x
 * @param {float64} y
 * @returns {float64}
 * @ensures ${ensures} */
export function f(x, y) {
  ${body}
}
`;
const helpers = `/** @param {float64} a
 * @param {float64} b
 * @param {float64} c
 * @returns {float64}
 * @ensures Object.is(result, a === 5 ? b : c) */
export function pick(a, b, c) { return a === 5 ? b : c; }
`;
const inputs = [0, -0, 1, 2.5, 5, -3, NaN, Infinity];

test.each([
  ['the parameter of the issue', 'return Number.isFinite(x = +x) ? x : 0;', 'Number.isFinite(result)', 'result === x'],
  ['a constant', 'return Number.isFinite(x = 1) ? x : 0;', 'result === 1', 'result === 0'],
  ['the parameter at entry in a contract', 'return Math.abs(x = 7);', 'result === 7', 'Object.is(result, x)'],
  ['a later argument', 'return pick(5, x = 1, x);', 'result === 1', 'Object.is(result, x)'],
  ['a later read of the new value', 'return pick(4, x = 1, x);', 'result === 1', 'Object.is(result, x)'],
  ['a right side with the old value', 'return pick(x = y, x, 3);', 'result === (y === 5 ? 5 : 3)', 'result === 3'],
  ['two variables', 'return pick(x = 5, y = x, 3);', 'result === 5', 'Object.is(result, y)'],
  ['an assignment in another', 'return Math.abs(x = Math.abs(y = 2)) - y;', 'result === 0', 'result === 1'],
  ['a chain', 'x = y = 4; return x - y;', 'result === 0', 'result === 1'],
  ['an operand', 'return (x = 2) * x;', 'result === 4', 'Object.is(result, 2 * x)'],
  ['the variable that the statement assigns', 'x = Math.abs(x = -3); return x;', 'result === 3', 'result === -3'],
  ['a declaration', 'const a = Math.abs(x = -3); return a + x;', 'result === 0', 'result === 6'],
  [
    'a condition',
    'if (Number.isFinite(x = y)) return 1; return x;',
    'result === 1 || !Number.isFinite(y)',
    'result === 1',
  ],
  [
    'a branch',
    'if (y > 0) return Math.abs(x = 1); return x;',
    'y > 0 ? result === 1 : Object.is(result, x)',
    'result === 1',
  ],
  [
    'a left operand of &&',
    'return Number.isFinite(x = 1) && y > 0 ? x : 2;',
    'result === (y > 0 ? 1 : 2)',
    'result === 1',
  ],
  ['a try block', 'try { return Math.abs(x = 1); } finally { y = x; }', 'result === 1', 'result === 0'],
])('checks an assignment with %s', async (_, body, holds, fails) => {
  const code = (ensures: string) => helpers + f(body, ensures);
  const { f: run } = await import(`data:text/javascript,${encodeURIComponent(code(holds))}`);
  const every = (ensures: string) =>
    inputs.every((x) =>
      inputs.every((y) => new Function('x', 'y', 'result', `return ${ensures}`)(x, y, run(x, y)) as boolean),
    );
  expect([every(holds), every(fails)]).toEqual([true, false]);
  for (const isolated of [true, false])
    expect(await check(code(holds), isolated)).toMatchObject({ verified: ['pick', 'f'], messages: '' });
  const { verified, diagnostics } = await check(code(fails));
  expect(verified).toEqual(['pick']);
  expect(diagnostics).toMatchObject([
    { message: expect.stringMatching(/^Postcondition failed/), line: helpers.split('\n').length + 3 },
  ]);
});

test('a closure that runs after an assignment reads the new value', async () => {
  const code = (body: string, ensures: string) => f(`const g = () => x; ${body}`, ensures);
  const after = 'return (x = 5) + g();';
  const { f: run } = await import(`data:text/javascript,${encodeURIComponent(code(after, 'true'))}`);
  expect(run(1, 2)).toBe(10);
  expect(await check(code(after, 'result === 10'), false)).toMatchObject({ verified: ['f'], messages: '' });
  expect((await check(code(after, 'Object.is(result, 5 + x)'), false)).messages).toContain('Postcondition failed');
  const before = await check(code('return g() + (x = 5);', 'true'), false);
  expect(before.verified).toEqual([]);
  expect(before.messages).toContain('Unsupported binary operator =');
});

test('gives the input of a wrong claim', async () => {
  const { diagnostics } = await check(f('return Number.isFinite(x = 1) ? x : 0;', 'result === 0'));
  expect(diagnostics).toMatchObject([{ message: 'Postcondition failed', line: 4, counterexample: { $result: '1' } }]);
});

const unsupported = 'Unsupported binary operator =. An assignment is a value only for a scalar let or parameter';
test.each([
  ['an earlier argument that reads it', 'return pick(x, x = 1, 2);'],
  ['an earlier operand that reads it', 'return x + (x = 1);'],
  ['an earlier read between two assignments', 'return pick(x = 1, x, x = 2);'],
  ['two assignments of it', 'return pick(x = 1, x = 2, 3);'],
  ['a compound assignment of it', 'x += Math.abs(x = 1); return x;'],
  ['an earlier call', 'return pick(Math.abs(y), x = 1, 2);'],
  ['an earlier calculation', 'return pick(y * 2, x = 1, 2);'],
  ['a right operand of &&', 'return y > 0 && Number.isFinite(x = 1) ? x : 2;'],
  ['a right operand of ||', 'return y > 0 || Number.isFinite(x = 1) ? x : 2;'],
  ['an arm of ?:', 'return y > 0 ? Math.abs(x = 1) : x;'],
  ['a loop condition', '/** @decreases 1n */ while (Math.abs(x = 1) > 2) { y = 1; } return x;'],
  ['a for loop', 'for (let i = Math.abs(x = 1); i < 1; i++) { y = 1; } return x;'],
  ['a second declaration', 'const a = 1, b = Math.abs(x = 1); return a + b;'],
  ['a callback', 'return [1].map((a) => (x = a))[0];'],
  ['an array literal', 'return [(x = 1)].length;'],
])('refuses an assignment with %s', async (_, body) => {
  const { verified, messages } = await check(helpers + f(body, 'true'));
  expect(verified).toEqual(['pick']);
  expect(messages).not.toBe('');
});

test('says which assignments are values', async () => {
  expect((await check(f('return x + (x = 1);', 'true'))).messages).toContain(unsupported);
  expect((await check(f('return y > 0 ? Math.abs(x = 1) : x;', 'true'))).messages).toContain(unsupported);
});

test.each([
  ['a postcondition', f('return 1;', '(x = 1) === 1')],
  ['a precondition', f('return 1;', 'true').replace('@ensures', '@requires Math.abs(x = 1) === 1\n * @ensures')],
  ['an assertion', f('/** @assert Number.isFinite(x = 1) */\n  return x;', 'result === 1')],
  [
    'an invariant',
    f(
      'let i = 0;\n  /** @invariant Number.isFinite(x = 1)\n   * @decreases 3 - i */\n  while (i < 3) i++;\n  return x;',
      'true',
    ),
  ],
])('refuses an assignment in %s', async (_, code) => {
  for (const isolated of [true, false]) expect((await check(code, isolated)).verified).toEqual([]);
});

test('an array or an object gets no second name', async () => {
  const code = (type: string, body: string) => `/** @param {${type}} a
 * @param {${type}} b
 * @returns {float64}
 * @ensures true */
export function g(a, b) { ${body} }
`;
  expect((await check(code('readonly number[]', 'return (a = b).length;'))).verified).toEqual([]);
  expect((await check(code('{ readonly n: number }', 'return (a = b).n;'))).verified).toEqual([]);
  expect((await check(code('Map<string, number>', 'return (a = b).size;'))).verified).toEqual([]);
});

test('a value of a union keeps the obligations of a statement', async () => {
  const code = (given: string) => `/** @param {string | null} s
 * @param {string | null} t
 * @returns {int}
 * @ensures result === 2 */
export function size(s, t) { return (${given}).length; }
`;
  expect(await check(code("s = 'ab'"))).toMatchObject({ verified: ['size'], messages: '' });
  expect((await check(code("s = 'abc'"))).messages).toBe('Postcondition failed');
  expect((await check(code('s = t'))).verified).toEqual([]);
  expect((await check(code("t ?? (s = 'ab')"))).messages).toContain(unsupported);
});

test('the call around an assignment cannot vouch for its value', async () => {
  const code = (value: string) => `/** @param {int} n
 * @returns {int}
 * @requires n > 0
 * @ensures result === n */
export function positive(n) { return n; }
/** @param {int} x
 * @returns {int}
 * @ensures result > 0 */
export function g(x) { return positive(x = ${value}); }
`;
  expect(await check(code('3'))).toMatchObject({ verified: ['positive', 'g'], messages: '' });
  expect(await check(code('-3'))).toMatchObject({
    verified: ['positive'],
    messages: 'Precondition failed calling positive',
  });
});

test('a handler reads the value that the call left', async () => {
  const code = (body: string, claim: string) => `/** @param {float64} n
 * @returns {float64}
 * @ensures Object.is(result, n) */
export function risky(n) { if (n === 1) throw new Error('one'); return n; }
/** @param {float64} x
 * @returns {float64}
 * @ensures ${claim} */
export function g(x) { try { return risky(x = ${body}); } catch { return x; } }
`;
  expect(await check(code('1', 'result === 1'))).toMatchObject({ verified: ['risky', 'g'], messages: '' });
  expect((await check(code('1', 'Object.is(result, x)'))).verified).toEqual(['risky']);
  // The value throws before the assignment.
  expect((await check(code('risky(1)', 'result === 1'))).verified).toEqual(['risky']);
});

test('a loop forgets a variable that such an assignment changes', async () => {
  const code = (invariant: string, claim: string) => `/** @param {float64} x
 * @param {int} n
 * @returns {float64}
 * @requires n >= 0
 * @ensures ${claim} */
export function g(x, n) {
  const start = x;
  let i = 0;
  /** @invariant 0 <= i && i <= n && ${invariant}
   * @decreases n - i */
  while (i < n) {
    if (Number.isNaN(x = 1)) return 2;
    i++;
  }
  return x;
}
`;
  const kept = '(i > 0 ? x === 1 : Object.is(x, start))';
  expect(await check(code(kept, 'n > 0 ? result === 1 : Object.is(result, x)'))).toMatchObject({ verified: ['g'] });
  expect((await check(code(kept, 'Object.is(result, x)'))).messages).toContain('Postcondition failed');
  expect((await check(code('Object.is(x, start)', 'Object.is(result, x)'))).messages).toContain('Loop invariant');
});

test('checks an assignment in a method', async () => {
  const code = (body: string, claim: string) => `export class Point {
  constructor() { this.x = 0; this.y = 0; }
  /** @param {number} n
   * @returns {number}
   * @ensures ${claim} */
  move(n) { ${body} }
  /** @returns {number}
   * @ensures Object.is(result, this.x) */
  next() { this.x = this.x + 1; return this.x; }
}
`;
  const body = 'this.x = Math.abs(n = 1); this.y = n; return n;';
  expect((await check(code(body, 'this.x === 1 && this.y === 1'))).messages).toBe('');
  expect((await check(code(body, 'Object.is(this.y, n)'))).messages).toBe('Postcondition failed');
  // The call would change the field that JavaScript has already read.
  expect((await check(code('return this.x + (n = this.next());', 'true'))).messages).toContain(unsupported);
});
