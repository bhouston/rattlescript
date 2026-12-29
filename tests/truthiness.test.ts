import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import ts from 'typescript';
import { afterAll, expect, test } from 'vitest';
import { compile, verify, verifyWithTests, type Options } from '../packages/core/src/verify.js';

const dir = mkdtempSync(join(tmpdir(), 'verifyscript-truth-'));
afterAll(() => rmSync(dir, { recursive: true, force: true }));
let id = 0;
function file(source: string, ext = 'ts') {
  const path = join(dir, `truth${++id}.${ext}`);
  writeFileSync(path, (ext === 'ts' ? "import type { int } from '@verifyscript/core';\n" : '') + source);
  return path;
}
async function check(source: string, options: Options = {}, ext?: string) {
  const { verified, diagnostics } = await verify([file(source, ext)], options);
  return { verified, messages: diagnostics.map((d) => d.message) };
}
const fn = (name: string, params: string, returns: string, ensures: string, body: string) =>
  `/** @ensures ${ensures} */\nexport function ${name}(${params}): ${returns} { ${body} }\n`;

type Value = string | number | bigint | boolean | null | undefined;
const show = (x: Value) =>
  Object.is(x, -0) ? '-0' : typeof x === 'string' ? JSON.stringify(x) : `${x}${typeof x === 'bigint' ? 'n' : ''}`;
const same = (a: string, b: Value) => (typeof b === 'number' ? `Object.is(${a}, ${show(b)})` : `${a} === ${show(b)}`);
// The first value of each type is false, and the last is another true one.
const values: [type: string, values: Value[], other: Value][] = [
  ['string', ['', 'a', '0', 'false', ' '], 'z'],
  ['number', [0, -0, NaN, 1, -2.5, Infinity, 5e-324], 7],
  ['bigint', [0n, 1n, -1n], 7n],
  ['boolean', [false, true], true],
];

test.each(['mixed', 'float64'] as const)(
  'conditions, && and || match Node in %s mode, and another result fails',
  async (numericMode) => {
    const right: string[] = [];
    const wrong: string[] = [];
    for (const [base, own, other] of values)
      for (const x of [...own, null, undefined]) {
        const type = `${base} | null | undefined`;
        const add = (returns: string, body: string, result: Value, miss: Value) => {
          const source = (name: string, value: Value) =>
            fn(name, `x: ${type}`, returns, `!(${same('x', x)}) || ${same('result', value)}`, body);
          right.push(source('r' + right.length, result));
          wrong.push(source('w' + wrong.length, miss));
        };
        add('boolean', 'return !!x;', !!x, !x);
        add('int', 'if (x) return 1; else return 2;', x ? 1 : 2, x ? 2 : 1);
        const [falsy] = own;
        // oxlint-disable-next-line typescript/prefer-nullish-coalescing -- the operator is what the test is about
        add(base, `return x || ${show(other)};`, x || other, falsy);
        add(type, `return x && ${show(other)};`, x && other, x ? falsy : other);
      }
    const report = await check(right.join(''), { numericMode });
    expect(report.messages).toEqual([]);
    expect(report.verified).toHaveLength(right.length);
    expect(await check(wrong.join(''), { numericMode })).toEqual({
      verified: [],
      messages: wrong.map(() => 'Postcondition failed'),
    });
  },
  240_000,
);

test('a condition can join values of different types', async () => {
  const params = 's: string, n: number, b: bigint | undefined';
  const body = 'if (s && (n || !b)) return 1; return 2;';
  const exact = "result === (s !== '' && ((n !== 0 && !Number.isNaN(n)) || b === undefined || b === 0n) ? 1 : 2)";
  const near = "result === (s !== '' && (n !== 0 || b === undefined || b === 0n) ? 1 : 2)";
  expect(await check(fn('f', params, 'int', exact, body))).toEqual({ verified: ['f'], messages: [] });
  expect((await check(fn('f', params, 'int', near, body))).messages).toEqual(['Postcondition failed']);
});

test.each([
  ['(b || c) !== false', 'boolean', 'result === (b || c !== false)', 'result === (b || c === true)'],
  ['b || c', 'boolean | undefined', 'b ? result === true : result === c', 'result !== undefined'],
  ['b && c', 'boolean | undefined', 'b ? result === c : result === false', 'result === c'],
  ['(b || b) || (c || c)', 'boolean | undefined', 'b ? result === true : result === c', 'result === c'],
  ['b || null', 'boolean | null', 'b ? result === true : result === null', 'result === null'],
])('a boolean before an operand that can be missing: %s', async (value, returns, right, wrong) => {
  const source = (ensures: string) =>
    fn('f', 'b: boolean, c: boolean | undefined', returns, ensures, `return ${value};`);
  expect(await check(source(right))).toEqual({ verified: ['f'], messages: [] });
  expect((await check(source(wrong))).messages).toEqual(['Postcondition failed']);
});

