import { mkdtempSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, expect, test } from 'vitest';
import { verify } from '../packages/core/src/verify.js';

const dir = mkdtempSync(join(tmpdir(), 'verifyscript-integer-'));
afterAll(() => rmSync(dir, { recursive: true, force: true }));
let id = 0;
async function check(source: string, float64 = true, queryTimeoutMs?: number) {
  const file = join(dir, 'size' + ++id + '.js');
  writeFileSync(file, source);
  return verify([file], {
    isolated: true,
    numericMode: float64 ? 'float64' : 'safe-integer',
    ...(queryTimeoutMs === undefined ? {} : { queryTimeoutMs }),
  });
}
const fixture = `import {CHUNK} from './size.js';
/** @param {number} n
 * @requires uintRange(n, 100)
 * @ensures result >= n
 * @ensures result % 4 === 0
 * @ensures result < n + 4
 */
function align(n){return n + (4 - n % CHUNK) % CHUNK;}
/** @param {number} [x=1]
 * @requires uintRange(x, 10)
 * @ensures result >= x * x
 */
function square(x=1){const size=x*x;return align(size);}
`;
writeFileSync(join(dir, 'size.js'), 'export const CHUNK=4; throw new Error();');
test('bounded integers prove minimal alignment and expand the real callee', async () => {
  expect(await check(fixture)).toEqual({ verified: ['align', 'square'], diagnostics: [] });
  const bad = await check(fixture.replace('(4 - n % CHUNK) % CHUNK', '(4 - n % CHUNK)'));
  expect(bad.diagnostics[0]?.message).toBe('Postcondition failed');
  expect(await check(fixture, false)).toEqual({ verified: ['align', 'square'], diagnostics: [] });
});
test('negative dividend remainder truncates toward zero', async () => {
  const f = `/** @param {number} n
  * @requires uintRange(n,100)
  * @ensures result <= 0
  */
 function neg(n){ return (0 - n) % 4; }`;
  expect((await check(f)).verified).toEqual(['neg']);
});
test.each([
  ['x, 10', 'x, 11'],
  ['x*x', '9007199254740991+x-9007199254740991'],
  ['n + 4', 'n + 9007199254740991'],
  ['n % CHUNK', 'n % 0'],
  ['n % CHUNK', 'n / 4'],
  ['n % CHUNK', 'n % n'],
  ['n, 100', 'n, 1.5'],
  ['x*x', 'Math.random()'],
  ['x*x', 'align(x);const align=4'],
  ['x*x', 'x; size=3'],
  ['n, 100', 'n, 9007199254740992'],
  ['@ensures result >= n', '@requires n > 0'],
  ['@ensures result >= n', '@ensures Object.is(result,0)'],
  ['x*x', 'square(x)'],
  ['n % CHUNK', 'n % MISSING'],
  ['x*x', 'align()'],
  ['x*x', 'x;return x'],
])('rejects unproved integer computation %s -> %s', async (from, to) => {
  expect((await check(fixture.replace(from, to))).diagnostics.length).toBeGreaterThan(0);
});

test('a floating addition before remainder must still have a safe integer result', async () => {
  // Proving integral alignment after a floating addition can exceed the default query timeout on CI.
  const withOffset = (delta: string) =>
    check(fixture.replace('n % CHUNK', '(n % CHUNK) + ' + delta + ' / 2'), true, 60_000);
  // CHUNK is 4. Adding zero keeps the dividend integral, adding one half does not.
  expect(await withOffset('(CHUNK - CHUNK)')).toEqual({ verified: ['align', 'square'], diagnostics: [] });
  expect((await withOffset('(CHUNK - 3)')).diagnostics[0]?.message).toContain('safe integer');
});

test('named uintRange includes its exact upper endpoint', async () => {
  const source = `/** @param {number} n
 * @requires uintRange(n, Uint32.MAX_VALUE)
 * @ensures result <= Uint32.MAX_VALUE
 */
function identity(n){return n;}`;
  expect(await check(source)).toEqual({ verified: ['identity'], diagnostics: [] });
  const bad = await check(source.replace('<=', '<'));
  expect(bad.diagnostics[0]?.counterexample).toBeDefined();
  expect((await check(source.replace('Uint32', 'Uint64'))).verified).toEqual([]);
});

