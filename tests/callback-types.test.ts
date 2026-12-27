import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, describe, expect, test } from 'vitest';
import { verify } from '../packages/core/src/verify.js';

// TypeScript takes any number for a type such as uint8, so the proof has to show that the value fits.
const dir = mkdtempSync(join(tmpdir(), 'rattlescript-callback-types-'));
afterAll(() => rmSync(dir, { recursive: true, force: true }));
let index = 0;
async function check(code: string, ext = 'ts', isolated = false) {
  const path = join(dir, ++index + '.' + ext);
  writeFileSync(path, code);
  const { verified, diagnostics } = await verify([path], { isolated });
  return { verified, messages: diagnostics.map((d) => d.message) };
}

const imports =
  "import { ensures, requires, invariant, forall, exists, type int, type uint8, type float32, type FiniteNumber } from '@rattlescript/core';\n";
const numbers = 'xs: readonly number[]';
const bytes = 'xs: readonly uint8[]';
const f = (params: string, type: string, result: string, clauses = '') =>
  `${imports}export function f(${params}): ${type} { ${clauses} return ${result}; }`;
const conversion = /^Conversion to int requires a safe integer/;
const range = /^Type invariant failed: uint8/;

/** The program verifies, or fails with only this message. */
async function expectResult(code: string, message?: RegExp, ext = 'ts', isolated = false) {
  const { verified, messages } = await check(code, ext, isolated);
  expect(messages).toEqual(message ? [expect.stringMatching(message)] : []);
  if (message) expect(verified).not.toContain('f');
  else expect(verified).toContain('f');
}

describe('in code', () => {
  test.each([
    ['every', 'boolean'],
    ['some', 'boolean'],
    ['findIndex', 'number'],
    ['find', 'number | undefined'],
    ['filter', 'readonly number[]'],
    ['map', 'readonly unknown[]'],
  ])('checks the elements in %s', async (name, type) => {
    const call = name === 'map' ? 'xs.map((x: uint8) => x + 1)' : `xs.${name}((x: uint8) => x > 1)`;
    const own = { filter: 'readonly uint8[]', map: 'readonly number[]' }[name] ?? type;
    await expectResult(f(bytes, own, call));
    await expectResult(f(numbers, own.replace('uint8', 'number'), call), conversion);
  });

  test.each<[string, string, string, RegExp?, string?]>([
    [numbers, 'readonly number[]', 'xs.map((x): uint8 => 3)'],
    [numbers, 'readonly number[]', 'xs.map((x): uint8 => 300)', range],
    [numbers, 'readonly number[]', 'xs.map((x): uint8 => { if (x > 3) return 1; return 300; })', range],
    [numbers, 'boolean', 'xs.every((x): uint8 => 1)', /^This value cannot have the type uint8$/],
    [numbers, 'readonly number[]', 'xs.map((x, i: int) => i)'],
    [numbers, 'readonly number[]', 'xs.map((x, i: uint8) => i)', range],
    [numbers, 'readonly number[]', 'xs.map((x, i: uint8) => i)', undefined, 'requires(xs.length < 200);'],
    [numbers, 'readonly number[]', 'xs.map((x, i: float32) => 1)', /^The position is an integer/],
    [numbers, 'readonly number[]', 'xs.map((x: number) => x)'],
    ['xs: readonly float32[]', 'readonly number[]', 'xs.map((x: float32) => 1)'],
    [numbers, 'readonly number[]', 'xs.map((x: float32) => 1)', /^Conversion to float32 loses precision/],
    [numbers, 'readonly number[]', 'xs.map((x: FiniteNumber) => 1)', /^Type invariant failed: FiniteNumber/],
    ['xs: readonly (uint8 | null)[]', 'boolean', 'xs.every((x: uint8 | null) => x === null)'],
    ['xs: readonly (number | null)[]', 'boolean', 'xs.every((x: uint8 | null) => x === null)', conversion],
    // JavaScript stops at 1 and never reads 300.
    ['', 'boolean', 'xs.some((x: uint8) => x === 1)', range, 'const xs: readonly number[] = [1, 300];'],
    ['', 'boolean', 'xs.some((x: uint8) => x === 1)', undefined, 'const xs: readonly number[] = [1, 200];'],
    [numbers, 'boolean', 'xs.length === 0 && xs.every((x: uint8) => x > 1)'],
    [numbers, 'boolean', 'xs.length > 0 && xs.every((x: uint8) => x > 1)', conversion],
    [numbers + ', ys: readonly uint8[]', 'boolean', 'xs.every((x) => ys.every((y: uint8) => y >= x))'],
    [numbers + ', ys: readonly uint8[]', 'boolean', 'ys.every((y) => xs.every((x: uint8) => y >= x))', conversion],
  ])('(%s): %s => %s', async (params, type, result, message, clauses) => {
    await expectResult(f(params, type, result, clauses), message);
  });

  test.each<[string, string, RegExp?]>([
    [bytes, '(a, x: uint8) => x, 0'],
    [numbers, '(a, x: uint8) => 0, 0', conversion],
    [numbers, '(a, x, i: uint8) => i, 0', range],
    [numbers, '(a, x): uint8 => 300, 0', range],
    [numbers, '(a: uint8, x) => a, 300', range],
    [numbers, '(a: uint8, x) => 300, 0', range],
    [bytes, '(a: uint8, x) => { invariant(a >= 0 && a <= 255); return x; }, 0'],
  ])('(%s): xs.reduce(%s)', async (params, args, message) => {
    await expectResult(f(params, 'number', `xs.reduce(${args})`), message);
  });

  test('checks a while loop invariant', async () => {
    const loop = (params: string) =>
      `${imports}export function f(${params}): number { let i = 0; while (i < xs.length) { invariant(i >= 0); invariant(xs.every((x: uint8) => x >= 0)); i++; } return i; }`;
    await expectResult(loop(bytes));
    await expectResult(loop(numbers), conversion);
  });
});