test('the right operand is checked only where it runs', async () => {
  const f = (type: string, body: string) => check(fn('f', type, 'bigint', 'true', body));
  expect((await f('n: bigint', 'return n && 10n / n;')).messages).toEqual([]);
  expect((await f('n: bigint', 'return n || 10n / n;')).messages).toEqual(['Division by zero']);
  expect((await f('n: bigint', 'if (n && 10n / n) return 1n; return 0n;')).messages).toEqual([]);
  expect((await f('n: bigint', 'if (!n || 10n / n) return 1n; return 0n;')).messages).toEqual([]);
  expect((await f('n: bigint', 'if (n || 10n / n) return 1n; return 0n;')).messages).toEqual(['Division by zero']);
  expect((await f('n: bigint', 'return n ? 1n : 10n / n;')).messages).toEqual(['Division by zero']);
});

test('a condition narrows until the next assignment', async () => {
  const source = (after: string) =>
    fn(
      'f',
      's: string | undefined, t: string | undefined',
      'int',
      'result >= 0',
      `let u = s; if (u) { ${after} return u!.length; } return 0;`,
    );
  expect(await check(source(''))).toEqual({ verified: ['f'], messages: [] });
  expect((await check(source('u = t;'))).messages).toEqual(['u can be undefined']);
  const falsy = (ensures: string) =>
    fn('f', 's: string | undefined', 'boolean', ensures, 'if (s) return true; return s === undefined;');
  expect((await check(falsy("result === (s !== '')"))).verified).toEqual(['f']);
  expect((await check(falsy('result'))).messages).toEqual(['Postcondition failed']);
});

test('loops and callbacks take any scalar as a condition', async () => {
  const loop = (ensures: string, condition: string) => `/** @requires 0 <= n && n <= 20
 * @ensures ${ensures} */
export function f(n: int): int {
  let m = n; let k = 0;
  /** @invariant 0 <= m && m <= n && k === n - m
   * @decreases m */
  while (${condition}) { m = m - 1; k = k + 1; }
  return k;
}`;
  expect((await check(loop('result === n', 'm'))).messages).toEqual([]);
  expect((await check(loop('result === n', "m && 'x'"))).messages).toEqual([]);
  expect((await check(loop('result === n - 1', 'm'))).messages).toEqual(['Postcondition failed']);
  // The body runs for m === 0 too.
  expect((await check(loop('result === n', "m || 'x'"))).verified).toEqual([]);

  const callback = (ensures: string, body: string) =>
    check(fn('f', 'xs: readonly (int | null)[]', 'boolean', ensures, body));
  const every = 'return xs.every((x) => x);';
  expect((await callback('result === !xs.some((x) => x === null || x === 0)', every)).messages).toEqual([]);
  expect((await callback('result === !xs.some((x) => x === null)', every)).messages).toEqual(['Postcondition failed']);
  const block = 'return xs.some((x) => { if (!x) return x; return 1; });';
  expect((await callback('result === xs.some((x) => x !== null && x !== 0)', block)).messages).toEqual([]);
  expect((await callback('result === (xs.length > 0)', block)).messages).toEqual(['Postcondition failed']);
});

test('contracts, JavaScript, methods and isolated checks agree', async () => {
  const clauses = (wrong: string) => `/**
 * @param {string} s
 * @param {number} n
 * @returns {int}
 * @requires !!s
 * @ensures result === (s && n ? 1 : 2)${wrong}
 */
`;
  const body = '(s, n) { if (n && s) return 1; return 2; }';
  const method = (wrong: string) => `export class C {\n${clauses(wrong)}f${body}\n}`;
  for (const [source, options] of [
    [(wrong: string) => `${clauses(wrong)}export function f${body}`, {}],
    [method, {}],
    [method, { isolated: true }],
  ] as const) {
    const right = await check(source(''), options, 'js');
    expect(right.messages).toEqual([]);
    expect(right.verified).toHaveLength(1);
    expect((await check(source(' && n !== 0'), options, 'js')).messages).toEqual(['Postcondition failed']);
  }
});