test('checks typed integer projections at every boundary, including helper calls', async () => {
  const typed = fixture
    .replaceAll('{number}', '{uint32}')
    .replace('@requires uintRange(n', '@returns {NonNegativeInteger}\n * @requires uintRange(n');
  expect(await check(typed)).toEqual({ verified: ['align', 'square'], diagnostics: [] });
  for (const [annotation, max] of [
    ['uint8', 255],
    ['uint32', 4294967295],
    ['NormalizedFloat', 1],
    ['float32', 16777216],
  ] as const) {
    const source = `/** @param {int} x
      * @returns {${annotation}}
      * @requires uintRange(x, ${max})
      * @ensures result >= x
      */
      function id(x){ return x; }`;
    expect((await check(source)).verified).toEqual(['id']);
    expect((await check(source.replace('return x;', 'return x+1;'))).diagnostics[0]?.message).toMatch(
      annotation === 'float32' ? 'Conversion to float32 loses precision' : 'Return type invariant failed',
    );
    // The type of the parameter bounds it too.
    const typed = source.replace('{int}', '{' + annotation + '}');
    if (annotation === 'float32') continue;
    expect((await check(typed.replace(max + ')', max + 1 + ')'))).verified).toEqual(['id']);
    expect(
      (await check(typed.replace(max + ')', max + 1 + ')').replace('result >= x', 'result < ' + max))).verified,
    ).toEqual([]);
  }
  const bad = typed.replace('uint32} n', 'uint8} n').replace('n, 100', 'n, 300').replace('x, 10', 'x, 17');
  expect((await check(bad)).verified).toEqual(['align']);
  const local = typed.replace('const size=x*x;', '\n/** @type {uint8} */\nconst size=x*x;');
  expect((await check(local)).verified).toEqual(['align', 'square']);
  expect((await check(local.replace('size=x*x', 'size=x*x-1'))).diagnostics[0]?.message).toBe(
    'Type invariant failed: uint8',
  );
});

test.each([
  ['@ensures result >= n', '@requires uintRange(n, 5)', 'Precondition failed calling align'],
  ['uintRange(n, 100)', 'uintRange(n)', 'Expected 2 arguments'],
  ['uintRange(n, 100)', 'uintRange(n, n)', 'safe integer literal as the limit'],
  ['uintRange(n, 100)', 'uintRange(n > 1, 100)', "not assignable to parameter of type 'number'"],
  ['return n +', 'const n=0; return n +', 'Duplicate identifier'],
  ['result >= n', 'result >= n; return true', 'one expression after @ensures'],
  ['result >= n', 'result >=', 'one expression after @ensures'],
  ['result >= n', 'result + n', "not assignable to type 'boolean'"],
  ['n % CHUNK', 'n % (n + 0.5)', 'Conversion to int requires a safe integer'],
  ['return n +', 'return 1 / 2 + n +', 'Conversion to int requires a safe integer'],
  ['return n +', 'return uintRange(n, 100) ? 1 : n +', 'uintRange is proof-only'],
])('diagnoses invalid integer code %s → %s', async (from, to, message) => {
  const report = await check(fixture.replace(from, to));
  expect(report.diagnostics.map((d) => d.message).join('\n')).toContain(message);
});

const f = (tags: string, body: string, params = 'n') =>
  `const K = 8;\n/** @param {number} n\n * ${tags.replaceAll('; ', '\n * ')} */\nfunction f(${params}){${body}}\n`;
const pad = 'const r = n % K; if (r === 0) return n; return n + K - r;';
const next = f('@requires uintRange(n, 5); @ensures true', 'return n + 1;');
const caller = (post: string) =>
  `/** @param {number} m\n * @requires uintRange(m, 5)\n * @ensures ${post} */\nfunction g(m){return f(m);}`;
