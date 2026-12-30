import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, expect, test } from 'vitest';
import { verify } from '../packages/core/src/index.js';

// A constant that names a function of Math or Number can be called as that function (#550).
const dir = mkdtempSync(join(tmpdir(), 'verifyscript-math-constants-'));
afterAll(() => rmSync(dir, { recursive: true, force: true }));
let count = 0;
async function check(text: string, more: Record<string, string> = {}) {
  const run = 'r' + ++count + '-';
  for (const [name, code] of Object.entries({ 'a.js': text, ...more }))
    writeFileSync(join(dir, run + name), code.replaceAll("'./", "'./" + run));
  const report = await verify([join(dir, run + 'a.js')]);
  return { verified: report.verified.toSorted(), diagnostics: report.diagnostics };
}
const f = (body: string, ensures = 'true', param = 'number', result = 'number') =>
  `/**\n * @param {${param}} a\n * @returns {${result}}\n * @ensures ${ensures}\n */\nexport function f(a) { ${body} }\n`;

const inRange = (keyword: string) => `
${keyword} nativeMax = Math.max,
    nativeMin = Math.min;
/**
 * @param {number} number
 * @param {number} start
 * @param {number} end
 * @returns {boolean}
 * @ensures implies(result, !Number.isNaN(number) && (number < start || number < end))
 */
function baseInRange(number, start, end) {
  return number >= nativeMin(start, end) && number < nativeMax(start, end);
}
export default baseInRange;`;
test.each(['const', 'var'])('the example of issue 550 with %s', async (keyword) => {
  const right = inRange(keyword);
  expect(await check(right)).toEqual({ verified: ['baseInRange'], diagnostics: [] });
  const wrong = await check(right.replace('(number < start || number < end)', 'start <= end'));
  expect(wrong).toMatchObject({ verified: [], diagnostics: [{ message: 'Postcondition failed' }] });
  expect(wrong.diagnostics[0]!.counterexample).toBeDefined();
});

test.each([
  ['Math.floor', 'return m(a);', 'Number.isNaN(a) || result <= a', 'result < a', 'number', 'number'],
  ['(Math.floor)', 'return m(a / 2);', 'result === Math.floor(a / 2)', 'result === Math.ceil(a / 2)', 'int', 'int'],
  ['Number.isNaN', 'return m(a);', 'result === Number.isNaN(a)', 'result', 'number', 'boolean'],
  ['Math.sqrt', 'return a >= 0 ? m(a) : 0;', 'result >= 0', 'result > 0', 'number', 'number'],
  ['Math.max', 'return a.every((x) => m(x, 1) >= 1);', 'result', '!result', 'readonly int[]', 'boolean'],
  [
    'Math.min',
    'let i = 0;\n/** @invariant 0 <= i && (i <= 3)\n@decreases 3 - i */\nwhile (i < m(a, 3)) i++;\nreturn i;',
    'result <= 3',
    'result === 3',
    'int',
    'int',
  ],
])('a call of a constant for %s has the meaning of the member', async (member, body, right, wrong, param, result) => {
  const declaration = `const m = ${member};\n`;
  expect(await check(declaration + f(body, right, param, result))).toEqual({ verified: ['f'], diagnostics: [] });
  expect(await check(declaration + f(body, wrong, param, result))).toMatchObject({
    verified: [],
    diagnostics: [{ message: 'Postcondition failed' }],
  });
});

test('a call keeps the requirement of the member, and Math.random and Number.parseFloat give any value of theirs', async () => {
  const { diagnostics } = await check('const sqrt = Math.sqrt;\n' + f('return sqrt(a);'));
  expect(diagnostics).toMatchObject([{ message: 'Precondition failed calling Math.sqrt' }]);
  const random = await check('const random = Math.random;\n' + f('return random() - random();', 'result === 0'));
  expect(random).toMatchObject({ verified: [], diagnostics: [{ message: 'Postcondition failed' }] });
  // The text decides the number, and 'x' gives NaN.
  const parse = 'const parse = Number.parseFloat;\n';
  expect(await check(parse + f('return parse(a);', 'true', 'string'))).toEqual({ verified: ['f'], diagnostics: [] });
  const number = await check(parse + f('return parse(a);', 'result === result', 'string'));
  expect(number).toMatchObject({ verified: [], diagnostics: [{ message: 'Postcondition failed' }] });
});

test('methods and other files can call such a constant', async () => {
  const method = `const m = Math.max;
export class A {
  /**
   * @param {number} k
   * @ensures Object.is(this.x, Math.max(k, 1))
   */
  set(k) { this.x = m(k, 1); return this; }
}`;
  expect(await check(method)).toEqual({ verified: ['A.set'], diagnostics: [] });
  expect((await check(method.replace('= Math.max', '= Math.min'))).verified).toEqual([]);
  const importing = "import { m } from './b.js';\n" + f('return m(a, 1);', 'Object.is(result, Math.max(a, 1))');
  expect(await check(importing, { 'b.js': 'export const m = Math.max;' })).toEqual({
    verified: ['f'],
    diagnostics: [],
  });
  expect((await check(importing, { 'b.js': 'export const m = Math.min;' })).verified).toEqual([]);
});

const max = 'const m = Math.max;\n';
const typed = 'm is a module constant whose value is unknown here';
test.each([
  [
    'a contract',
    max + f('return Math.max(a, 1);', 'Object.is(result, m(a, 1))'),
    'Calls inside contracts are unsupported',
  ],
  ['a let', 'let m = Math.max;\n' + f('return m(a, 1);'), 'm is a module variable that can change'],
  [
    'a var that is assigned',
    'var m = Math.max;\n' + f('return m(a, 1);') + 'export function g() { m = Math.min; }',
    'is assigned again',
  ],
  ['a shadowing local', max + f('const m = 1; return m(a, 1);'), 'This expression is not callable'],
  ['a type of its own', '/** @type {(a: number, b: number) => number} */\n' + max + f('return m(a, 1);'), typed],
  ['the type any', '/** @type {any} */\n' + max + f('return m(a, 1);'), typed],
  [
    'a constant for the constant',
    max + 'const k = m;\n' + f('return k(a, 1);'),
    'Only direct calls to verified functions',
  ],
  ['a value', max + f('return m;'), 'is not assignable'],
  [
    'an argument',
    'const m = Math.abs;\n' + f('const y = a.map(m); return y.length;', 'true', 'readonly number[]'),
    'with one inline arrow',
  ],
  ['new', max + f('return new m(a, 1);'), "'new' expression"],
  [
    'call',
    max + f('return m.call(null, a, 1);'),
    'call is unsupported on a function. Call the function directly, as in f(x)',
  ],
  [
    'apply',
    max + f('return m.apply(null, [a, 1]);'),
    'apply is unsupported on a function. Call the function directly, as in f(x)',
  ],
  ['a receiver', max + f('return { m }.m(a, 1);'), 'Unsupported expression'],
  ['an optional call', max + f('return m?.(a, 1);'), 'Optional chaining is unsupported'],
  [
    'a replaced member',
    'Math.max = () => 0;\n' + max + f('return m(a, 1);'),
    'This may replace Math or one of its members',
  ],
  ['a Math of the file', 'const Math = { max: (a = 1, b = 1) => a + b };\n' + max + f('return m(a, 1);'), typed],
])('rejects %s', async (_, code, message) => {
  const { verified, diagnostics } = await check(code);
  expect(verified).toEqual([]);
  expect(diagnostics.map((d) => d.message)).toContainEqual(expect.stringContaining(message));
});
