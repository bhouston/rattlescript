import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, expect, test } from 'vitest';
import { compile, verify, type Options } from '../packages/core/src/verify.js';

// find, includes, indexOf, slice and spread on readonly arrays.
const dir = mkdtempSync(join(tmpdir(), 'verifyscript-array-methods-'));
afterAll(() => rmSync(dir, { recursive: true, force: true }));
let id = 0;
async function check(body: string, options?: Options) {
  const file = join(dir, `input${++id}.${options?.isolated ? 'js' : 'ts'}`);
  const imports = "import { assert, type float32, type int } from '@verifyscript/core';\n";
  writeFileSync(file, (options?.isolated ? '' : imports) + body);
  const { verified, diagnostics } = await verify([file], options);
  return { verified, messages: diagnostics.map((d) => d.message) };
}

test('proves contracts of each method for every array', async () => {
  const names = [
    'has',
    'append',
    'both',
    'around',
    'findsNaN',
    'missesNaN',
    'first',
    'top',
    'tail',
    'last',
    'init',
    'copy',
    'setAt',
    'removeAt',
    'scan',
    'without',
    'mapped',
    'local',
  ];
  const report = await check(`
/** @ensures result === xs.some((x) => x === k) */
export function has(xs: readonly bigint[], k: bigint): boolean { return xs.includes(k); }
/** @ensures result.length === xs.length + 1
 * @ensures result[xs.length] === x
 * @ensures forall(0, xs.length, (i) => result[i] === xs[i]) */
export function append(xs: readonly bigint[], x: bigint): readonly bigint[] { return [...xs, x]; }
/** @ensures result.length === xs.length + ys.length
 * @ensures forall(0, xs.length, (i) => result[i] === xs[i])
 * @ensures forall(0, ys.length, (i) => result[xs.length + i] === ys[i]) */
export function both(xs: readonly string[], ys: readonly string[]): readonly string[] { return [...xs, ...ys]; }
/** @ensures result.length === xs.length + 3 && result[0] && !result[1] && result[xs.length + 2]
 * @ensures forall(0, xs.length, (i) => result[i + 2] === xs[i]) */
export function around(xs: readonly boolean[]): readonly boolean[] { return [true, false, ...xs, true]; }
/** @ensures !Number.isNaN(n) || result === xs.some((x) => Number.isNaN(x)) */
export function findsNaN(xs: readonly number[], n: number): boolean { return xs.includes(n); }
/** @ensures !Number.isNaN(n) || result === -1 */
export function missesNaN(xs: readonly number[], n: number): int { return xs.indexOf(n); }
/** @ensures -1 <= result && result < xs.length
 * @ensures result === -1 || xs[result] === n
 * @ensures forall(0, result === -1 ? xs.length : result, (i) => xs[i] !== n) */
export function first(xs: readonly int[], n: int): int { return xs.indexOf(n); }
/** @ensures result.length === Math.min(xs.length, 3)
 * @ensures forall(0, result.length, (i) => result[i] === xs[i]) */
export function top(xs: readonly int[]): readonly int[] { return xs.slice(0, 3); }
/** @requires xs.length > 0
 * @ensures result.length === xs.length - 1
 * @ensures forall(0, result.length, (i) => result[i] === xs[i + 1]) */
export function tail(xs: readonly string[]): readonly string[] { return xs.slice(1); }
/** @requires xs.length > 0
 * @ensures result === xs[xs.length - 1] */
export function last(xs: readonly bigint[]): bigint { const end = xs.slice(-1); return end[0]; }
/** @ensures result.length === Math.max(xs.length - 1, 0) */
export function init(xs: readonly boolean[]): readonly boolean[] { return xs.slice(0, -1); }
/** @ensures result.length === xs.length && forall(0, xs.length, (i) => Object.is(result[i], xs[i])) */
export function copy(xs: number[]): readonly number[] { if (xs.length > 5) return [...xs]; return xs.slice(); }
/** @requires 0 <= i && i < xs.length
 * @ensures result.length === xs.length && result[i] === x
 * @ensures forall(0, xs.length, (j) => j === i || result[j] === xs[j]) */
export function setAt(xs: readonly int[], i: int, x: int): readonly int[] {
  return [...xs.slice(0, i), x, ...xs.slice(i + 1)];
}
/** @requires 0 <= i && i < xs.length
 * @ensures result.length === xs.length - 1
 * @ensures forall(0, i, (j) => Object.is(result[j], xs[j]))
 * @ensures forall(i, result.length, (j) => Object.is(result[j], xs[j + 1])) */
export function removeAt(xs: readonly number[], i: int): readonly number[] {
  return [...xs.slice(0, i), ...xs.slice(i + 1)];
}
/** @ensures result === xs.includes(k) */
export function scan(xs: readonly bigint[], k: bigint): boolean { for (const x of xs) if (x === k) return true; return false; }
/** @ensures result.every((x) => !drop.includes(x)) */
export function without(xs: readonly bigint[], drop: readonly bigint[]): readonly bigint[] {
  return xs.filter((x) => !drop.includes(x));
}
/** @ensures result.every((x) => x > 0n) */
export function mapped(xs: readonly bigint[]): readonly bigint[] { return [1n, ...xs.map((x) => x * x + 1n), 5n]; }
/** @ensures result === 12 */
export function local(): int {
  const r: int[] = [1];
  r.push(2);
  const before = [...r];
  const end = r.slice(1);
  r[0] = 7;
  r.push(3);
  assert(before.length === 2 && before[0] === 1 && end.length === 1 && end[0] === 2 && !r.includes(1));
  return r.indexOf(3) + before[0] + 9;
}`);
  expect(report.messages).toEqual([]);
  expect(report.verified).toEqual(names);
}, 60_000);

