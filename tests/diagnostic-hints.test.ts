import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, expect, test } from 'vitest';
import { reviewContracts, verify } from '../packages/core/src/verify.js';

const dir = mkdtempSync(join(tmpdir(), 'verifyscript-hints-'));
afterAll(() => rmSync(dir, { recursive: true, force: true }));
let id = 0;
function fixture(code: string, ext = '.js') {
  const path = join(dir, 'case' + ++id + ext);
  writeFileSync(path, code);
  return path;
}
const fn = (param: string, ret: string, ensures: string, body: string) =>
  `/**\n * @param {${param}} x\n * @returns {${ret}}\n * @ensures ${ensures}\n */\nexport function f(x) { ${body} }\n`;

test.each([
  [
    fn('number[]', 'number', 'result >= 0', 'x.shift(); return 0;'),
    'Array parameter x is changed here, but a checked function can only read it. Build a new array with map or push instead',
  ],
  [
    fn('Iterable<number>', 'number', 'result >= 0', 'let n = 0; for (const v of x) n++; return n;'),
    'Expected bigint, number, boolean or string, found Iterable. It can be endless, and one pass can use it up. Take an array, such as readonly number[], and let callers write [...items]',
  ],
  [
    fn('{ d?: Date }', 'number', 'true', 'return x.d ? 1 : 0;'),
    'Date is unsupported here. Use a timestamp number, such as date.getTime()',
  ],
  [fn('string', 'string', 'result.length >= 0', 'return x.big();'), 'String method big is unsupported'],
  [
    fn('number', 'number[][]', 'result.length === 1', 'const matrix = [[x]]; return matrix;'),
    'Return an array of rows or build it by pushing slices with a positive stride',
  ],
  [
    `export class A {\n${fn('Map<string, number>', 'number', 'result >= 0', 'return 0;').replace('export function f', 'f')}}\n`,
    'Declare Map and Set parameters as ReadonlyMap or ReadonlySet. The caller may hold another reference',
  ],
  [
    fn('bigint', 'bigint', 'result >= 0n', 'return x & 5n;'),
    'Bitwise operators require number operands. A bigint supports & with a low-bit mask, and << and >> with a count from 0n to 1024n',
  ],
  [
    fn('number', 'boolean', 'result === (x < Number.EPSILON)', 'return x < Number.EPSILON;'),
    'Number.EPSILON is unsupported in this mode. Try --float64',
  ],
  [
    fn('readonly number[]', 'number', 'result === old(x.length)', 'return x.length;'),
    'old() can read only scalar parameters here. It can read an object or array only in @ensures of class methods, of async functions and of functions that change an object parameter',
  ],
  [
    fn('number', 'Promise<number>', 'true', 'const values = await Promise.resolve([x]); return values.length;').replace(
      'export function',
      'export async function',
    ),
    'Unsupported await of Promise.resolve([x]). Await a parameter of the type Promise<T>, a call of an async function with a contract, or a value that is not an object',
  ],
  [
    fn('number', 'number', 'result === x', 'do { return x; } while (true);'),
    'Unsupported loop. Add /** @invariant ... @decreases ... */ directly before it, or start the body with invariant(...) followed by decreases(...)',
  ],
])('explains unsupported input %#', async (code, message) => {
  const report = await verify([fixture(code)], { numericMode: 'safe-integer' });
  expect(report.diagnostics.map((d) => d.message)).toEqual([message]);
});

test('suggests a .ts or .js file for a class in a .vts file', async () => {
  const path = fixture(
    'class Box { id(x: number) { return x; } }\nfunction f(x: bigint): bigint\n  ensures result === x;\n{ return x; }\n',
    '.vts',
  );
  expect((await verify([path], { numericMode: 'safe-integer' })).diagnostics.map((d) => d.message)).toEqual([
    'Unsupported top-level class in a .vts file. Declare classes in a .ts or .js file',
  ]);
});

test('the suggested flags accept the same input', async () => {
  const epsilon = fixture(fn('number', 'boolean', 'result === (x < Number.EPSILON)', 'return x < Number.EPSILON;'));
  expect((await verify([epsilon], { numericMode: 'float64' })).diagnostics).toEqual([]);
});

const header = (returns: string, ...tags: string[]) =>
  [
    '/**',
    ' * @param {readonly number[]} prices',
    ` * @returns {${returns}}`,
    ...tags.map((t) => ' * ' + t),
    ' */',
  ].join('\n');
const messages = async (path: string, options = {}) =>
  (await verify([path], options)).diagnostics.map((d) => d.message);
