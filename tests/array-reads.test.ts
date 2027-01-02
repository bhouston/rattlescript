// Array parameters typed without readonly. A change through any alias must
// either be rejected or refute the claim that the input stays unchanged.
import { describe, expect, test } from 'vitest';
import { compile, type Options } from '../packages/core/src/verify.js';
import { checker, evaluate } from './adversarial-helpers.js';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const check = checker('verifyscript-array-reads-');
const modes: Options[] = [{}, { isolated: true }];

const reads = `
/** @param {bigint[]} xs
 * @returns {bigint}
 * @requires xs.every((x) => x >= 0n)
 * @ensures result >= 0n
 */
export function total(xs) {
  let sum = 0n;
  for (const x of xs) sum += x;
  return sum;
}
/** @param {number[]} xs
 * @returns {int}
 * @ensures implies(result >= 0, xs[result] > 3)
 */
export const firstLarge = (xs) => xs.findIndex((x) => x > 3);
/** @param {number[]} xs
 * @returns {readonly number[]}
 * @ensures result.length === xs.length
 */
export function doubled(xs) { return xs.map((x) => x * 2); }
/** @param {string[]} names
 * @param {boolean[]} flags
 * @returns {boolean}
 * @ensures result === (names.length > 0 && names[0] === 'a' && flags.some((f) => f))
 */
export function mixed(names, flags) { return names.length > 0 && names[0] === 'a' && flags.some((f) => f); }
/** @param {bigint[]} xs
 * @returns {bigint}
 * @requires xs.every((x) => x >= 0n)
 * @ensures result >= 0n
 */
export function built(xs) {
  const out = [0n];
  if (xs.length > 0) out.push(xs[0]);
  const before = total(out);
  out.push(1n);
  return before + total(out);
}
/** @param {bigint[]} xs
 * @returns {bigint}
 * @requires xs.every((x) => x >= 1n)
 * @ensures result >= 0n
 */
export function callers(xs) {
  return total(xs) + total(xs);
}
`;

test.each(modes)('accepts arrays that are only read with options %j', async (options) => {
  const report = await check(reads, options);
  expect(report.diagnostics).toEqual([]);
  expect(report.verified).toEqual(['total', 'firstLarge', 'doubled', 'mixed', 'built', 'callers']);
});

test.each(modes)('checks contracts, bounds and element ranges of plain arrays with options %j', async (options) => {
  const report = await check(
    `
/** @param {number[]} xs
 * @returns {number}
 * @requires xs.length > 0
 * @ensures result === xs[0]
 */
export function nan(xs) { return xs[0]; }
/** @param {string[]} xs
 * @returns {string}
 * @ensures true
 */
export function outside(xs) { return xs[0]; }
/** @param {uint8[]} xs
 * @returns {int}
 * @requires xs.length > 0
 * @ensures result >= 0 && result <= 255
 */
export function byte(xs) { return xs[0]; }
/** @param {int[]} xs
 * @returns {int}
 * @requires xs.length > 0
 * @ensures true
 */
export function wide(xs) { return byte(xs); }
`,
    options,
  );
  expect(report.verified).toEqual(['byte']);
  expect(report.diagnostics).toMatchObject([
    { message: 'Postcondition failed', counterexample: { xs: '[NaN]' } },
    { message: 'Array index out of bounds' },
    { message: 'Precondition failed calling byte' },
  ]);
});