test.each([
  [
    'includes as strict equality',
    'xs: readonly number[], n: number',
    'boolean',
    'xs.includes(n)',
    'result === xs.some((x) => x === n)',
  ],
  [
    'indexOf as includes',
    'xs: readonly number[], n: number',
    'boolean',
    'xs.indexOf(n) >= 0',
    'result === xs.includes(n)',
  ],
  [
    'indexOf as the last match',
    'xs: readonly int[], n: int',
    'int',
    'xs.indexOf(n)',
    'result === -1 || forall(result + 1, xs.length, (i) => xs[i] !== n)',
  ],
  ['indexOf that always finds', 'xs: readonly string[], n: string', 'int', 'xs.indexOf(n)', 'result >= 0'],
  ['slice without clamping', 'xs: readonly int[]', 'readonly int[]', 'xs.slice(0, 3)', 'result.length === 3'],
  [
    'slice from the end of a short array',
    'xs: readonly int[]',
    'readonly int[]',
    'xs.slice(-2)',
    'result.length === 2',
  ],
  [
    'slice with reversed positions',
    'xs: readonly int[], a: int, b: int',
    'readonly int[]',
    'xs.slice(a, b)',
    'a < 0 || b < 0 || a > 9 || b > 9 || xs.length < 9 || result.length === b - a',
  ],
  [
    'slice from zero',
    'xs: readonly int[]',
    'readonly int[]',
    'xs.slice(1)',
    'result.length === 0 || result[0] === xs[0]',
  ],
  ['spread in the other order', 'xs: readonly int[], x: int', 'readonly int[]', '[...xs, x]', 'result[0] === x'],
  [
    'spread of the wrong length',
    'xs: readonly int[], ys: readonly int[]',
    'readonly int[]',
    '[...xs, ...ys]',
    'result.length > xs.length',
  ],
  [
    'spread that mixes its parts',
    'xs: readonly int[], ys: readonly int[]',
    'readonly int[]',
    '[...xs, ...ys]',
    'ys.length === 0 || result[0] === ys[0]',
  ],
])('rejects %s', async (_, params, sort, body, wrong) => {
  const report = await check(`/** @ensures ${wrong} */\nexport function f(${params}): ${sort} { return ${body}; }`);
  expect(report).toEqual({ verified: [], messages: ['Postcondition failed'] });
});