const sum = (declaration: string, js = true) =>
  js
    ? `${header('number')}\nexport function total(prices) {\n  ${declaration}\n  for (const p of prices) sum += p;\n  return sum;\n}\n`.replace(
        ' */',
        ' * @requires prices.every((p) => p >= 0)\n * @ensures result >= 0\n */',
      )
    : `export function total(prices: readonly number[]): number {\n  ${declaration}\n  for (const p of prices) sum += p;\n  return sum;\n}\n`;

test.each([
  ['.js', '/** @type {number} */ let sum = 0;'],
  ['.ts', 'let sum: number = 0;'],
])('an array sum in a %s file needs no declared type', async (ext, declared) => {
  for (const line of ['let sum = 0;', declared])
    expect(await verify([fixture(sum(line, ext === '.js'), ext)])).toMatchObject({
      verified: ['total'],
      diagnostics: [],
    });
});

test('an array sum of floats verifies under @numeric int', async () => {
  const code = `/**\n * @numeric int\n * @param {readonly float64[]} prices\n * @returns {float64}\n */\nexport function total(prices) {\n  let sum = 0;\n  for (const p of prices) sum += p;\n  return sum;\n}\n/** @ensures result === 1 */\nexport function one() { return 1; }\n`;
  expect(await messages(fixture(code))).toEqual([]);
});

test('a reduce that starts at an integer literal can hold any number', async () => {
  const code = (ensures: string) =>
    `import { invariant } from '@verifyscript/core';\n` +
    `${header('number', '@requires prices.every((p) => p >= 0)', `@ensures ${ensures}`)}\n` +
    `export function total(prices) {\n  return prices.reduce((sum, p) => {\n    invariant(sum >= 0);\n    return sum + p;\n  }, 0);\n}\n`;
  expect(await messages(fixture(code('result >= 0')))).toEqual([]);
  expect(await messages(fixture(code('Number.isInteger(result)')))).toEqual(['Postcondition failed']);
});

test('a reduce without an invariant explains its model and labels it abstract', async () => {
  const code = (body: string) =>
    `/**\n * @param {readonly bigint[]} cents\n * @returns {bigint}\n * @requires cents.every((c) => c >= 0n)\n * @ensures result >= 0n\n */\nexport function total(cents) {\n  ${body}\n}\n`;
  const report = await verify([fixture(code('return cents.reduce((sum, c) => sum + c, 0n);'))]);
  expect(report.diagnostics).toEqual([
    expect.objectContaining({
      message: 'Postcondition failed. Nothing is known about sum until the reduce callback has an invariant',
      abstract: true,
    }),
  ]);
  // A failure that does not depend on the accumulator gets no hint.
  const other = code('const sum = cents.reduce((s, c) => s + c, 0n);\n  return cents.length > 0 ? -1n : 0n;');
  expect(await messages(fixture(other))).toEqual(['Postcondition failed']);
  // The hint is the same for an isolated function, which states the invariant in a comment.
  const isolated = fixture(
    '/**\n * @returns {number}\n * @ensures result === 4\n */\nexport function f() { const xs = [1, 2]; return xs.reduce((a, b) => a + b, 0); }\n',
  );
  expect(await messages(isolated, { isolated: true })).toEqual([
    'Postcondition failed. Nothing is known about a until the reduce callback has an invariant',
  ]);
});

test('reviews a reduce whose alternatives differ only in the abstract accumulator', async () => {
  const file = fixture(
    '/**\n * @param {readonly bigint[]} xs\n * @param {bigint} n\n * @returns {bigint}\n * @ensures true\n */\nexport function f(xs, n) { return xs.reduce((a, x) => a + x, 0n); }\n',
  );
  const { review } = await reviewContracts([file]);
  expect(review).toContainEqual(expect.objectContaining({ replacement: 'n', status: 'allowed', abstract: true }));
});

test('a function in the result of a JSDoc function is not a record', async () => {
  const direct = fixture(fn('number', '() => number', "typeof result === 'function'", 'return () => 1;'));
  expect(await messages(direct)).toEqual([]);
  const callable = fixture(fn('number', '() => number', 'true', 'function nested() { return 1; } return nested;'));
  expect((await messages(callable))[0]).toMatch(
    /^A function inside a function .* cannot be stored in another way or returned/,
  );
});

test('suggests the time value for a new Date in another value', async () => {
  expect(
    await messages(fixture(fn('Date', 'number', 'result !== result || result <= 6', 'return x.getDay();'))),
  ).toEqual([]);
  expect(
    await messages(fixture(fn('Date', 'number', 'result !== result || result <= 5', 'return x.getDay();'))),
  ).toEqual([expect.stringMatching(/^Postcondition failed/)]);
  expect(await messages(fixture(fn('number', 'number', 'true', 'return new Date(x) === null ? 1 : 0;')))).toEqual([
    expect.stringMatching(/^new Date\(x\) is supported only as/),
  ]);
});

