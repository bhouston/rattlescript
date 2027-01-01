import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, describe, expect, test } from 'vitest';
import { expectProofPair } from './proof-pair.js';
import { verify } from '../packages/core/src/verify.js';

const dir = mkdtempSync(join(tmpdir(), 'verifyscript-new-arrays-'));
afterAll(() => rmSync(dir, { recursive: true, force: true }));
let id = 0;
async function check(code: string, ext = 'ts', isolated = false) {
  const path = join(dir, `a${++id}.${ext}`);
  writeFileSync(path, code);
  const { verified, diagnostics } = await verify([path], { isolated });
  return { verified, messages: diagnostics.map((d) => d.message), path };
}

const tail = `/** @ensures result.length <= xs.length */\nexport function tail<T>(xs: readonly T[]): T[] { return xs.slice(1); }\n`;
const same = `export function same(xs: readonly number[]): readonly number[] { return xs; }\n`;

describe('a function returns T[]', () => {
  test.each([
    'return [];',
    'return [1, 2];',
    'return [0, ...xs];',
    'return xs.slice(1);',
    'return xs.map((x) => x);',
    'return xs.filter((x) => x > 1).slice(1);',
    'return b ? xs.slice(1) : [];',
    'const a = xs.slice(1); const c = a; return c;',
    'const a = b ? xs.slice(1) : xs.slice(2); return a;',
    '\n/** @type {number[]} */\nconst a = [1]; a.push(2); return a;',
    'const a = g(xs); return a;',
    'return g(xs);',
  ])('that it made: %s', async (body) => {
    const { verified, messages, path } = await check(
      `/** @param {readonly number[]} xs\n * @param {boolean} b\n * @returns {number[]}\n * @ensures true */\nexport function f(xs, b) { ${body} }
/** @param {readonly number[]} xs\n * @returns {number[]}\n * @ensures true */\nexport function g(xs) { return xs.slice(); }\n`,
      'mjs',
    );
    expect(messages).toEqual([]);
    expect(verified.sort()).toEqual(['f', 'g']);
    // Two calls give two arrays, and neither is the argument.
    const { f } = (await import(path)) as { f: (xs: number[], b: boolean) => number[] };
    const xs = [3, 4, 5];
    for (const b of [true, false]) {
      const [one, two] = [f(xs, b), f(xs, b)];
      expect(new Set([one, two, xs]).size).toBe(3);
    }
  });

  test('with elements of other types', async () => {
    const { verified, messages } = await check(`type Item = { readonly n: number };
${tail}export function strings(s: string): string[] { return s.split(','); }
export function parts(s: string): string[] { const p = s.split(','); return p; }
export function nullable(xs: readonly (number | null)[]): (number | null)[] { return xs.slice(1); }
export function items(xs: Item[]): Item[] { return xs.slice(1); }
export function bound<T extends Item>(xs: T[]): T[] { return xs.slice(1); }
export function named(xs: readonly bigint[]): Array<bigint> { return xs.slice(1); }`);
    expect(messages).toEqual([]);
    expect(verified).toEqual(['tail', 'strings', 'parts', 'nullable', 'items', 'bound', 'named']);
  });

  test('a wrong contract fails', async () => {
    const code = (ensures: string) =>
      `/** @ensures ${ensures} */\nexport function f(xs: readonly number[]): number[] { return xs.slice(1); }`;
    expect((await check(code('result.length <= xs.length'))).verified).toEqual(['f']);
    expect((await check(code('result.length === xs.length'))).messages).toEqual(['Postcondition failed']);
  });

  test.each([
    ['(xs: number[]): number[] { return give(xs); }', 'f may not have made this array. Return a copy'],
    ['(xs: number[]): { a: number[] } { return { a: give(xs) }; }', 'A caller can change the array in a'],
    ['(xs: number[]): (number | null)[] { return xs; }', 'f may not have made this array. Return a copy'],
    ['(xs: number[]): number[] | undefined { return xs; }', 'Array parameter xs can only be read here'],
    ['(xs: readonly number[]): number[] { return xs; }', 'TS4104'],
    ['(xs: readonly number[]): number[] { return same(xs); }', 'TS4104'],
    ['(xs: readonly number[]): number[] { return xs as number[]; }', 'Expected an array binding'],
    ['(xs: number[]): number[] { const a = xs; return a; }', 'Array parameter xs can only be read here'],
    ['(p: { readonly a: number[] }): number[] { return p.a; }', 'f may not have made this array. Return a copy'],
    ['({ a }: { a: number[] }): number[] { return a; }', 'f may not have made this array. Return a copy'],
    ['(): number[] { return cache; }', 'cache is a module constant whose contents are unknown here'],
  ])('that something else can hold: %s', async (rest, message) => {
    const { verified, messages } = await check(
      `${same}export function give(xs: number[]): number[] { return xs; }\nconst cache = [1];\nexport function f${rest}`,
    );
    expect(verified).not.toContain('f');
    expect(messages).toEqual([expect.stringContaining(message)]);
  });

  // The type of a cast in JavaScript does not say that the array is new.
  test.each([
    ['return /** @type {number[]} */ (xs);', false],
    ['const a = b ? xs : xs.slice(); return /** @type {number[]} */ (a);', false],
    ['return b ? xs.slice() : /** @type {number[]} */ (xs);', false],
    ['{ const a = xs.slice(1); if (b) return a; } const a = xs; return /** @type {number[]} */ (a);', false],
    ['if (b) return ys; return /** @type {number[]} */ (xs);', false],
    ['const a = xs.slice(); return /** @type {number[]} */ (a);', true],
  ])('in isolated mode: %s', async (body, made) => {
    const { verified, messages } = await check(
      `/** @param {readonly number[]} xs\n * @param {boolean} b\n * @param {number[]} ys\n * @returns {number[]}\n * @ensures true */\nexport function f(xs, b, ys) { ${body} }\n`,
      'js',
      true,
    );
    expect(verified).toEqual(made ? ['f'] : []);
    expect(messages).toEqual(made ? [] : [expect.stringContaining('f may not have made this array')]);
  });
});