test('Array.isArray on an array asks only whether the value is there', async () => {
  const report = await check(`type P = { readonly x: number };
/** @ensures result === xs.length */
export function own(xs: number[]): number { if (!Array.isArray(xs)) return -1; return xs.length; }
/** @ensures result === (xs === undefined ? 0 : xs.length) */
export function optional(xs?: readonly number[]): number { return Array.isArray(xs) ? xs.length : 0; }
/** @ensures result === ps.length */
export function records(ps: readonly P[]): number { if (!Array.isArray(ps)) return -1; return ps.length; }
/** @ensures result === 1 */
export function wrong(xs?: readonly number[]): number { return Array.isArray(xs) ? 1 : 0; }`);
  expect(report).toEqual({ verified: ['own', 'optional', 'records'], messages: ['Postcondition failed'] });
  // A Set is no array.
  const set = await check('export function f(xs: ReadonlySet<number>): boolean { return Array.isArray(xs); }');
  expect(set.verified).toEqual([]);
});

// JavaScript cuts off the fraction of a position and takes 0 for NaN.
test('slice with positions that need not be integers', async () => {
  const claim = (name: string, when: string, then: string, to = '') => `/** @ensures implies(${when}, ${then}) */
export function ${name}(xs: readonly number[], a: number, b: number): readonly number[] { return xs.slice(a${to}); }\n`;
  const cases: [number, number, number][] = [
    [0, 0, -1],
    [3, 0, 2],
    [3, 1, 1],
    [3, 1.5, 9],
    [3, -1.5, 2],
    [3, -2, -2],
    [3, 2, 0],
    [3, NaN, 0.5],
    [3, 0, Infinity],
    [3, -Infinity, 1],
  ];
  const report = await check(
    cases
      .map(([length, a, b], i) => {
        const kept = Array(length)
          .fill(7)
          .slice(a, b + 1).length;
        const when = `xs.length === ${length} && Object.is(a, ${a}) && Object.is(b, ${b})`;
        return claim('f' + i, when, `result.length === ${kept}`, ', b + 1');
      })
      .join('') +
      claim('any', 'a >= 0 && a < xs.length', 'result.length > 0') +
      claim('all', 'a > -1 && a < 1', 'result.length === xs.length'),
  );
  expect(report).toEqual({ verified: [...cases.map((_, i) => 'f' + i), 'any', 'all'], messages: [] });
  const wrong = await check(
    claim('early', 'a <= xs.length', 'result.length > 0') +
      claim('late', 'xs.length === 3 && a === -1.5', 'result.length === 2'),
  );
  expect(wrong).toEqual({ verified: [], messages: ['Postcondition failed', 'Postcondition failed'] });
}, 120_000);

test.each([
  ['xs.includes(1, 1)', 'boolean', 'Expected includes(value) on an array with one argument'],
  ['xs.indexOf(1, 0.5)', 'int', 'Conversion to int requires a safe integer'],
  ['xs.lastIndexOf(1, 1)', 'int', 'Expected lastIndexOf(value) on an array with one argument'],
  ['xs.slice(0.5)', 'readonly number[]', 'Conversion to int requires a safe integer'],
  ['xs.length > 1 ? xs.slice(1)[0] : 0', 'number', 'Give this array a name'],
  ['(xs as readonly number[]).slice(1).length', 'int', 'Read an array without as'],
  ['xs.concat(xs)', 'readonly number[]', 'Expected an array binding'],
  ['[...s]', 'readonly string[]', 'Expected to spread an array'],
  ['[...xs, , 1]', 'readonly number[]', 'TS2322'],
  ['xs.find((x) => x > 1, 0) ?? 0', 'number', 'Expected find((x) => e) or find((x, i) => e)'],
  ['xs.find(Number.isNaN) ?? 0', 'number', 'Expected find((x) => e) or find((x, i) => e)'],
  ['xs.findLast((x) => x > 1) ?? 0', 'number', "TS2339 Property 'findLast' does not exist"],
  ['xs.find((x) => x > 1) + 1', 'number', "TS2532 Object is possibly 'undefined'"],
  ['xs.some((x) => is.find((i) => i === x) !== undefined)', 'boolean', 'Impure array callback'],
])('leaves %s unsupported', async (body, sort, message) => {
  const params = 'xs: readonly number[], is: readonly int[], s: string';
  const report = await check(`export function f(${params}): ${sort} { return ${body}; }`);
  expect(report.verified).toEqual([]);
  expect(report.messages.join('\n')).toContain(message);
});