test('checked exports and generated tests run the same conditions', async () => {
  const guarded = file(`/** @requires !(s && n)
 * @ensures result === (n || 5) */
export function f(s: string | undefined, n: number): number { return n || 5; }`);
  const { diagnostics, outputs } = await compile([guarded], { checkedExports: true });
  expect(diagnostics).toEqual([]);
  const { f } = (await import(
    /* @vite-ignore */ 'data:text/javascript,' + encodeURIComponent(outputs[0]!.javascript)
  )) as { f: (s: string | undefined, n: number) => number };
  expect([f('', 3), f(undefined, 2), f('a', NaN), f('a', -0)]).toEqual([3, 2, 5, 5]);
  expect(() => f('a', 1)).toThrow('precondition failed');

  const wrong = file(`/** @ensures result === (n && 5) */
export function f(n: number | null): number { return n ? 5 : 1; }`);
  const { tests } = await verifyWithTests([wrong], join(dir, 'truth.test.mjs'));
  expect(tests).toContain('&&');
});

test.each(['readonly number[]', 'number[]'])('the guards of head and last in lodash with %s', async (type) => {
  const guard = (name: string, index: string, body: string, empty = 'array.length !== 0') => `/**
 * @param {${type}} array
 * @returns {number | undefined}
 * @ensures ${empty} || result === undefined
 * @ensures array.length === 0 || Object.is(result, array[${index}])
 */
export function ${name}(array) {
  ${body}
}
`;
  const head = 'return (array && array.length) ? array[0] : undefined;';
  const last = `var length = array == null ? 0 : array.length;
  return length ? array[length - 1] : undefined;`;
  const source = guard('head', '0', head) + guard('last', 'array.length - 1', last);
  const { diagnostics, outputs } = await compile([file(source, 'js')], { checkedExports: true });
  expect(diagnostics).toEqual([]);
  for (const line of [head, ...last.split('\n')]) expect(outputs[0]!.javascript).toContain(line.trim());
  const made = (await import(
    /* @vite-ignore */ 'data:text/javascript,' + encodeURIComponent(outputs[0]!.javascript)
  )) as Record<'head' | 'last', (array: number[]) => number | undefined>;
  expect([[], [NaN], [-0, 2]].map((xs) => [made.head(xs), made.last(xs)])).toEqual([
    [undefined, undefined],
    [NaN, NaN],
    [-0, 2],
  ]);
  expect((await check(source, { isolated: true }, 'js')).verified).toEqual(['head', 'last']);
  // Neither takes the branch for a missing array.
  const wrong = guard('head', '0', head, 'false') + guard('last', 'array.length - 1', last, 'false');
  expect((await check(wrong, {}, 'js')).messages).toEqual(['Postcondition failed', 'Postcondition failed']);
});

test.each([
  ['readonly number[]', '[]', '[1]'],
  ['number[]', '[]', '[1]'],
  ['readonly string[]', '[]', "['']"],
  ['readonly { readonly a: int }[]', '[]', '[{ a: 0 }]'],
  ['ReadonlyMap<string, int>', 'new Map()', "new Map([['', 0]])"],
  ['ReadonlySet<int>', 'new Set()', 'new Set([0])'],
])('a value of type %s is true and never null or undefined', async (type, ...inputs) => {
  const forms = {
    'x == null': false,
    'null === x': false,
    '(x) === undefined': false,
    'undefined == x': false,
    'x != null': true,
    'null !== x': true,
    'x !== undefined': true,
    'undefined != (x)': true,
    '!x': false,
    '!!x': true,
    'x ? true : false': true,
    '(x && n) ? true : false': true,
    '!((x) && n > 1) || !x': true,
    '(!x || n > 1) ? true : false': false,
  };
  const source = (flip: boolean) =>
    Object.entries(forms)
      .map(([form, value], i) =>
        fn(`f${i}`, `x: ${type}, n: int`, 'boolean', `n !== 1 || result === ${value !== flip}`, `return ${form};`),
      )
      .join('');
  expect((await check(source(false))).messages).toEqual([]);
  const { outputText } = ts.transpileModule(source(false) + `export const inputs = [${inputs.join()}];`, {
    compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.ESNext },
  });
  const made = (await import(/* @vite-ignore */ 'data:text/javascript,' + encodeURIComponent(outputText))) as {
    inputs: unknown[];
  } & Record<string, (x: unknown, n: number) => boolean>;
  for (const x of made.inputs)
    expect(Object.keys(forms).map((_, i) => made[`f${i}`]!(x, 1))).toEqual(Object.values(forms));
  expect((await check(source(true))).messages).toEqual(Object.keys(forms).map(() => 'Postcondition failed'));
});