describe('a function that can return its own parameter', () => {
  // Recharts normalizeDashPattern
  const norm = (ensures: string) => `/**
 * @ensures result.length >= lines.length
 * @ensures ${ensures}
 */
export function norm(lines: number[]): number[] { return lines.length % 2 !== 0 ? [...lines, ...lines] : lines; }\n`;

  test.each([
    ['lines.length % 2 === 0', 'result === lines', 'result !== lines'],
    ['lines.length % 2 !== 0', 'result.length === 2 * lines.length', 'result.length === lines.length'],
    ['lines.length % 2 !== 0', 'result !== lines', 'lines === result'],
  ])('if %s, then %s', async (when, right, wrong) => {
    expect(await check(norm(`implies(${when}, ${right})`))).toMatchObject({ verified: ['norm'], messages: [] });
    expect(await check(norm(`implies(${when}, ${wrong})`))).toMatchObject({
      verified: [],
      messages: ['Postcondition failed'],
    });
  });

  test('gives that array in Node', async () => {
    const { path } = await check(
      norm('implies(lines.length % 2 === 0, result === lines)').replace(/: number\[\]/g, ''),
      'mjs',
    );
    const run = ((await import(path)) as { norm: (lines: number[]) => number[] }).norm;
    for (const lines of [[], [1, 2]]) expect(run(lines)).toBe(lines);
    expect(run([3])).toEqual([3, 3]);
  });

  test('two parameters can be one array', async () => {
    const f = (ensures: string) =>
      `/** @ensures ${ensures} */\nexport function f(xs: number[], ys: number[]): number[] { return xs; }`;
    for (const wrong of ['result === ys', 'result !== ys'])
      expect(await check(f(wrong))).toMatchObject({ verified: [], messages: ['Postcondition failed'] });
  });

  // After such a write, xs is no longer what it was if the function returned it.
  test.each([
    ['const xs = [1, 2]; const r = norm(xs); r[0] = 5; return xs[0]!;', 'can only read the array that norm returns'],
    ['const xs = [1, 2]; const r = norm(xs); r.push(5); return xs[0]!;', 'can only read the array that norm returns'],
    ['const xs = [1, 2]; norm(xs).push(5); return xs[0]!;', 'push is supported only on a local array'],
    [
      'const xs = [1, 2]; const r = norm(xs); xs[0] = 5; return r[0]!;',
      'A mutable local array cannot be passed to a function that returns an array',
    ],
    [
      'const xs = [1]; xs.push(2); const r = norm(xs); xs.push(3); return r.length;',
      'A mutable local array cannot be passed to a function that returns an array',
    ],
  ])('a caller cannot write to either: %s', async (body, message) => {
    const caller = `/** @ensures result === 1 */\nexport function f(): number { ${body} }`;
    const { verified, messages } = await check(norm('true') + caller);
    expect(verified).toEqual(['norm']);
    expect(messages).toEqual([expect.stringContaining(message)]);
  });

  test('a caller can read both', async () => {
    const caller = (then: string) => `/** @ensures result === ${then} */
export function f(xs: number[]): number { const r = norm(xs); return r.length - xs.length; }`;
    const contract = 'implies(lines.length % 2 === 0, result.length === lines.length)';
    expect((await check(norm(contract) + caller('0 || xs.length % 2 !== 0'))).verified).toEqual(['norm', 'f']);
    expect((await check(norm(contract) + caller('0'))).verified).toEqual(['norm']);
  });
});