test('lastIndexOf gives the last position of a value', async () => {
  const report = await check(`interface Item { readonly id: number }
/** @ensures -1 <= result && result < xs.length
 * @ensures result === -1 || xs[result] === n
 * @ensures forall(result + 1, xs.length, (i) => xs[i] !== n) */
export function last(xs: number[], n: number): number { return xs.lastIndexOf(n); }
/** @ensures !Number.isNaN(n) || result === -1 */
export function missesNaN(xs: readonly number[], n: number): int { return xs.lastIndexOf(n); }
/** @ensures result === (xs.lastIndexOf(n) === -1) */
export function agrees(xs: readonly string[], n: string): boolean { return !xs.includes(n); }
/** @requires xs.length === 2
 * @ensures result === 1 */
export function item(xs: readonly Item[]): number { return xs.lastIndexOf(xs[1]!); }
/** @ensures result === xs.indexOf(n) */
export function wrongFirst(xs: readonly number[], n: number): int { return xs.lastIndexOf(n); }
/** @ensures result >= 0 */
export function wrongFound(xs: readonly number[], n: number): int { return xs.lastIndexOf(n); }
/** @requires xs.length === 2
 * @ensures result === 0 */
export function wrongItem(xs: readonly Item[]): number { return xs.lastIndexOf(xs[0]!); }`);
  expect(report.verified).toEqual(['last', 'missesNaN', 'agrees', 'item']);
  expect(report.messages).toEqual(Array(3).fill('Postcondition failed'));
});

test('rejects a hole and arrays of two types in a local', async () => {
  const local = async (value: string) =>
    (
      await check(
        `export function f(xs: readonly number[], is: readonly int[]): int { const r = ${value}; return r.length; }`,
      )
    ).messages;
  expect(await local('[...xs, , 1]')).toEqual(['Arrays with holes are unsupported. Write a value for every element']);
  expect(await local('[1, ...is, 2]')).toEqual([]);
  expect(await local('[...is, ...[1n]]')).toEqual(['Expected readonly number[], got bigint[]']);
});

test('names a value to use for an array result in an expression', async () => {
  const { messages } = await check(
    'export function f(xs: readonly bigint[]): boolean { return xs.slice(1) === xs.slice(1); }',
  );
  expect(messages).toEqual(['Bind a slice result directly to a const or return it']);
});

test('checks the preconditions of the value even for an empty array', async () => {
  const { messages } = await check(
    'export function f(xs: readonly bigint[], a: bigint, b: bigint): boolean { return xs.includes(a / b); }',
  );
  expect(messages).toEqual(['Division by zero']);
});

test('assumes only the length limit of JavaScript for a spread', async () => {
  const report = await check(`
/** @ensures result.length <= 4294967295 */
export function limit(xs: readonly int[], ys: readonly int[]): readonly int[] { return [...xs, ...ys]; }
/** @ensures result.length < 4294967295 */
export function below(xs: readonly int[], ys: readonly int[]): readonly int[] { return [...xs, ...ys]; }`);
  expect(report).toEqual({ verified: ['limit'], messages: ['Postcondition failed'] });
});