// Each true contract is followed by one that differs in a detail and is false.
test.each([
  // Other preconditions, branches, locals and module constants.
  [f('@requires uintRange(n, 9); @requires n > 2; @ensures result >= 3', 'return n;'), '>= 3', '>= 4'],
  [f('@requires uintRange(n, 99); @ensures result % 8 === 0; @ensures result >= n', pad), 'K - r', 'K - 1'],
  [f('@requires uintRange(n, 99); @ensures result === 9', 'const K = 9; return K;'), '=== 9', '=== 8'],
  // Negative zero is in the range.
  [f('@requires uintRange(n, 5); @ensures Object.is(result, n)', 'return n;'), 'return n', 'return n + 0'],
  // The sum passes uint32, and the product passes the safe integers.
  [f('@requires uintRange(n, Uint32.MAX_VALUE); @ensures result <= 4294967296', 'return n+1;'), '96', '95'],
  [f('@requires uintRange(n, Uint32.MAX_VALUE); @ensures result === n', 'return n >>> 0;'), '>>>', '|'],
  [f('@requires uintRange(n, 94906265); @ensures result >= 0', 'return n * n;'), '265', '266'],
  // A fraction needs a floating result, and a parameter without a range stays any number.
  [f('@requires uintRange(n, 5); @returns {float64}; @ensures result * 2 === n', 'return n / 2;'), 'float64', 'number'],
  [
    f(
      '@param {number} y; @requires uintRange(n, 5); @returns {float64}; @ensures Object.is(result, y)',
      'return y;',
      'n, y',
    ),
    'Object.is(result, y)',
    'result === y',
  ],
  // Within another condition and on a result it is an ordinary predicate.
  [f('@requires n > 1 && uintRange(n, 5); @ensures result >= 2', 'return n;'), '>= 2', '> 2'],
  [f('@requires uintRange(n, 5); @ensures uintRange(result, 6)', 'return n + 1;'), '6', '5'],
  [
    f('@requires uintRange(n, 1); @ensures result === 0 || result === 1', 'return n;').replace(
      '{number}',
      '{NormalizedFloat}',
    ),
    'result === 0 || ',
    '',
  ],
  // A call uses the body of the function, whatever its contract says, and that contract must hold.
  [next + caller('result === m + 1'), 'm + 1', 'm'],
  [next.replace('true', 'result > n') + caller('result === m + 1'), '> n', '> n + 1'],
])('combines a range with the rest of a program: %s', async (source, from, to) => {
  expect((await check(source)).diagnostics).toEqual([]);
  expect((await check(source.replace(from, to))).verified).not.toContain(source.includes('function g') ? 'g' : 'f');
});

test('a helper needs a contract of its own', async () => {
  const report = await check('function f(n){return n;}\n' + caller('result === m'));
  expect(report.diagnostics[0]?.message).toContain('f has no contract. Add a contract to f');
});

test('a range is a condition on a field and in a class invariant', async () => {
  const source = `/** @invariant uintRange(this.count, 9) */
class A {
  /** @type {number} */ count = 0;
  /** @param {number} n
   * @requires uintRange(n, 5)
   * @returns {void}
   * @ensures uintRange(this.count, 5) */
  set(n){ this.count = n; }
}`;
  expect((await check(source)).verified).toEqual(['A.set']);
  expect((await check(source.replace('count, 9', 'count, 4'))).diagnostics[0]?.message).toContain('A invariant');
  expect((await check(source.replace('this.count, 5', 'this.count, 4'))).diagnostics[0]?.message).toBe(
    'Postcondition failed',
  );
});

test('agrees with execution on random integer functions', async () => {
  let seed = 7;
  const pick = (n: number) => {
    seed = (seed * 1103515245 + 12345) % 2 ** 31;
    return Math.floor(seed / 65536) % n;
  };
  const term = (depth: number): string => {
    if (!depth || !pick(4)) return ['n', 'm', String(pick(9))][pick(3)]!;
    const a = term(depth - 1);
    const op = pick(5);
    if (op === 3) return `(${a} % ${1 + pick(8)})`;
    const b = term(depth - 1);
    return op === 4 ? `(${a} < ${b} ? ${b} : ${term(depth - 1)})` : `(${a} ${'+-*'[op]} ${b})`;
  };
  let source = '';
  const expected: string[] = [];
  for (let k = 0; k < 40; k++) {
    const body = term(2);
    const post = `result ${['<=', '>=', '!=='][pick(3)]} ${term(1)}`;
    const [a, b] = [1 + pick(9), 1 + pick(9)];
    source += `/** @param {number} n\n * @param {number} m\n * @requires uintRange(n, ${a})\n * @requires uintRange(m, ${b})\n * @ensures ${post} */\nfunction f${k}(n, m){return ${body};}\n`;
    const holds = new Function('n', 'm', `const result = ${body}; return ${post};`);
    const all = Array.from({ length: (a + 1) * (b + 1) }, (_, i) => holds(i % (a + 1), Math.floor(i / (a + 1))));
    if (all.every(Boolean)) expected.push('f' + k);
  }
  expect(expected.length).toBeGreaterThan(5);
  expect((await check(source)).verified).toEqual(expected);
});