describe('the result type in an .vts file', () => {
  const code = (type: string, ensures: string) =>
    `export function f(xs: readonly int[]): ${type}\n  ensures short: result.length <= 100;\n  ensures ${ensures};\n{ return xs.slice(1, 9); }`;

  test.each(['int[]', 'readonly int[]', '(int)[]', 'Array<int>', 'ReadonlyArray<int>'])('%s', async (type) => {
    expect(await check(code(type, 'result.length <= xs.length'), 'vts')).toMatchObject({
      verified: ['f'],
      messages: [],
    });
    const { verified, messages } = await check(code(type, 'result.length === xs.length'), 'vts');
    expect(verified).toEqual([]);
    expect(messages).toEqual(['Postcondition failed']);
  });

  test.each([
    ['int[][]', 'Expected a function contract after an explicit return type'],
    ['Array<Array<int>>', 'Expected a function contract after an explicit return type'],
  ])('%s is rejected', async (type, message) => {
    const { verified, messages } = await check(code(type, 'true'), 'vts');
    expect(verified).toEqual([]);
    expect(messages).toEqual([expect.stringContaining(message)]);
  });
});

describe('an array of objects', () => {
  const cast = (value: string) => `return /** @type {Item[]} */ (${value});`;
  test.each([
    ['return xs.slice(1);', true],
    ['return xs.filter((x) => x.n > 1).slice(1);', true],
    ['return [];', true],
    ['return b ? xs.slice(1) : [];', true],
    ['const a = xs.slice(1); return a;', true],
    ['const a = b ? xs.slice(1) : xs.filter((x) => x.n > 1); return a;', true],
    ['return g(xs);', true],
    ['const a = g(xs); return a;', true],
    [cast('xs'), false],
    [cast('same(xs)'), false],
    [`const a = same(xs); ${cast('a')}`, false],
    [`const a = b ? xs.slice(1) : xs; ${cast('a')}`, false],
    [`return b ? xs.slice(1) : /** @type {Item[]} */ (xs);`, false],
    [`{ const a = xs.slice(1); if (b) return a; } const a = same(xs); ${cast('a')}`, false],
  ])('is new: %s', async (body, made) => {
    const fn = (name: string, type: string, code: string) =>
      `/** @param {readonly Item[]} xs\n * @param {boolean} [b]\n * @returns {${type}}\n * @ensures true */\nexport function ${name}(xs, b) { ${code} }\n`;
    const { verified, messages } = await check(
      `/** @typedef {{ readonly n: number }} Item */\n${fn('f', 'Item[]', body)}${fn('g', 'Item[]', 'return xs.slice();')}${fn('same', 'readonly Item[]', 'return xs;')}`,
      'js',
      true,
    );
    expect(messages).toEqual(made ? [] : [expect.stringContaining('f may not have made this array')]);
    expect(verified.sort()).toEqual(made ? ['f', 'g', 'same'] : ['g', 'same']);
  });
});

describe('a caller of a function with the result T[]', () => {
  const user = (body: string, ensures = 'true') =>
    check(`${tail}/** @ensures ${ensures} */\nexport function f(xs: readonly number[]): number { ${body} }`);

  test('reads the result, which says nothing about the argument', async () => {
    const twice = 'const a = tail(xs); const b = tail(xs); return a.length + b.length;';
    expect((await user(twice, 'result <= 2 * xs.length')).verified).toEqual(['tail', 'f']);
    expect((await user('const a = tail(xs); return a.length;', 'result === xs.length')).messages).toEqual([
      expect.stringContaining('Postcondition failed'),
    ]);
  });

  test.each([
    ['const r = tail(xs); const alias = r; r.push(1); return alias.length;', 'A mutable local array cannot be aliased'],
    [
      'const r = tail(xs); const q = r; q.push(1); return r.length;',
      'Only an array literal or a copy such as xs.slice()',
    ],
    ['const r = tail(xs); r.reverse(); return r.length;', 'Unsupported array method reverse'],
    ['const r = tail(xs); r.length = r.length + 1; return r.length;', 'Array length must stay between zero'],
    ['tail(xs).push(1); return 0;', 'push is supported only on a local array'],
    ['tail(xs)[0] = 1; return 0;', 'Index assignment is supported only on a local array'],
    ['const a = [1]; const r = tail(a); a.push(2); return r.length;', 'cannot be passed to a function that returns'],
  ])('rejects unsupported mutations and aliases: %s', async (body, message) => {
    const { verified, messages } = await user(body);
    expect(verified).toEqual(['tail']);
    expect(messages).toEqual([expect.stringContaining(message)]);
  });

  test('cannot store it in a field', async () => {
    const { verified, messages } = await check(
      `/** @param {readonly number[]} xs\n * @returns {number[]}\n * @ensures true */\nexport function copy(xs) { return xs.slice(); }
export class Q {\n  constructor() {\n    /** @type {Array<number>} */\n    this.a = [];\n  }\n  /** @param {readonly number[]} xs\n   * @ensures true */\n  set(xs) { this.a = copy(xs); }\n}\n`,
      'js',
    );
    expect(verified).not.toContain('Q.set');
    expect(messages).toEqual([expect.stringContaining('Expected [] as the new value of an array field')]);
  });
});