test('guards a precondition that searches an array', async () => {
  const file = join(dir, 'guard.vts');
  writeFileSync(
    file,
    `export function at(xs: readonly number[], x: number): number
  requires xs.includes(x) && xs.includes(x + 1) && xs.indexOf(0) === -1;
  ensures xs.length > 0;
{ return x; }`,
  );
  const result = await compile([file], { checkedExports: true });
  expect(result.diagnostics).toEqual([]);
  const { at } = await import(
    /* @vite-ignore */ 'data:text/javascript,' + encodeURIComponent(result.outputs[0].javascript)
  );
  expect(at([1, 2], 1)).toBe(1);
  expect(at([NaN], NaN)).toBe(NaN);
  expect(() => at([1], 1)).toThrow('precondition failed');
  expect(() => at([0, 1, 2], 1)).toThrow('precondition failed');
});

test('find returns the first match or undefined', async () => {
  const report = await check(`
/** @ensures (result === undefined) === xs.every((x) => !(x > k))
 * @ensures result === undefined || (result > k && result === xs[xs.findIndex((x) => x > k)]) */
export function first(xs: readonly int[], k: int): int | undefined { return xs.find((x) => x > k); }
/** @ensures xs.length > 0 || result === undefined */
export function empty(xs: readonly string[]): string | undefined { return xs.find((x) => x !== 'a'); }
/** @ensures xs.length < 2 ? result === undefined : result === xs[1] */
export function second(xs: readonly boolean[]): boolean | undefined { return xs.find((_, i) => i === 1); }
/** @ensures Object.is(result, 0 <= i && i < xs.length ? xs[i] : undefined) */
export function at(xs: readonly float32[], i: int): float32 | undefined { return xs.find((_, k) => k === i); }
/** @ensures result === xs.some((x) => x !== x) */
export function findsNaN(xs: readonly number[]): boolean { return Number.isNaN(xs.find((x) => x !== x) ?? 0); }
/** @requires xs.includes(k)
 * @ensures result === k */
export function known(xs: readonly bigint[], k: bigint): bigint { return xs.find((x) => x === k)!; }
/** @ensures result === 0 || result > 9 */
export function checked(xs: readonly int[]): int {
  const big = xs.find((x) => { const twice = x > 4 ? 10 : 0; return twice === 10 && x > 9; });
  if (big === undefined) return 0;
  return big;
}
/** @ensures result === 0 */
export function falsy(): int { const r: int[] = [3]; r.push(0); r.push(1); return r.find((x) => x < 2) ?? 5; }`);
  expect(report.messages).toEqual([]);
  expect(report.verified).toHaveLength(8);
}, 60_000);

// Each body breaks its contract for the array, in the checker and in Node.
test.each([
  ['a match on an empty array', 'xs.find((x) => true)', 'result !== undefined', []],
  ['null without a match', 'xs.find((x) => x > 1)', 'result !== undefined || xs.length === 0', [0]],
  [
    'the last match',
    'xs.find((x) => x > 0)',
    'result === undefined || xs[xs.length - 1] <= 0 || result === xs[xs.length - 1]',
    [1, 2],
  ],
  ['a fallback that a falsy match does not take', 'xs.find((x) => x < 1) ?? 1', 'result !== 0', [0]],
  ['a match by === for NaN', 'xs.find((x) => x !== x)', 'result === undefined || result === xs[0]', [NaN]],
  ['0 for -0', 'xs.find((x) => x === 0) ?? 0', 'Object.is(result, 0)', [-0]],
  ['an index that is off by one', 'xs.find((_, i) => i === 1)', 'xs.length !== 1 || result === xs[0]', [1]],
])('find does not give %s', async (_, body, ensures, xs) => {
  const report = await check(
    `/** @ensures ${ensures} */\nexport function f(xs: readonly number[]): number | undefined { return ${body}; }`,
  );
  expect(report).toEqual({ verified: [], messages: ['Postcondition failed'] });
  expect(new Function('xs', `const result = ${body}; return ${ensures};`)(xs)).toBe(false);
});