test('an array guard in contracts, statements, loops and values', async () => {
  const guarded = (ensures: string, body: string) => `/** @requires xs != null && !!xs
 * @ensures ${ensures} */
export function f(xs: readonly int[]): int { ${body} }`;
  const both = async (right: string, wrong: string, body: string) => {
    expect(await check(guarded(right, body))).toEqual({ verified: ['f'], messages: [] });
    expect((await check(guarded(wrong, body))).messages).toEqual(['Postcondition failed']);
  };
  await both('result === xs.length', 'result === 0', 'if (!xs) throw new TypeError(); return xs.length;');
  await both('xs && result === xs.length', '!xs', 'return xs && xs.length;');
  // TypeScript gives the array the type never in the dead branch.
  await both('result === 3', 'result === 1', 'if (xs == null) { return xs ? 1 : 2; } return 3;');
  await both(
    'result === xs.length',
    'result === 0',
    `let i: int = 0;
/** @invariant 0 <= i && i <= xs.length
 * @decreases xs.length - i */
while (xs && i < xs.length) { i++; }
return i;`,
  );
  const local = 'const ys = xs.slice(0); const zs: int[] = []; if (ys == null || !zs) return 0; zs.push(1); return 1;';
  await both('result === 1', 'result === 0', local);
});

test.each([
  ['xs: readonly number[], s: string', 'const v = (xs) && s; return v.length;', 'result === s.length'],
  ['xs: readonly { a: number }[], s: string', 'const v = xs && s; return v.length;', 'result === s.length'],
  ['m: ReadonlyMap<string, int>', "const v = m && m.get('a'); return v ?? 7;", "result === (m.get('a') ?? 7)"],
  ['m: ReadonlySet<string>', 'let n = m && m.size; return n;', 'result === m.size'],
  ['xs: readonly int[]', 'const v = xs && xs.find((x) => x > 1); return v ?? 2;', 'result > 1'],
  ['s: string', 'const xs = [1]; const v = xs && s; return v.length;', 'result === s.length'],
])('the value after an array guard needs no declared type: %s', async (params, body, ensures) => {
  const right = fn('f', params, 'number', ensures, body);
  expect(await check(right)).toEqual({ verified: ['f'], messages: [] });
  const wrong = fn('f', params, 'number', `!(${ensures})`, body);
  expect((await check(wrong)).messages).toEqual(['Postcondition failed']);
});

test('an array guard in a class method', async () => {
  const method = (tag: string, ensures: string, body: string) => `export class C {
  /** @param {readonly number[]} ${tag}\n * @returns {number}\n * @ensures ${ensures} */
  f(xs) { ${body} }
}`;
  const run = (source: string) => check(source, {}, 'js');
  const body = 'if (!xs) return 1; return xs == null ? 0 : xs.length;';
  expect((await run(method('xs', 'result === xs.length', body))).messages).toEqual([]);
  expect((await run(method('xs', 'result === 0', body))).messages).toEqual(['Postcondition failed']);
  expect((await run(method('[xs]', 'result === 1', 'return xs ? 1 : 0;'))).messages).toEqual(['Postcondition failed']);
});

test.each([
  ['x: { readonly a: int }', 'const y = x || x; return true;', 'Pass a record directly'],
  ['x: { readonly a: { readonly b: int } }', 'return !x.a;', 'Pass a record directly'],
  ['x: { readonly length: int }', 'return !x;', "TypeScript accepts values such as '' and 0"],
  ['x: { readonly length: int }', 'return x && x.length > 0;', "TypeScript accepts values such as '' and 0"],
  ['x: { readonly a?: int }', 'return !!x;', "TypeScript accepts values such as '' and 0"],
  ['x: { readonly [key: string]: int }', 'return !!x;', "TypeScript accepts values such as '' and 0"],
  ['x: readonly int[]', 'return x.slice(1) == null;', 'Bind a slice result'],
  ['x: readonly int[], y: readonly int[]', 'return x == y;', 'Arrays support only'],
  ['x: readonly int[], undefined: readonly int[]', 'return x == undefined;', 'Arrays support only'],
  ['x: readonly int[]', 'const n = (x || [1]).length; return n > 0;', 'Unsupported expression'],
])('rejects (%s) with %s', async (params, body, message) => {
  const { verified, messages } = await check(fn('f', params, 'boolean', 'true', body));
  expect(verified).toEqual([]);
  expect(messages.join('\n')).toContain(message);
});