test('the caller can change the new array a checked JavaScript function returns', async () => {
  const source = `/**
 * @param {readonly number[]} xs
 * @returns {number[]}
 * @ensures result.length === xs.length
 */
function copy(xs) { return xs.slice(); }
/**
 * @param {readonly number[]} list
 * @param {number} x
 * @returns {number[]}
 * @requires list.length > 0
 * @ensures result.length === list.length
 */
export function setFirst(list, x) {
  const result = copy(list);
  result[0] = x;
  return result;
}`;
  const { messages, verified, path } = await check(source, 'mjs');
  expect(messages).toEqual([]);
  expect(verified).toContain('setFirst');
  const { setFirst } = (await import(path)) as { setFirst: (xs: number[], x: number) => number[] };
  const xs = [1, 2];
  expect(setFirst(xs, 3)).toEqual([3, 2]);
  expect(xs).toEqual([1, 2]);
});

test('a push changes the length of only the fresh result', async () => {
  const property = 'result === xs.length + 1';
  await expectProofPair({
    source: `/** @ensures result.length === xs.length */
      function copy<T>(xs: readonly T[]): T[] { return xs.slice(); }
      /** @requires xs.length === 2
       * @ensures target: ${property} */
      export function subject(xs: readonly number[]): number {
        const r = copy(xs);
        r.push(1);
        return r.length;
      }`,
    property,
    replacement: 'result === xs.length',
    witness: { 'xs.length': '2' },
  });
});

test('an indexed write updates only the fresh result', async () => {
  const property = 'result[0] === 7 && xs[0] === 1';
  await expectProofPair({
    source: `/** @ensures result.length === xs.length */
      function copy(xs: readonly number[]): number[] { return xs.slice(); }
      /** @requires xs.length === 1 && xs[0] === 1
       * @ensures target: ${property} */
      export function subject(xs: readonly number[]): number[] {
        const r = copy(xs);
        r[0] = 7;
        return r;
      }`,
    property,
    replacement: 'result[0] === 1',
    witness: { 'xs.length': '1' },
  });
});

const swap = `/** @ensures target: result.length === values.length */
export function subject<T>(values: readonly T[]): T[] {
  const result = values.slice();
  if (result.length > 1) [result[0], result[1]] = [result[1], result[0]];
  return result;
}`;

test('a swap in a local copy preserves the length for any element type', async () => {
  await expectProofPair({
    source: swap,
    property: 'result.length === values.length',
    replacement: 'result.length !== values.length',
    witness: { 'values.length': expect.any(String) },
  });
});

test('both array elements are read before either store', async () => {
  const property = 'result[0] === 2n && result[1] === 1n';
  await expectProofPair({
    source: swap
      .replace('<T>', '')
      .replaceAll('T[]', 'bigint[]')
      .replace(
        '/** @ensures target: result.length === values.length',
        '/** @requires values.length === 2 && values[0] === 1n && values[1] === 2n\n * @ensures target: ' + property,
      ),
    property,
    replacement: 'result[1] === 2n',
    witness: { 'values.length': '2' },
  });
});

test('the first read of a swap must be in bounds', async () => {
  expect((await check(swap.replace('> 1', '> 0'))).messages[0]).toMatch(/bounds/);
});

test('a swap cannot write through an alias of an input', async () => {
  const alias = swap.replace('values: readonly T[]', 'values: T[]').replace('values.slice()', 'values');
  expect((await check(alias)).verified).not.toContain('subject');
});