test('a result of find needs a check', async () => {
  const report = await check(`
export function bang(xs: readonly int[]): int { return xs.find((x) => x > 1)!; }
export function lies(xs: readonly int[]): int {
  const isInt = (x: number | undefined): x is number => true;
  const r = xs.find((x) => x > 1);
  return isInt(r) ? r : 0;
}
export function divides(xs: readonly bigint[]): bigint | undefined { return xs.find((x) => 6n / x === 2n); }`);
  expect(report).toEqual({
    verified: [],
    messages: ['The value can be undefined', 'r can be undefined', 'Division by zero'],
  });
});

test('find works in isolated and safe-integer mode, and not in methods', async () => {
  const tags = (type: string, ensures: string) => `/** @param {readonly ${type}[]} xs
 * @returns {${type} | undefined}
 * @ensures ${ensures} */`;
  const body = 'f(xs) { return xs.find((x) => x > 1); }';
  const right = `${tags('int', 'result === undefined || result > 1')}\nexport function ${body}`;
  const wrong = `${tags('int', 'result !== undefined')}\nexport function ${body}`;
  const good = { verified: ['f'], messages: [] };
  const bad = { verified: [], messages: ['Postcondition failed'] };
  expect(await check(right, { isolated: true })).toEqual(good);
  expect(await check(wrong, { isolated: true })).toEqual(bad);
  const integers = (ensures: string) =>
    check(
      `/** @ensures ${ensures} */\nexport function f(xs: readonly number[]): number | undefined { return xs.find((x) => x > 1); }`,
      {
        numericMode: 'safe-integer',
      },
    );
  expect(await integers('result === undefined || result >= 2')).toEqual(good);
  expect(await integers('result !== undefined')).toEqual(bad);
  const method = `export class A {
/** @param {readonly int[]} xs
 * @returns {boolean}
 * @ensures result === true */
m(xs) { return xs.find((x) => x > 1) === undefined; } }`;
  expect((await check(method, { isolated: true })).messages).toEqual([
    'Array find is unsupported in a method. Use findIndex and an indexed read',
  ]);
});

test('compiled contracts and guards call find', async () => {
  const file = join(dir, 'find.vts');
  writeFileSync(
    file,
    `export function f(xs: readonly number[]): number | undefined
  requires xs.find((x, i) => x > 1 && i > 0) !== undefined;
  ensures result !== undefined && result === xs.find((x) => x > 1);
{ return xs.find((x) => x > 1); }`,
  );
  const { outputs, diagnostics } = await compile([file], { checkedExports: true });
  expect(diagnostics).toEqual([]);
  const { f } = await import(/* @vite-ignore */ 'data:text/javascript,' + encodeURIComponent(outputs[0]!.javascript));
  expect(f([0, 5, 2])).toBe(5);
  expect(() => f([2, 1])).toThrow('precondition failed');
  expect(() => f([])).toThrow('precondition failed');
  // oxlint-disable-next-line no-sparse-arrays -- a guard rejects the hole that find would visit
  expect(() => f([, 3])).toThrow('invalid argument xs');
  const plain = (await compile([file])).outputs[0]!.javascript;
  writeFileSync(join(dir, 'find-output.js'), plain);
  expect(await verify([join(dir, 'find-output.js')])).toMatchObject({ verified: ['f'], diagnostics: [] });
});