test('TypeScript and native modules accept arrays that are only read', async () => {
  const typed = await check(
    `/** @ensures result === xs.length */
export function size(xs: number[], names: readonly string[]): number { return xs.length; }
/** @ensures result === xs.length */
export function both(xs: number[]): number { return size(xs, ["a"]); }`,
    {},
    'ts',
  );
  expect(typed.verified).toEqual(['size', 'both']);
  const dir = mkdtempSync(join(tmpdir(), 'verifyscript-array-reads-native-'));
  try {
    const file = join(dir, 'size.vts');
    writeFileSync(file, 'export function size(xs: number[]): int ensures result === xs.length; { return xs.length; }');
    const native = await compile([file], { checkedExports: true });
    expect(native.diagnostics).toEqual([]);
    const { size } = evaluate(native.outputs[0]!.javascript, 'size');
    expect(size!([1, 2])).toBe(2);
    expect(() => size!(['1'])).toThrow(TypeError);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

// Each statement changes xs, so f returns false although a model without the
// write would prove that it returns true.
const probe = (body: string, helpers = '') => `${helpers}
/** @param {bigint[]} xs
 * @returns {boolean}
 * @requires xs.length > 1
 * @ensures result
 */
export function f(xs) {
  const first = xs[0];
  const length = xs.length;
  ${body}
  return xs.length === length && xs[0] === first;
}`;
const helper = (name: string, body: string, result = 'bigint') =>
  `/** @param {bigint[]} ys\n * @returns {${result}}\n * @requires ys.length > 0\n * @ensures true\n */\nexport function ${name}(ys) { ${body} }\n`;
const poke = helper('poke', 'ys[0] = 9n; return 0n;');
const id = helper('id', 'return ys;', 'readonly bigint[]');

const changed = 'Array parameter xs is changed here';
const readOnly = 'Array parameter xs can only be read here';
// Both modes check direct indexed stores on the heap. For other writes, isolated
// functions can still reject the mutation before checking the operation.
type Mutation = [body: string, isolated: string, heap?: string];
const direct: Mutation[] = [
  ['xs[0] = 9n;', 'Postcondition failed'],
  ['xs[0] += 1n;', changed],
  ['xs[0]++;', changed],
  ['--xs[0];', changed],
  ['xs.length = 0;', 'Postcondition failed'],
  ['xs.length--;', changed],
  ['delete xs[0];', changed],
  ['xs.push(1n);', 'Type invariant failed: uint32'],
  ['xs.pop();', 'Postcondition failed'],
  ['const last = xs.pop();', changed],
  ['xs.shift();', changed],
  ['xs.unshift(9n);', changed],
  ['xs.reverse();', 'Postcondition failed'],
  ['xs.sort();', changed],
  ['xs.splice(0, 1);', 'Postcondition failed'],
  ['xs.fill(0n);', changed],
  ['xs.copyWithin(0, 1);', changed],
  ['xs = [9n];', changed],
  ['[xs[0]] = [9n];', 'Postcondition failed'],
  ['[xs[0], xs[1]] = [xs[1], xs[0]];', 'Postcondition failed'],
  ['({ a: xs[0] } = { a: 9n });', ''],
  ['for (xs[0] of [9n]) {}', ''],
  ['for (const x of xs) xs[0] = x + 1n;', 'for...of is only supported over a readonly array parameter'],
  ['for (let i = 0; i < 1; xs[0]++) i++;', changed],
  ['if (xs[0] === first) { xs[0] = 9n; }', 'Postcondition failed'],
  ['(xs)[0] = 9n;', readOnly],
  ['(xs.push)(1n);', changed],
  ["xs['push'](1n);", changed],
  ['Array.prototype.push.call(xs, 1n);', changed],
  ['Reflect.apply(Array.prototype.push, xs, [1n]);', changed],
  ['Object.assign(xs, [9n]);', readOnly],
  ['Reflect.set(xs, 0, 9n);', readOnly],
];
const aliases: Mutation[] = [
  ['const ys = xs; ys[0] = 9n;', readOnly],
  ['const ys = xs; ys.push(1n);', readOnly],
  ['let ys = xs; ys[0] = 9n;', readOnly],
  ['const ys = /** @type {bigint[]} */ (xs); ys[0] = 9n;', readOnly],
  ['const o = { xs }; o.xs[0] = 9n;', readOnly],
  ['const o = { a: xs }; o.a.length = 0;', readOnly],
  ['const rows = [xs]; rows[0][0] = 9n;', readOnly],
  ['const ys = xs.valueOf(); ys[0] = 9n;', ''],
  ['(length > 1 ? xs : xs)[0] = 9n;', readOnly],
  ['(xs && xs)[0] = 9n;', readOnly],
  ['(xs || [1n])[0] = 9n;', readOnly],
  ['const ys = length > 1 && xs; if (ys) ys[0] = 9n;', readOnly],
  ['const { [0]: x, ...rest } = xs; xs[0] = 9n;', 'Expected local with initializer'],
];
const callbacks: Mutation[] = [
  [
    'xs.forEach((x, i) => { xs[i] = 9n; });',
    'Unsupported array method forEach',
    'Unsupported statement: ExpressionStatement',
  ],
  ['const t = xs.every((x, i) => { xs[i] = 9n; return true; });', changed, 'Unsupported library method Array.every'],
  ['const t = xs.some((x) => xs.push(x) > 5);', changed],
  ['const t = xs.findIndex((x) => (xs[0] = x + 1n) === x);', changed],
  ['const ys = xs.map((x, i, all) => (all[0] = 9n));', ''],
  ['const ys = xs.filter((x, i, all) => all.push(x) > 9);', ''],
  ['const t = xs.reduce((s, x) => { xs[0] = 9n; return s; }, 0n);', changed, 'Unsupported library method Array.reduce'],
  ['const t = xs.reduce((s, x, i, all) => (all[0] = 9n), 0n);', ''],
  [
    'const write = () => { xs[0] = 9n; }; write();',
    changed,
    'A function with statements inside a method is unsupported',
  ],
];
const callees: [string, string, string][] = [
  ['const t = poke(xs);', poke, ''],
  ['const t = xs[0] + poke(xs);', poke, ''],
  ['const t = relay(xs);', poke + helper('relay', 'return poke(ys);'), ''],
  ['const ys = id(xs); ys[0] = 9n;', id, ''],
  ['id(xs)[0] = 9n;', id, ''],
  ['const t = grow(xs);', helper('grow', 'ys.push(1n); return 0n;'), ''],
  ['const t = alias(xs);', helper('alias', 'const zs = ys; zs[0] = 9n; return 0n;'), ''],
  [
    'const t = cast(xs);',
    helper('cast', '/** @type {bigint[]} */ (ys)[0] = 9n; return 0n;').replace(
      '{bigint[]} ys',
      '{readonly bigint[]} ys',
    ),
    '',
  ],
  [
    'const t = arrow(xs);',
    helper('unused', 'return 0n;') + poke.replace('function poke(ys)', 'const arrow = (ys) =>'),
    '',
  ],
  ['const t = twice(xs, xs);', '', ''],
];
callees.at(-1)![1] = `/** @param {bigint[]} a
 * @param {bigint[]} b
 * @returns {bigint}
 * @requires a.length > 0 && b.length > 0
 * @ensures true
 */
export function twice(a, b) { a[0] = 9n; return b[0]; }
`;

describe.each(modes)('writes with options %j', (options) => {
  test('the probe verifies without a write', async () => {
    const source = probe('const t = xs.every((x) => x > 0n);');
    expect((await check(source, options)).verified).toEqual(['f']);
    expect(evaluate(source, 'f').f!([5n, 3n])).toBe(true);
  });

  const mutations = [...direct, ...aliases, ...callbacks].map(([body, isolated, heap]) => [
    body,
    options.isolated ? isolated : (heap ?? isolated),
  ]);
  test.each([...mutations, ...callees.map(([body, helpers, m]) => [body, m, helpers])])(
    'rejects %s',
    async (body, message, helpers = '') => {
      const source = probe(body!, helpers);
      const report = await check(source, options);
      expect(report.verified).not.toContain('f');
      expect(report.diagnostics.map((d) => d.message).join('\n')).toContain(message);
      // Node confirms that the contract is false.
      expect(evaluate(source, 'f').f!([5n, 3n])).toBe(false);
    },
  );
});

test('a renamed plain array names the readonly type to use', async () => {
  const source = (type: string) =>
    `/** @param {${type}} xs\n * @returns {readonly bigint[]}\n * @ensures result.length === xs.length */\nexport function same(xs) { const a = xs; return a; }`;
  expect((await check(source('bigint[]'), {})).diagnostics).toMatchObject([
    { message: expect.stringContaining('declare it as readonly bigint[]'), line: 4, column: 38 },
  ]);
  expect((await check(source('readonly bigint[]'), {})).verified).toEqual(['same']);
});

test('names an unsupported method and an array of another element type', async () => {
  const report = await check(
    `/** @param {number[]} xs\n * @returns {number} */\nexport function a(xs) { return xs.concat(xs).length; }
/** @param {number[]} xs\n * @returns {number} */\nexport function b(xs) { return xs.length; }
/** @param {any[]} xs\n * @returns {number} */\nexport function c(xs) { return b(xs); }
export class Reader {
  /** @param {number[]} xs\n   * @returns {number}\n   * @ensures true */
  size(xs) { return xs.length; }
}`,
    {},
  );
  expect(report.verified).toEqual(['b', 'Reader.size']);
  expect(report.diagnostics.map((d) => d.message)).toEqual([
    'Unsupported array method concat. Expected every, some, find, findIndex, findLast, findLastIndex, includes, indexOf, lastIndexOf, map, flatMap, filter, slice, join or reduce',
    'Expected the name of a float64[] array',
  ]);
});

const size = `/** @param {bigint[]} xs\n * @returns {int}\n * @ensures result === xs.length */
export function size(xs) { return xs.length; }
/** @param {bigint[]} xs\n * @returns {bigint}\n * @requires xs.length > 0\n * @ensures result === xs[0] */
export function head(xs) { return xs[0]; }
/** @param {bigint[]} xs\n * @returns {bigint}\n * @requires xs.length > 0\n * @ensures xs[0] === 0n && result === 0n */
export function zero(xs) { xs[0] = 0n; return 0n; }
`;
test.each([
  ['const a = size(r); r.push(2n); return size(r) === a;', 'size(r) === a + 1'],
  ['const a = head(r); r[0] = 2n; return head(r) === a;', 'head(r) === 2n && a === 1n'],
  ['for (let i = 0; i < 2; i++) r[0] = r[0] + 1n; return head(r) === 1n;', ''],
  ['const a = zero(r); return r[0] === 1n;', ''],
  ['const s = r; r[0] = 3n; return head(s) === 1n;', ''],
])('a call reads the current state of a local array: %s', async (body, fixed) => {
  const source = (text: string) =>
    `${size}/** @returns {boolean}\n * @ensures result */\nexport function f() { const r = [1n]; r[0] = 1n; ${text} }`;
  const report = await check(source(body), {});
  expect(report.verified).toEqual(['size', 'head', 'zero']);
  expect(report.diagnostics.length).toBeGreaterThan(0);
  expect(evaluate(source(body), 'f').f!()).toBe(false);
  if (!fixed) return;
  const corrected = source(body.replace(/return .*;/, `return ${fixed};`));
  expect((await check(corrected, {})).verified).toEqual(['size', 'head', 'zero', 'f']);
  expect(evaluate(corrected, 'f').f!()).toBe(true);
});

const exists = `/** @param {readonly number[]} xs\n * @returns {boolean}\n * @ensures result === xs.includes(1) */
export function named(xs) { if (xs.indexOf) return xs.indexOf(1) > -1; return false; }
/** @param {number[]} xs\n * @returns {boolean}\n * @ensures result === xs.includes(1) */
export function typed(xs) { return typeof xs.indexOf === 'function' ? xs.indexOf(1) > -1 : false; }
/** @param {string} s\n * @param {bigint} a\n * @returns {bigint}\n * @ensures result === a */
export function others(s, a) { return !Array.isArray || typeof s.trim === 'undefined' ? 0n : a; }
`;
test.each(modes)('a built-in method exists with options %j', async (options) => {
  const report = await check(exists, options);
  expect(report.diagnostics).toEqual([]);
  expect(report.verified).toEqual(['named', 'typed', 'others']);
});

test.each([
  ["const u = 'x'; const f = () => (typeof u.trim === 'function' ? 1 : 2); return f();", true],
  ["const f = () => (typeof u.trim === 'function' ? 1 : 2); const r = f(); const u = 'x'; return r;", false],
  ["const r = f(); const u = 'x'; function f() { return typeof u.trim === 'function' ? 1 : 2; } return r;", false],
  ["switch (n) { case 0: const u = 'x'; case 1: return typeof u.trim === 'function' ? 1 : 2; } return 1;", false],
  ["if (n === 0) { var u = 'x'; } return typeof u.trim === 'function' ? 1 : 2;", false],
])('a method exists only on a local that has its value: %s', async (body, runs) => {
  const source = `/** @param {number} n\n * @returns {number}\n * @ensures result === 1 */\nexport function f0(n) { ${body} }`;
  expect((await check(source, {})).verified).toEqual(runs ? ['f0'] : []);
  const { f0 } = evaluate(source, 'f0');
  if (runs) expect(f0!(1)).toBe(1);
  else expect(() => f0!(1)).toThrow();
});

test('only a method that the language declares on a present value is known to exist', async () => {
  const report = await check(
    `declare global {
  interface Array<T> { shiny?: () => T }
  interface ReadonlyArray<T> { shiny?: () => T }
}
/** @ensures result === 1 */
export function wrong(): number { return !Array.isArray ? 1 : 0; }
/** @ensures result === 1 */
export function length(xs: readonly number[]): number { return xs.length ? 1 : 0; }
/** @ensures result === 1 */
export function shadowed(Array: { isArray?: number }): number { return Array.isArray ? 1 : 0; }
/** @ensures result === 1 */
export function own(o: { indexOf?: number }): number { return o.indexOf ? 1 : 0; }
/** @ensures result === 1 */
export function optional(xs: readonly number[]): number { return !xs.shiny ? 0 : 1; }
/** @ensures result === 1 */
export function missing(xs: readonly number[] | null): number { return xs === null ? 1 : !xs.indexOf ? 0 : 1; }
/** @ensures result === 1 */
export function late(): number { let xs!: readonly number[]; return !xs.indexOf ? 0 : 1; }
/** @ensures result === 1 */
export function plain(o: { a: number }): number { return !o.hasOwnProperty ? 0 : 1; }
/** @ensures true */
export function kept(xs: readonly number[]): unknown { return xs.indexOf || 1; }`,
    {},
    'ts',
  );
  expect(report.verified).toEqual([]);
  expect(report.diagnostics.map((d) => d.message)).toEqual([
    'Unsupported array property',
    'Unsupported array property',
    'Unsupported array property',
    'hasOwnProperty belongs to a built-in object, so reading it can run a getter',
    'Unsupported array property',
    'Postcondition failed',
    'Postcondition failed',
    'Postcondition failed',
    'Postcondition failed',
  ]);
});