describe('in a contract', () => {
  test.each<[string, string, RegExp?]>([
    [bytes, 'requires(xs.every((x: uint8) => x > 1));'],
    [numbers, 'requires(xs.every((x: uint8) => x > 1));', conversion],
    [numbers, 'requires(xs.length > 0 && xs.every((x: uint8) => x > 1));', conversion],
    [numbers, 'requires(xs.length === 0 && xs.every((x: uint8) => x > 1));'],
    [numbers, 'requires(xs.every((x) => Number.isSafeInteger(x))); requires(xs.every((x: int) => x > 1));'],
    [bytes, 'ensures((r: number) => xs.every((x: uint8) => x >= 0));'],
    [numbers, 'ensures((r: number) => xs.every((x: uint8) => x >= 0) || r === 1);', conversion],
    [numbers, 'ensures((r: number) => forall(0, 200, (i: uint8) => i >= 0));'],
    [numbers, 'ensures((r: number) => forall(0, 300, (i: uint8) => i >= 0));', range],
    [numbers, 'ensures((r: number) => exists(0, 300, (i: uint8) => i === 299));', range],
    // No position is in the range, so there is nothing to show.
    [numbers, 'ensures((r: number) => forall(300, 300, (i: uint8) => i < 0));'],
    [numbers, 'ensures((r: number) => exists(300, 300, (i: uint8) => true));', /^Postcondition failed/],
    [numbers, 'ensures((r: number) => forall(0, 3, (i) => xs.every((x: uint8) => x >= 0) || r === 1));', conversion],
    [bytes, 'ensures((r: number) => forall(0, 3, (i) => xs.every((x: uint8) => x >= 0)));'],
  ])('(%s) %s', async (params, clauses, message) => {
    await expectResult(f(params, 'number', '1', clauses), message);
  });

  test('gives the body no fact that nothing proves', async () => {
    const clauses =
      'requires(xs.length > 0); requires(xs.every((x: uint8) => true)); ensures((r: number) => r <= 255);';
    const { verified, messages } = await check(f(numbers, 'number', 'xs[0]', clauses));
    expect(verified).toEqual([]);
    expect(messages).toContainEqual(expect.stringMatching(conversion));
  });

  test('gives the caller no fact that nothing proves', async () => {
    const callee = `${imports}function g(${numbers}): boolean { ensures((r: boolean) => r || xs.every((x: uint8) => x > 1)); return true; }\n`;
    const caller = (clause: string) =>
      `${callee}export function f(${numbers}): number { ${clause} const r = g(xs); return r || xs.length === 0 ? 0 : xs[0]; }`;
    expect(await check(caller('ensures((n: number) => n >= 1);'))).toEqual({
      verified: ['g'],
      messages: [expect.stringMatching(/^Postcondition failed/)],
    });
    expect((await check(caller(''))).verified).toEqual(['g', 'f']);
  });
});