// The real method gives the value. The solver must prove it, and must reject another one, so that a
// contradictory model cannot pass.
test('the model agrees with Node on every small case', async () => {
  const print = (x: unknown): string =>
    Array.isArray(x)
      ? `[${x.map(print).join(', ')}]`
      : typeof x === 'bigint'
        ? `${x}n`
        : typeof x === 'string'
          ? JSON.stringify(x)
          : Object.is(x, -0)
            ? '-0'
            : String(x);
  const lines: string[] = [];
  const expected: string[] = [];
  let count = 0;
  // Preconditions bind the inputs, so the solver must evaluate the operation.
  const add = (type: string, xs: unknown[], returns: string, call: string, right: string, wrong: string) => {
    const inputs = ['xs', 'ys'].map(
      (name) =>
        `${name}.length === ${xs.length}` +
        xs
          .map(
            (x, i) =>
              ` && ${typeof x === 'number' ? `Object.is(${name}[${i}], ${print(x)})` : `${name}[${i}] === ${print(x)}`}`,
          )
          .join(''),
    );
    for (const [prefix, post] of [
      ['good', right],
      ['bad', wrong],
    ])
      lines.push(`/** @requires ${inputs.join(' && ')}\n * @ensures ${post} */
export function ${prefix}${count}(xs: readonly ${type}[], ys: readonly ${type}[]): ${returns} { return ${call}; }`);
    expected.push('good' + count++);
  };
  const scalar = (type: string, xs: unknown[], returns: string, call: string, value: unknown) =>
    add(type, xs, returns, call, `result === ${print(value)}`, `result !== ${print(value)}`);
  const array = (type: string, xs: unknown[], call: string, value: unknown[]) => {
    const same = [
      `result.length === ${value.length}`,
      ...value.map((x, i) =>
        typeof x === 'number' ? `Object.is(result[${i}], ${print(x)})` : `result[${i}] === ${print(x)}`,
      ),
    ].join(' && ');
    add(type, xs, `readonly ${type}[]`, call, same, `!(${same})`);
  };
  const floats = [NaN, -0, 1.5, 0, NaN, Infinity];
  for (const xs of [[], floats, [0], [-0]])
    for (const x of [NaN, 0, -0, 1.5, Infinity, -Infinity]) {
      scalar('number', xs, 'boolean', `xs.includes(${print(x)})`, xs.includes(x));
      scalar('number', xs, 'int', `xs.indexOf(${print(x)})`, xs.indexOf(x));
      scalar('number', xs, 'int', `xs.lastIndexOf(${print(x)})`, xs.lastIndexOf(x));
    }
  const found = (type: string, xs: unknown[], test: string) => {
    const value: unknown = new Function('xs', `return xs.find(${test})`)(xs);
    const same = typeof value === 'number' ? `Object.is(result, ${print(value)})` : `result === ${print(value)}`;
    add(type, xs, `${type} | undefined`, `xs.find(${test})`, same, `!(${same})`);
  };
  for (const xs of [[], floats, [0], [-0], [1, 2, 3]])
    for (const by of ['x !== x', 'x === 0', 'x > 1', 'x < 0', 'i === 2', 'x === 0 && i > 1'])
      found('number', xs, `(x, i) => ${by}`);
  for (const by of ['x === ""', 'x !== "a"', 'x === "b"', 'i === 4'])
    found('string', ['a', '', 'a', 'c', 'd'], `(x, i) => ${by}`);
  for (const by of ['!x', 'x', 'i > 5']) found('boolean', [true, false], `(x, i) => ${by}`);
  for (const by of ['x < 1n', 'x > 3n', 'x > 4n']) found('bigint', [3n, 0n, 4n], `(x) => ${by}`);
  const strings = ['a', '', '\ud83d', '😀', 'a'];
  for (const x of ['a', '', '\ude00', '😀', '\ud83d']) {
    scalar('string', strings, 'boolean', `xs.includes(${print(x)})`, strings.includes(x));
    scalar('string', strings, 'int', `xs.indexOf(${print(x)})`, strings.indexOf(x));
    scalar('string', strings, 'int', `xs.lastIndexOf(${print(x)})`, strings.lastIndexOf(x));
  }
  for (const x of [true, false]) {
    scalar('boolean', [true, true], 'boolean', `xs.includes(${x})`, [true, true].includes(x));
    scalar('boolean', [true, false], 'int', `xs.indexOf(${x})`, [true, false].indexOf(x));
  }
  const bigints = [3n, -1n, 4n, -1n];
  for (const x of [-1n, 4n, 5n]) scalar('bigint', bigints, 'int', `xs.indexOf(${x}n)`, bigints.indexOf(x));
  for (const a of [undefined, 0, 1, 3, 4, 9, -1, -4, -9])
    for (const b of a === undefined ? [undefined] : [undefined, 0, 2, 4, 9, -1, -4, -9]) {
      const args = [a, b].filter((x) => x !== undefined);
      array('bigint', bigints, `xs.slice(${args.join(', ')})`, bigints.slice(...args));
    }
  array('bigint', [], 'xs.slice(-1)', []);
  array('number', floats, 'xs.slice(-0, -1)', floats.slice(-0, -1));
  array('number', floats, '[...xs, -0]', [...floats, -0]);
  array('number', [], '[-0, ...xs, ...ys]', [-0]);
  array('string', strings, '["b", ...xs, "", ...ys.slice(3), "c"]', ['b', ...strings, '', ...strings.slice(3), 'c']);
  array('boolean', [true, false], '[...xs, ...[true], ...ys]', [true, false, true, true, false]);
  const report = await check(lines.join('\n'));
  expect(report.verified).toEqual(expected);
  expect(new Set(report.messages)).toEqual(new Set(['Postcondition failed']));
}, 240_000);