test('explains imports in isolated functions', async () => {
  const path = fixture(
    `import './setup.js';\nimport { invariant } from '@verifyscript/core';\n${fn('number', 'number', 'result === x', 'invariant(true); return x;')}`,
  );
  expect(await messages(path, { isolated: true })).toEqual([
    'invariant is imported, and isolated functions cannot use imports. Try checking this file without --isolated',
  ]);
  // TypeScript uses another code when it knows a similar name.
  const similar = fixture(
    `import { Mathx } from 'mathx';\n${fn('number', 'number', 'result === x', 'return Mathx.abs(x);')}`,
  );
  expect(await messages(similar, { isolated: true })).toEqual([
    'Mathx is imported, and isolated functions cannot use imports. Try checking this file without --isolated',
  ]);
  // Only the name `old` itself gets the advice about old().
  const oldest = fixture(
    `import { oldest } from 'ages';\n${fn('number', 'number', 'result === x', 'return oldest(x);')}`,
  );
  expect(await messages(oldest, { isolated: true })).toEqual([
    'oldest is imported, and isolated functions cannot use imports. Try checking this file without --isolated',
  ]);
  expect(await messages(fixture(fn('number', 'number', 'result === x', 'return oldest(x);')))).toEqual([
    "TS2304 Cannot find name 'oldest'.",
  ]);
  const local = fixture(fn('number', 'number', 'result === x', 'return missing(x);'));
  expect(await messages(local, { isolated: true })).toEqual([expect.stringMatching(/^TS2304 .*'missing'/)]);
});

test.each([
  ['requires', 'x >= 0 - must be small'],
  ['requires', 'x >= 0, always'],
  ['requires', 'x >= 0 &&\n *   x < 5 or so'],
  ['ensures', 'result === x the same value'],
  ['decreases', 'x the count'],
])('reports one message for extra text in @%s %j', async (tag, text) => {
  const source = fixture(
    `/**\n * @param {number} x\n * @returns {number}\n * @${tag} ${text}\n */\nexport function f(x) { return x; }\n`,
  );
  const split = tag === 'decreases' ? '' : `, and split a long condition into several @${tag} tags`;
  const message = `Expected one expression ${tag === 'decreases' ? 'on one line ' : ''}after @${tag}. Put notes above the tags${split}`;
  for (const isolated of [false, true])
    expect((await verify([source], { isolated })).diagnostics).toEqual([
      expect.objectContaining({ message, line: 4, column: 4 }),
    ]);
});

test('says that an input is a directory', async () => {
  const [message] = await messages(dir);
  expect(message).toMatch(/^This is a directory\. Pass files instead, for example .*verifyscript-hints-.*\*\.js$/);
});

const config = (type: string) =>
  fixture(
    `/** @ensures result.x >= 0 */
export function config(): ${type} {
  return { x: 1, y: 0 };
}`,
    '.ts',
  );

test('an intersection with overlapping fields suggests one readonly record', async () => {
  const record = '{ readonly x: number, readonly y: number }';
  expect(await messages(config('{ readonly x: number } & { readonly x: number, readonly y: number }'))).toEqual([
    'An intersection return type is unsupported here. Combine the fields in a single readonly record, such as ' +
      record,
  ]);
  expect(await verify([config(record)])).toMatchObject({ verified: ['config'], diagnostics: [] });
});

test('explains approximate replacement results and leaves exact replacements alone', async () => {
  const file = fixture(
    String.raw`
/** @ensures implies(s === "001", result === "1") */
export function unpad(s: string): string {
  return s.replace(/^0+(?=\d)/u, "");
}
/** @ensures implies(s === "a 1!", result === "a1") */
export function keep(s: string): string {
  return s.replace(/[^\p{L}\p{N}]/gu, "");
}
/** @ensures implies(s === " xyz/ ", result === "xyz") */
export function trim(s: string): string {
  return s.trim().replace(/\/+$/gu, "");
}
/** @ensures implies(s === "001", result === "1") */
export function exact(s: string): string { return s.replace("0", ""); }
`,
    '.ts',
  );
  const { diagnostics } = await verify([file]);
  expect(diagnostics).toHaveLength(4);
  for (const failure of diagnostics.slice(0, 3)) {
    expect(failure).toMatchObject({
      message: 'Postcondition failed',
      abstract: true,
      hint: expect.stringMatching(/approximates the replacement text.*vsc replay/),
    });
  }
  expect(diagnostics[3]?.counterexample).toMatchObject({ s: '"001"', $result: '"01"' });
  expect(diagnostics[3]?.hint).toBeUndefined();
});