// Nothing proves the contract of a package, so a caller would take 0.5 for the integer that it is converted to.
test.each<[string, RegExp?]>([
  ['(x) => x === 0'],
  ['(x: number) => x === 0'],
  ['(x: int) => x === 0', /Nothing proves in a trusted contract that this value is int/],
])('the contract of a package with %s', async (callback, message) => {
  const project = join(dir, 'project' + ++index);
  const files = {
    'package.json': '{"name":"shop","type":"module"}',
    'node_modules/acme/package.json': '{"name":"acme","version":"1.0.0","type":"module","types":"./index.d.ts"}',
    'node_modules/acme/index.d.ts': `import type { int } from '@rattlescript/core';\n/** @ensures result === xs.every(${callback}) */\nexport declare function zero(xs: readonly number[]): boolean;\n`,
    'main.ts': `import { zero } from 'acme';\n/** @ensures result === xs.every((x) => x === 0) */\nexport function f(xs: readonly number[]): boolean { return zero(xs); }\n`,
  };
  mkdirSync(join(project, 'node_modules/acme'), { recursive: true });
  for (const [name, text] of Object.entries(files)) writeFileSync(join(project, name), text);
  const { verified, diagnostics } = await verify([join(project, 'main.ts')], {});
  expect(verified).toEqual(message ? [] : ['f']);
  if (message) expect(diagnostics[0]!.message).toMatch(message);
  else expect(diagnostics).toEqual([]);
});

describe('types that the check cannot use', () => {
  const alias = /^Use a numeric annotation directly, without aliases or unions$/;
  const field = /^uint8 is not checked in this type\. Use the type that the array gives its elements$/;
  test.each<[string, string, string, RegExp?]>([
    ['type Byte = uint8;', numbers, '(x: Byte) => x > 1', alias],
    ['type Id = number;', numbers, '(x: Id) => x > 1'],
    ['interface Item { price: uint8 }', 'xs: readonly Item[]', '(x: Item) => x.price < 256'],
    ['interface Item { price: number }', 'xs: readonly Item[]', '(x: { price: number }) => x.price > 2'],
    ['interface Item { price: number }', 'xs: readonly Item[]', '(x: { price: uint8 }) => x.price > 2', field],
    ['interface Item { price: number }', 'xs: readonly Item[]', '({ price }: { price: uint8 }) => price > 2', field],
    [
      'interface Item { price: number }\ninterface Small { price: uint8 }',
      'xs: readonly Item[]',
      '(x: Small) => x.price > 2',
      field,
    ],
    [
      'interface Item { price: number }\ninterface Small { price: uint8 }\ninterface Next extends Small {}',
      'xs: readonly Item[]',
      '(x: Next) => true',
      field,
    ],
    [
      'interface Item { price: number }\ndeclare class Small { price: uint8 }\ndeclare class Next extends Small {}',
      'xs: readonly Item[]',
      '(x: Next) => true',
      field,
    ],
    [
      'interface Item { price: number }\nconst small = { price: 1 as uint8 };',
      'xs: readonly Item[]',
      '(x: typeof small) => true',
      field,
    ],
    [
      'interface Item { price: number }\ninterface Big { price: number }\ninterface Next extends Big {}',
      'xs: readonly Item[]',
      '(x: Next) => true',
    ],
    [
      'interface Small { price: uint8 }\ninterface Item extends Small {}',
      'xs: readonly Item[]',
      '(x: Item) => x.price < 256',
    ],
  ])('%s (%s): %s', async (types, params, callback, message) => {
    await expectResult(f(params, 'boolean', `xs.every(${callback})`) + '\n' + types, message);
  });

  test('rejects a refinement of .rts', async () => {
    const code = (type: string) =>
      `spec function isByte(n: number): boolean { return n >= 0 && n <= 255; }\ntype Byte = number where isByte;\nexport function f(xs: readonly number[]): boolean { return xs.every((x: ${type}) => x > 1); }`;
    await expectResult(code('number'), undefined, 'rts');
    await expectResult(code('Byte'), /^Use a refinement directly on a parameter, return or local$/, 'rts');
  });
});