const literalSearch = (post: string, type: string, call: string) =>
  `/** @ensures ${post} */\nexport function f(x: ${type}, y: ${type}): ${call.includes('indexOf') ? 'number' : 'boolean'} { return ${call}; }`;
test.each([
  ['string', "['a', 'b'].includes(x)", "result === (x === 'a' || x === 'b')"],
  ['string', "['a', 'b', 'a'].indexOf(x)", "result === (x === 'a' ? 0 : x === 'b' ? 1 : -1)"],
  ['number', '[y, -0].includes(x)', 'result === (x === 0 || x === y || Object.is(x, y))'],
  ['number', '[NaN, 1].indexOf(x)', 'result === (x === 1 ? 1 : -1)'],
  ['string | null', "[y, 'a'].includes(x)", "result === (x === y || x === 'a')"],
  ['string | number', "['string', 'number'].includes(typeof x)", 'result'],
  ['unknown', "['string', 'number'].indexOf(typeof x)", "(result === 1) === (typeof x === 'number')"],
])('%s: %s', async (type, call, post) => {
  expect(await check(literalSearch(post, type, call))).toEqual({ verified: ['f'], messages: [] });
  expect(await check(literalSearch(`!(${post})`, type, call))).toEqual({
    verified: [],
    messages: ['Postcondition failed'],
  });
});

test('a search in an array literal evaluates every element and accepts one value', async () => {
  const one = async (value: string) =>
    (await check(`export function f(xs: readonly number[]): boolean { return ${value}; }`)).messages;
  expect(await one('[1, xs[0]].includes(1)')).toEqual(['Array index out of bounds']);
  expect(await one('[1, 2].includes(xs[0])')).toEqual(['Array index out of bounds']);
  expect(await one('[1, 2].includes(1, 1)')).toEqual([expect.stringContaining('A start position is unsupported')]);
  expect(await one('[...xs, 1].includes(1)')).toEqual([expect.stringContaining('without spreads or holes')]);
});

test('indexOf searches from an absolute or relative position', async () => {
  const source = (last: number) => `/**
 * @ensures -1 <= result && result < xs.length
 * @ensures implies(xs.length === 2 && xs[0] === 1 && xs[1] === 1 && from === -1, result === ${last})
 * @ensures implies(from >= xs.length, result === -1)
 * @ensures implies(xs.length === 1 && xs[0] === 1 && from < -1, result === 0)
 */
export function search(xs:readonly number[],from:int):int{return xs.indexOf(1,from)}`;
  expect(await check(source(1))).toEqual({ verified: ['search'], messages: [] });
  expect(await check(source(0))).toEqual({ verified: [], messages: ['Postcondition failed'] });
});