test('a guard on a required record in an isolated check', async () => {
  const run = (type: string, ensures: string) =>
    verify(
      [
        file(
          `/**
 * @param {${type}} obj
 * @returns {boolean}
 * @ensures ${ensures}
 */
export function isElement(obj) {
  return !!(obj && obj.nodeType === 1);
}`,
          'js',
        ),
      ],
      { isolated: true },
    );
  const required = '{readonly nodeType: int}';
  expect(await run(required, 'result === (obj.nodeType === 1)')).toMatchObject({
    verified: ['isElement'],
    diagnostics: [],
  });
  expect(await run(required, 'result === (obj.nodeType === 2)')).toMatchObject({
    verified: [],
    diagnostics: [{ line: 4, message: 'Postcondition failed', counterexample: expect.anything() }],
  });
  // An optional record keeps its test.
  const optional = `${required} | null`;
  expect(await run(optional, 'result === (obj !== null && obj.nodeType === 1)')).toMatchObject({
    verified: ['isElement'],
    diagnostics: [],
  });
  expect(await run(optional, 'result || obj !== null')).toMatchObject({
    verified: [],
    diagnostics: [{ line: 4, message: 'Postcondition failed', counterexample: { obj: 'null' } }],
  });
});

const record = 'x: { readonly a: int }';
test.each([
  [record, 'return x && x.a;', 'result === x.a'],
  [record, 'const n = x && x.a; return n;', 'result === x.a'],
  [record, 'if (!x) return 0; return 1;', 'result === 1'],
  [record, 'return x ? 1 : 0;', 'result === 1'],
  [record, 'return x == null || x === undefined ? 0 : 1;', 'result === 1'],
  // '' is not null either.
  ['x: { readonly length: int }', 'return x === null ? 0 : 1;', 'result === 1'],
  ['{ x }: { readonly x: { readonly a: int } }', 'return x && x.a;', 'result === x.a'],
  ['x?: { readonly a: int }', 'return x ? 1 : 0;', 'result === (x === undefined ? 0 : 1)'],
  ['{ x }: { readonly x?: { readonly a: int } }', 'return x ? 1 : 0;', 'result === (x === undefined ? 0 : 1)'],
  // The declaration hides that the local can be missing.
  [
    `y: int, ${record}`,
    'let z!: { readonly a: int }; if (y > 0) z = x; return z ? 1 : 0;',
    'result === (y > 0 ? 1 : 0)',
  ],
])('a record is true where it is there: (%s) with %s', async (params, body, ensures) => {
  expect(await check(fn('f', params, 'int', ensures, body))).toEqual({ verified: ['f'], messages: [] });
  const wrong = await check(fn('f', params, 'int', `!(${ensures})`, body));
  expect(wrong).toEqual({ verified: [], messages: ['Postcondition failed'] });
});

// TypeScript does not say that the element can be missing.
test.each([
  ['return x[5] == null;', 'result === x.length <= 5'],
  ['const y = x[5]; return y ? true : false;', 'result === x.length > 5'],
  ['return x.every((y) => y != null);', 'result'],
])('an element of an array of objects is missing outside the array: %s', async (body, ensures) => {
  const params = 'x: readonly { readonly a: int }[]';
  expect(await check(fn('f', params, 'boolean', ensures, body))).toEqual({ verified: ['f'], messages: [] });
  const wrong = await check(fn('f', params, 'boolean', `!(${ensures})`, body));
  expect(wrong.messages).toEqual(['Postcondition failed']);
});

test('an object of a method is a condition only if its class is found', async () => {
  const run = (type: string, ensures: string) =>
    check(
      `export class C {
  /** @param {${type}} other\n * @returns {boolean}\n * @ensures ${ensures} */
  f(other) { return other ? true : false; }
}`,
      {},
      'js',
    );
  expect(await run('C', 'result')).toMatchObject({ verified: ['C.f'], messages: [] });
  expect((await run('C', '!result')).messages).toEqual(['Postcondition failed']);
  const { verified, messages } = await run('Object', 'result');
  expect(verified).toEqual([]);
  expect(messages).toEqual(['An object is unsupported as a condition. Compare it with null or undefined']);
});