describe.each([true, false])('in JavaScript, isolated: %s', (isolated) => {
  const whole = /^uint8 in the type of a whole callback is not checked/;
  const last = (tag: string) => new RegExp(`^Only the last JSDoc comment .* Put the @${tag} in that one$`);
  test.each<[string, string, RegExp?]>([
    ['uint8', 'every((/** @type {uint8} */ x) => x > 1)'],
    ['number', 'every((/** @type {uint8} */ x) => x > 1)', conversion],
    ['uint8', 'every(/** @param {uint8} x */ (x) => x > 1)'],
    ['number', 'every(/** @param {uint8} x */ (x) => x > 1)', conversion],
    ['number', 'some((x, /** @type {int} */ i) => i > 1)'],
    ['number', 'map(/** @returns {uint8} */ (x) => 30).length > 1'],
    ['number', 'map(/** @returns {uint8} */ (x) => 300).length > 1', range],
    ['number', 'every(/** @type {(x: number) => boolean} */ (x) => x > 1)'],
    ['number', 'every(/** @type {(x: uint8) => boolean} */ (x) => x > 1)', whole],
    ['number', 'every(/** @satisfies {(x: uint8) => boolean} */ (x) => x > 1)', whole],
    ['number', 'every(/** @type {uint8} */ x => x > 1)', whole],
    ['number', 'every((x /** @type {uint8} */) => x > 1)', /^Put the @type comment of x directly before its name$/],
    ['number', 'every((x\n/** @type {uint8} */) => x > 1)', /^Put the @type comment of x directly before its name$/],
    ['number', 'every((/** @type {uint8} */ /** A byte. */ x) => x > 1)', last('type')],
    ['number', 'every(/** @param {uint8} x */ /** @returns {boolean} */ (x) => x > 1)', last('param')],
  ])('%s[]: %s', async (element, call, message) => {
    const mapped = call.startsWith('map');
    const [body, result] = mapped
      ? [`const ys = xs.${call.replace('.length > 1', '')}; return ys.length > 1;`, 'xs.length > 1']
      : [`return xs.${call};`, 'result'];
    const code = `/** @param {readonly ${element}[]} xs\n * @returns {boolean}\n * @ensures result === (${result}) */\nexport function f(xs) { ${body} }`;
    await expectResult(code, message, 'js', isolated);
  });

  test('checks a callback in a method', async () => {
    const code = (element: string) =>
      `export class A {\n  /** @param {readonly ${element}[]} xs\n   * @returns {boolean}\n   * @ensures !result || xs.length >= 0 */\n  m(xs) { return xs.every((/** @type {uint8} */ x) => x > 1); }\n}`;
    expect(await check(code('uint8'), 'js', isolated)).toEqual({ verified: ['A.m'], messages: [] });
    expect(await check(code('number'), 'js', isolated)).toEqual({
      verified: [],
      messages: [expect.stringMatching(conversion)],
    });
  });
});
