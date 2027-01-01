import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { afterAll, expect, test } from 'vitest';
import { compile, verify } from '../packages/core/src/verify.js';

const root = mkdtempSync(join(tmpdir(), 'verifyscript-pairs-'));
// `zod` resolves only from the repository.
const folder = resolve(mkdtempSync('pairs-'));
afterAll(() => [root, folder].forEach((path) => rmSync(path, { recursive: true, force: true })));
let count = 0;
function save(source: string, extension = '.ts') {
  const file = join(root, `m${count++}${extension}`);
  writeFileSync(file, source);
  return file;
}

const callees = `type R = readonly [number, number];
type M = [min: number, max: number];
type Box<T> = { readonly rows: readonly T[] };
type O = { readonly tags?: readonly string[] };
type D = readonly [number | null, 'auto' | 'dataMin', string | number];
/** @ensures Object.is(result[0], r[1]) && Object.is(result[1], r[0]) */
export function swap(r: R): R { return [r[1], r[0]]; }
/** @ensures r === null ? result === null : result !== null && Object.is(result[0], r[1]) && Object.is(result[1], r[0]) */
export function flip(r: R | null): R | null { return r ? [r[1], r[0]] : null; }
/** @requires r[0] <= r[1] */
export function ordered(r: R): number { return 0; }
/** @ensures result === xs.length */
export function sizeOf(xs: readonly number[]): number { return xs.length; }
export function size(o: { readonly length?: number }): number { return 0; }
/** @ensures Object.is(result[0], r[0]) && Object.is(result[1], r[1]) */
export function same(r: M): M { return r; }
`;
const source = (param: string, result: string, body: string, post: string) =>
  `${callees}/** @ensures ${post} */\nexport function f(${param}): ${result} { ${body} }`;
const one = async (param: string, result: string, body: string, post = 'true') => {
  const { verified, diagnostics } = await verify([save(source(param, result, body, post))]);
  return { ok: verified.includes('f'), messages: diagnostics.map((d) => d.message) };
};
const numbers = [0, -0, 1, -2.5, NaN, Infinity];
const pairs = numbers.flatMap((a) => numbers.map((b) => [a, b]));
const lists = [[], ...pairs.map((r) => [r]), pairs.slice(0, 3), [pairs[7], pairs[7]]];
/** Values for a parameter with this type. */
const samples: Record<string, unknown[]> = {
  'r: R': pairs,
  'r: M': pairs,
  'r?: R': [undefined, ...pairs],
  'r?: R | null': [undefined, null, ...pairs],
  'r: R | null': [null, ...pairs],
  'r: R | undefined': [undefined, ...pairs],
  'x: number': numbers,
  'y: string': ['', 'a'],
  'b: boolean': [true, false],
  'xs: readonly number[]': [[], [1, 2], [NaN]],
  'd: D': [null, 3].flatMap((a) => ['a', 7].map((b) => [a, 'auto', b])),
  'o: O': [{}, { tags: [] }, { tags: ['a', 'b'] }],
  'os: readonly O[]': [[], [{}], [{ tags: ['a'] }, {}], [{ tags: [] }]],
  'p: { readonly r: R }': pairs.map((r) => ({ r })),
  'o: { r?: R }': [{}, ...pairs.map((r) => ({ r }))],
  'p: { readonly q: { readonly r: R } }': pairs.map((r) => ({ q: { r } })),
  'o: { rs: readonly R[] }': lists.map((rs) => ({ rs })),
  'os: readonly { r?: R }[]': [[], [{}], ...pairs.map((r) => [{ r }, {}])],
  'rs: readonly R[]': lists,
  'os: readonly { r: R }[]': lists.map((rs) => rs.map((r) => ({ r }))),
  '': [undefined],
};

test.each([
  [
    'r: R | undefined',
    'boolean',
    'if (r == null) return false; const [start, end] = r; return start > end;',
    'r === undefined ? !result : result === (r[0] > r[1])',
  ],
  ['r: R', 'boolean', 'const [a, b] = r; return a > b;', 'result === (r[0] > r[1])'],
  ['r: R', 'number', 'const [, b] = r; return b;', 'Object.is(result, r[1])'],
  ['r: M', 'number', 'const s = r; return s[1];', 'Object.is(result, r[1])'],
  ['r: M', 'number', "return r['1'];", 'Object.is(result, r[1])'],
  ['r: M', 'number', 'return r.length;', 'result === 2'],
  ['r: R', 'R', 'return r;', 'Object.is(result[0], r[0])'],
  ['x: number, y: string', '[number, string]', 'return [x, y];', 'Object.is(result[0], x) && result[1] === y'],
  ['b: boolean', 'readonly [bigint, bigint]', 'return b ? [2n, 1n] : [1n, 2n];', 'result[0] === (b ? 2n : 1n)'],
  ['x: number', 'M', 'const d: M = [x, 1]; return d;', 'Object.is(result[0], x) && result[1] === 1'],
  ['r: R', 'number', 'const s = swap(r); return s[0];', 'Object.is(result, r[1])'],
  ['r: R', 'number', 'const [a] = swap(r); return a;', 'Object.is(result, r[1])'],
  ['', 'number', 'const s = swap([1, 2]); return s[0];', 'result === 2'],
  ['r: R | null', 'number', 'return r?.[0] ?? -1;', 'Object.is(result, r === null ? -1 : r[0])'],
  ['r?: R', 'number', 'if (!r) return 0; const [a] = r; return a;', 'r !== undefined || result === 0'],
  ['r?: R | null', 'number', 'return r ? r.length : 0;', 'result === (r == null ? 0 : 2)'],
  ['r: R', 'number', 'return r?.length;', 'result === 2'],
  ['r: R | null', 'number', 'return r?.length ?? -1;', 'result === (r === null ? -1 : 2)'],
  ['r?: R | null', 'number | undefined', 'return r?.length;', 'result === (r == null ? undefined : 2)'],
  ['r: R | undefined', 'boolean', 'return r?.length === 2;', 'r?.length === 2 ? result : !result'],
  ['r: R | null', 'number', 'if (r?.length) return r[0]; return 0;', 'r !== null || result === 0'],
  ['r: R | null', 'number', 'const a = r ? r[0] : 1; return a;', 'Object.is(result, r === null ? 1 : r[0])'],
  ['r: R | null', 'number', 'const s = flip(r); return s === null ? -1 : s[0];', 'r !== null || result === -1'],
  ['r: R | null', 'R', 'return r ?? [0, 0];', 'r !== null || result[0] === 0'],
  [
    'r: R | undefined',
    'R | undefined',
    'if (!r) return undefined; return [r[1], r[0]];',
    'result === undefined || r !== undefined',
  ],
  ['r: R', 'number', 'const g = (): number => r[0]; return g();', 'Object.is(result, r[0])'],
  ['xs: readonly number[], r: R', 'boolean', 'return xs.every((x) => x >= r[0]);', 'xs.length > 0 || result'],
  // Beside an array in an object.
  [
    'o: O, r: R | null',
    'number',
    'return (o.tags?.length ?? 0) + (r?.length ?? 0);',
    'result === (o.tags === undefined ? 0 : o.tags.length) + (r === null ? 0 : 2)',
  ],
  [
    'os: readonly O[], r: R',
    'number',
    'return os[0]?.tags?.length ?? r.length;',
    'os.length > 0 && os[0].tags !== undefined ? result === os[0].tags.length : result === 2',
  ],
  [
    'os: readonly O[], r?: R',
    'boolean',
    'return os.some((o) => o.tags?.length === r?.length);',
    'os.length > 0 || !result',
  ],
  [
    'o: O, r: R',
    'R',
    'return o.tags?.length ? [r[1], r[0]] : r;',
    'o.tags !== undefined || Object.is(result[0], r[0])',
  ],
  // In a field of an object and in an array.
  ['p: { readonly r: R }', 'number', 'return p.r[0];', 'Object.is(result, p.r[0])'],
  ['p: { readonly r: R }', 'number', 'const [, b] = p.r; return b;', 'Object.is(result, p.r[1])'],
  ['p: { readonly r: R }', 'number', 'return p.r.length;', 'result === 2'],
  ['p: { readonly r: R }', 'number', 'const s = swap(p.r); return s[0];', 'Object.is(result, p.r[1])'],
  ['o: { r?: R }', 'number', 'return o.r?.length ?? 0;', 'result === (o.r === undefined ? 0 : 2)'],
  ['p: { readonly q: { readonly r: R } }', 'number', 'return p.q.r[1];', 'Object.is(result, p.q.r[1])'],
  [
    'o: { rs: readonly R[] }',
    'number',
    'return o.rs.length > 0 ? o.rs[0]![1] : 0;',
    'o.rs.length > 0 ? Object.is(result, o.rs[0][1]) : result === 0',
  ],
  [
    'os: readonly { r?: R }[]',
    'number',
    'return os[0]?.r?.length ?? 0;',
    'result === (os.length > 0 && os[0].r !== undefined ? 2 : 0)',
  ],
  [
    'os: readonly { r: R }[]',
    'boolean',
    'return os.some((o) => o.r[0] > 1);',
    'os.length > 0 && os[0].r[0] > 1 ? result : os.length > 0 || !result',
  ],
  ['rs: readonly R[]', 'boolean', 'return rs.some(([a, b]) => a > b);', 'rs.length > 0 || !result'],
  ['d: D', 'boolean', 'return d[0] === null;', 'result === (d[0] === null)'],
  ['d: D', 'number', "return typeof d[2] === 'number' ? 1 : 2;", "result === (typeof d[2] === 'number' ? 1 : 2)"],
])('f(%s): %s { %s }', async (param, result, body, post) => {
  // Node gives what the postcondition says.
  const file = save(
    `${source(param, result, body, post)}\nexport const holds = (result: ${result}, ${param}): boolean => ${post};`,
  );
  const { f, holds } = await import(file);
  const inputs = param
    .split(', ')
    .reduce<unknown[][]>((all, p) => all.flatMap((given) => samples[p]!.map((value) => [...given, value])), [[]]);
  for (const input of inputs) expect(holds(f(...input), ...input)).toBe(true);
  expect(await one(param, result, body, post)).toEqual({ ok: true, messages: [] });
  expect(await one(param, result, body, `!(${post})`)).toEqual({ ok: false, messages: ['Postcondition failed'] });
});

const uses = 'An array with a fixed length supports only a read by a literal index';
test.each([
  // Null and undefined.
  ['r: R | null', 'number', 'return r!.length;', 'r can be null'],
  ['r?: R', 'number', 'const [a] = r!; return a;', 'r can be undefined'],
  ['r?: R', 'number', 'return r![0];', 'r can be undefined'],
  ['r: R | null', 'number', 'return swap(r!)[0];', 'r'],
  ['d: D', 'number', 'return d[0]!;', 'd[0] can be null'],
  ['r: R | null', 'number', 'return r?.length!;', 'can be'],
  ['r: R | null', 'number', 'const [a] = r ?? [1, 2]; return a;', 'as in const a = p ? p[0] : 1'],
  ['r: R | null', 'number', 'const [a] = (r || [1, 2]); return a;', 'as in const a = p ? p[0] : 1'],
  ['r: R | null', 'number', 'const [a] = r ? r : [1, 2]; return a;', 'as in const a = p ? p[0] : 1'],
  // Contracts of other functions.
  ['', 'number', 'return ordered([2, 1]);', 'Precondition failed calling ordered'],
  ['r: R', 'number', 'return ordered(r);', 'Precondition failed calling ordered'],
  // Changes, also by another name.
  ['r: M', 'number', 'r[0] = 1; (r as unknown as number[])[0] = 2; return r[0];', 'may be aliased'],
  ['r: M', 'number', 'r[0] = 1; (r as unknown as number[]).push(2); return r.length;', 'may be aliased'],
  ['r: M', 'number', 'r[0] = 1; return sizeOf(r);', 'Unverified callee sizeOf'],
  ['r: R', 'number', 'r = [1, 2]; return r[0];', 'a checked function can only read it'],
  ['r: M', 'number', '[r[0], r[1] = 1] = [r[1], r[0]]; return r[0];', 'Write each field of the object separately'],
  ['r: M', 'number', '[r[0], r[1]] = [...r]; return r[0];', 'Write each field of the object separately'],
  ['r: M', 'number', '[r[0]] = [r[1], r[0]]; return r[0];', 'Write each field of the object separately'],
  ['r: M', 'number', 'r.sort(); return r[0];', 'whose behavior is unknown'],
  ['r: M', 'number', 'r.reverse(); return r[0];', 'whose behavior is unknown'],
  ['r: R', 'number', '(r as unknown as number[])[0] = 1; return r[0];', 'may be aliased'],
  ['r: R', 'number', '(r as unknown as number[]).push(1); return r.length;', 'may be aliased'],
  ['r: R', 'number', 'const q = r as unknown as number[]; q.push(1); return r.length;', 'Only an array literal'],
  ['x: number', 'number', 'const d: M = [x, x]; const e = same(d); d[0] = 5; return e[0];', 'A mutable local array'],
  ['x: number', 'M', 'const d: M = [x, x]; try { return d; } finally { d[0] = 5; }', 'A mutable local array'],
  // The array as a whole.
  ['r: R, s: R', 'boolean', 'return r === s;', uses],
  ['r: R', 'string', 'return `${r}`;', uses],
  ['r: readonly [string, string]', 'string', "return r.join('-');", uses],
  ['r: R', 'boolean', 'return Array.isArray(r);', uses],
  ['r: R, i: 0 | 1', 'number', 'return r[i];', uses],
  ['r: R', 'number', 'const { length } = r; return length;', uses],
  ['r: R', 'number', 'const { 0: a } = r; return a;', uses],
  ['r: R', 'number', 'const [a, ...b] = r; return a;', uses],
  ['r: R', 'number', 'const [a = 1] = r; return a;', uses],
  ['r: R', 'R', 'return [...r];', 'Write each element'],
  ['r: R', 'number[]', 'return [...r];', 'Expected to spread'],
  ['r: R', 'number', 'return Math.max(...r);', 'Math.max spread requires a dense numeric array'],
  ['r: R', 'number', 'for (const x of r) return x; return 0;', 'for...of is only supported over'],
  ['r: R', 'number', 'return sizeOf(r);', 'Expected the name of a float64[] array'],
  ['r: R', 'number', 'return size(r);', 'needs a field length'],
  ['x: any', 'R', 'return [x, 1];', 'can have another type'],
  ['x: any', 'R', 'return x;', 'Expected a new array such as [a, b]'],
  ['x: number', 'readonly [number | undefined, number]', 'return [, x];', 'Arrays with holes'],
  // Other types.
  ['r: readonly [number, number?]', 'number', 'return r[0];', 'an optional or a rest element'],
  ['r: readonly [a: number, b?: number]', 'number', 'return r[0];', 'an optional or a rest element'],
  ['r: readonly [number, ...number[]]', 'number', 'return r[0];', 'an optional or a rest element'],
  ['r: readonly []', 'number', 'return r.length;', 'always empty'],
  ['r: readonly [R, R]', 'number', 'return r[0][0];', 'must be a number'],
  ['r: readonly [Date, Date]', 'number', 'return r[0].getTime();', 'Date'],
  ['o: Box<R>', 'number', 'return o.rows.length;', 'needs'],
  ['o: Box<number>, r: R', 'number', 'return o.rows[0]! + r.length;', 'out of bounds'],
  ['r: readonly [readonly number[], number]', 'number', 'return r[0].length;', 'must be a number'],
  ['r: readonly [O, number]', 'number', 'return r[0].tags?.length ?? 0;', 'must be a number'],
])('rejects f(%s): %s { %s }', async (param, result, body, message) => {
  const { ok, messages } = await one(param, result, body);
  expect(ok).toBe(false);
  expect(messages.join('\n')).toContain(message);
});

// A function that assigns to an element. `s` can be the same array as `r`.
const kept = 'Object.is(r[1], old(r[1]))';
const swapped = 'Object.is(r[0], old(r[1])) && Object.is(r[1], old(r[0]))';
test.each([
  ['r[0] = 1; return r[0];', `result === 1 && ${kept}`, true],
  ['r[0] = 1; return r[0];', 'Object.is(result, old(r[0]))', false],
  // NaN is not equal to itself.
  ['r[0] = 1; return r[0];', 'r[1] === old(r[1])', false],
  ['r[0] = -0; return r[0];', `Object.is(result, -0) && ${kept}`, true],
  ['r[0] = -0; return r[0];', 'Object.is(result, 0)', false],
  ['r[0] = NaN; return r[0];', `Number.isNaN(result) && ${kept}`, true],
  ['r[0] = NaN; return r[0];', 'result === r[0]', false],
  ['r[0]++; return r[0];', `Object.is(result, old(r[0]) + 1) && ${kept}`, true],
  ['r[0]++; return r[0];', 'result === old(r[0]) + 1', false],
  ['r[0]++; return r[0];', 'Object.is(result, old(r[0]))', false],
  // The element can be a fraction, or too large for the sum to differ.
  ['r[0]++; return r[0];', 'Number.isNaN(result) || Number.isInteger(result)', false],
  ['r[0]++; return r[0];', 'Number.isNaN(result) || result > old(r[0])', false],
  ['const q = r; q[0] = 1; return r[0];', `result === 1 && ${kept}`, true],
  ['const q = r; q[0] = 1; return r[0];', 'Object.is(result, old(r[0]))', false],
  ['const a = r[0]; r[0] = r[1]; r[1] = a; return 0;', swapped, true],
  ['r[0] = r[1]; r[1] = r[0]; return 0;', swapped, false],
  ['r[0] = r[1]; r[1] = r[0]; return 0;', 'Object.is(r[0], old(r[1])) && Object.is(r[1], old(r[1]))', true],
  ['[r[0], r[1]] = [r[1], r[0]]; return 0;', swapped, true],
  ['[r[0], r[1]] = [r[1], r[1]]; return 0;', swapped, false],
  ['[r[0], r[0]] = [1, 2]; return r[0];', `result === 2 && ${kept}`, true],
  ['[r[0], r[0]] = [1, 2]; return r[0];', 'result === 1', false],
  ['[r[0], s[0]] = [s[0], r[0]]; return 0;', 'Object.is(r[0], old(s[0])) && Object.is(s[0], old(r[0]))', true],
  ['[r[0], s[1]] = [s[1], r[0]]; return 0;', kept, false],
  ['r[0] = 1; return s[0];', 'r === s ? result === 1 : Object.is(result, old(s[0]))', true],
  ['r[0] = 1; return s[0];', 'Object.is(result, old(s[0]))', false],
  ['r[0]++; s[0]++; return r[0];', 'Object.is(result, r === s ? old(r[0]) + 1 + 1 : old(r[0]) + 1)', true],
  ['r[0]++; s[0]++; return r[0];', 'Object.is(result, old(r[0]) + 1)', false],
])('a write to an element: %s with %s', async (body, post, ok) => {
  const { ok: proved, messages } = await one('r: M, s: M', 'number', body, post);
  expect({ proved, messages }).toEqual({ proved: ok, messages: ok ? [] : ['Postcondition failed'] });
  // JavaScript has to agree.
  const claim = post.replaceAll(/old\((\w)\[(\d)\]\)/g, '$1Before[$2]');
  // oxlint-disable-next-line typescript/no-implied-eval -- the program of the test
  const run = new Function(
    'r',
    's',
    `const rBefore = [...r], sBefore = [...s];
    const result = (() => { ${body} })(); return ${claim};`,
  ) as (r: number[], s: number[]) => boolean;
  const values = [NaN, -0, 0, 0.5, -1, 3, 1e300, Infinity];
  const answers = values.flatMap((x) =>
    values.flatMap((y) => {
      const shared = [x, y];
      return [run([x, y], [y, x]), run(shared, shared)];
    }),
  );
  expect(answers.every(Boolean)).toBe(ok);
});
// An index that is not a literal, in a function that writes.
test.each([
  ['r[i] = 0; return r[i];', 'result === 0 && Object.is(r[1 - i], old(r[1 - i]))', true],
  ['r[i] = 0; return 0;', 'r[0] === 0', false],
  ['r[i] = 4; return 0;', 'Object.is(r[0], old(r[0])) || r[0] === 4', true],
  ['r[i] = 0; return 0;', 'Object.is(r[i], old(r[i]))', false],
  ['[r[i], r[1 - i]] = [r[1 - i], r[i]]; return 0;', 'Object.is(r[0], old(r[1])) && Object.is(r[1], old(r[0]))', true],
  ['r[i]++; return 0;', 'Object.is(r[i], old(r[i]) + 1)', true],
  ['r[i + 1] = 0; return 0;', 'true', false],
  ['r[0] = r[i + 1]; return 0;', 'true', false],
])('a write at a calculated index: %s with %s', async (body, post, ok) => {
  const code = (condition: string) => `/** @requires ${condition}
 * @ensures ${post} */
export function f(r: [number, number], i: number): number { ${body} }`;
  expect((await verify([save(code('i === 0 || i === 1'))])).verified).toEqual(ok ? ['f'] : []);
  // The index can be a fraction or outside the array.
  expect((await verify([save(code('i >= 0 && i <= 1'))])).verified).toEqual([]);
});

test('a write at a calculated index keeps the range of each element', async () => {
  const code = (value: string, type = 'uint8') => `import type { uint8 } from '@verifyscript/core';
/** @requires i === 0 || i === 1
 * @ensures r[i] === ${value} */
export function set(r: [uint8, ${type}], i: number): void { r[i] = ${value}; }`;
  const run = async (text: string) => {
    const { verified, diagnostics } = await verify([save(text)]);
    return { verified, messages: diagnostics.map((d) => d.message) };
  };
  expect(await run(code('255'))).toEqual({ verified: ['set'], messages: [] });
  expect((await run(code('256'))).verified).toEqual([]);
  expect((await run(code('256', 'number'))).verified).toEqual([]);
  expect((await run(code("''", 'string'))).verified).toEqual([]);
});

test('a write keeps the range of an element', async () => {
  const range = (contract: string) => `import type { uint8 } from '@verifyscript/core';
/** ${contract} */
export function next(r: [uint8, number]): void { r[0]++; }`;
  const failing = await verify([save(range('@ensures r[0] === old(r[0]) + 1'))]);
  expect(failing.verified).toEqual([]);
  expect(failing.diagnostics).toMatchObject([
    { message: 'Type invariant failed: uint8', counterexample: { 'r.0': '255' } },
  ]);
  const bounded = range('@requires r[0] < 255\n * @ensures r[0] === old(r[0]) + 1 && Object.is(r[1], old(r[1]))');
  expect(await verify([save(bounded)])).toEqual({ verified: ['next'], diagnostics: [] });
});

test('a contract cannot read past the end of a pair', async () => {
  const { messages } = await one('r: R', 'number', 'return r[0];', 'result === r[2]');
  expect(messages.join()).toContain("has no element at index '2'");
});

test('the elements of a numeric type', async () => {
  const run = async (body: string) => {
    const { verified, diagnostics } = await verify([
      save(`import type { uint8 } from '@verifyscript/core';
/** @ensures result[0] <= 255 */
export function f(r: readonly [uint8, uint8], x: number): readonly [uint8, uint8] { return ${body}; }`),
    ]);
    return { verified, messages: diagnostics.map((d) => d.message) };
  };
  expect(await run('[r[1], r[0]]')).toEqual({ verified: ['f'], messages: [] });
  expect((await run('[r[1], x]')).verified).toEqual([]);
});

test('JSDoc types', async () => {
  const run = async (post: string) =>
    verify([
      save(
        `/** @param {readonly [number, string]} r
 * @returns {[string, number]}
 * @ensures ${post} */
export function f(r) { return [r[1], r[0]]; }`,
        '.js',
      ),
    ]);
  expect(await run('result[0] === r[1]')).toMatchObject({ verified: ['f'], diagnostics: [] });
  expect((await run("result[0] === 'a'")).diagnostics).toMatchObject([{ message: 'Postcondition failed' }]);
});

// Calls with a value of another kind, and Zod schemas.
test.each([
  ['p: { readonly r: R }', 'return ordered(p.r);', 'Precondition failed calling ordered'],
  [
    'p: { readonly xs: readonly number[] }',
    'return ordered(p.xs as unknown as R);',
    'Expected a new array such as [a, b]',
  ],
  ['s: z.infer<typeof Pair>', 'return s[0];', 'z.tuple is unsupported in a schema'],
  ['s: z.infer<typeof Held>', 'return s.r[0];', 'z.tuple is unsupported in a schema'],
  ['s: unknown', 'const r = Pair.parse(s); return r[0];', 'z.tuple is unsupported in a schema'],
  ['s: unknown', 'const { r } = Held.parse(s); return r[0];', 'z.tuple is unsupported in a schema'],
  [
    's: unknown',
    'const r = Pair.safeParse(s); return r.success ? r.data[0] : 0;',
    'z.tuple is unsupported in a schema',
  ],
])('rejects f(%s) { %s }', async (param, body, message) => {
  const zod = /Pair|Held/.test(param + body)
    ? `import { z } from 'zod';
const Pair = z.tuple([z.number(), z.number()]);
const Held = z.object({ r: Pair });
`
    : '';
  const file = join(folder, `z${count++}.ts`);
  writeFileSync(file, `${zod}${callees}/** @ensures true */\nexport function f(${param}): number { ${body} }`);
  const { verified, diagnostics } = await verify([file]);
  expect(verified).not.toContain('f');
  expect(diagnostics.map((d) => d.message).join('\n')).toContain(message);
});

// A cast can give a value the type of an array with another length.
test.each([
  ['readonly [number, number, number]', 'x', 'needs the length that its type has here'],
  ['number', '[1, 2, x]', 'Expected a new array such as [a, b]'],
  ['readonly number[]', 'x', 'does not declare 0 as a plain field'],
  ['ReadonlySet<number>', 'x', 'Expected a new array such as [a, b]'],
  ['{ x: number }', 'x', 'needs the length that its type has here'],
])('rejects a cast of %s in size(%s)', async (type, value, message) => {
  const { verified, diagnostics } = await verify([
    save(
      `/** @param {readonly [number, number]} r
 * @returns {number}
 * @ensures result === 2 */
export function size(r) { return r.length; }
/** @param {${type}} x
 * @returns {number}
 * @ensures true */
export function f(x) { return size(/** @type {readonly [number, number]} */ (/** @type {unknown} */ (${value}))); }`,
      '.js',
    ),
  ]);
  expect(verified).toEqual(['size']);
  expect(diagnostics.map((d) => d.message).join('\n')).toContain(message);
});

// Other code can change the elements while the function waits.
test.each([
  ['r: R', 'const a = r[0]; await null; return a;', 'Object.is(result, old(r[0]))', true],
  ['r: R', 'await null; return r[0];', 'Object.is(result, old(r[0]))', false],
  ['r: R', 'const s = r; await null; return s[0];', 'true', false],
  ['r: R', 'const [a] = r; await null; return a;', 'Object.is(result, old(r[0]))', false],
  ['r: R', 'await null; const [a] = r; return a;', 'Object.is(result, old(r[0]))', false],
  ['r: M', 'await null; return r[0];', 'Object.is(result, old(r[0]))', false],
  ['r: R', 'await null; return r.length;', 'result === 2', true],
  ['r: R | null', 'if (!r) return 0; await null; return r[0];', 'r === null || Object.is(result, old(r![0]))', false],
  ['r: R | null', 'await null; return r?.length ?? 0;', 'result === old(r === null ? 0 : 2)', true],
  ['r: R', 'await null; return swap(r).length;', 'result === 2', false],
  ['r: R | null', 'await null; return r === null ? 0 : 1;', 'result === old(r === null ? 0 : 1)', true],
])('async f(%s) { %s } with %s', async (param, body, post, ok) => {
  const { verified } = await verify([
    save(`${callees}/** @ensures ${post} */\nexport async function f(${param}): Promise<number> { ${body} }`),
  ]);
  expect(verified.includes('f')).toBe(ok);
});

test('a counterexample shows the elements by their index', async () => {
  const { diagnostics } = await verify([
    save(`/** @ensures result[0] === 'a' */
export function f(r: readonly [string, boolean]): [string, boolean] { return ['b', true]; }`),
  ]);
  expect(diagnostics.map((d) => Object.keys(d.counterexample!))).toEqual([
    ['r[0]', 'r[1]', '$result[0]', '$result[1]', '$result'],
  ]);
});

test('checked exports refuse a pair', async () => {
  const { diagnostics } = await compile([save(`${callees}`)], { checkedExports: true });
  expect(diagnostics.map((d) => d.message)).toContain(
    'Checked exports cannot check an array with a fixed length. Pass and return its elements by name',
  );
});

test('--isolated reads and returns pairs', async () => {
  const own = (result: string, value: string) => `/** @param {readonly [number, number] | null} r
 * @returns {${result}}
 * @ensures ${result === 'number' ? 'result === (r === null ? 0 : 2)' : 'true'} */
export function f(r) { return ${value}; }`;
  const run = (text: string) => verify([save(text, '.js')], { isolated: true });
  expect(await run(own('number', 'r?.length ?? 0'))).toMatchObject({ verified: ['f'], diagnostics: [] });
  expect(await run(own('[number, number]', '[1, 2]'))).toMatchObject({ verified: ['f'], diagnostics: [] });
});

const boxes = `type Flat = readonly [number, number, number, number];
type Box = readonly [number, number, number, number] | readonly [number, number, number, number, number, number];
type Tag = readonly ['a', number] | readonly ['b', string, number];
/** @ensures Object.is(result, b.length === 6 ? b[4] : b[2]) */
export function east(b: Box): number { return b.length === 6 ? b[4] : b[2]; }
/** @ensures Object.is(result, b[2]) */
export function right(b: Flat): number { return b[2]; }
/** @requires b.length === 6 */
export function six(b: Box): number { return 0; }
`;
// The length says which member of a union it is.
test.each([
  ['b: Box', 'return b.length;', 'result === 4 || result === 6', true],
  ['b: Box', 'return b.length;', 'result === 4', false],
  ['b: Box', 'return b[2] - b[0];', 'Object.is(result, b[2] - b[0])', true],
  ['b: Box', 'return b.length === 6 ? b[5] : NaN;', 'b.length === 4 || Object.is(result, b[5])', true],
  ['b: Box', 'return b.length === 6 ? b[5] : 0;', 'Object.is(result, b[3])', false],
  ['b: Box', 'return (b as readonly [number, number, number, number, number, number])[5];', 'true', false],
  [
    'b: Box',
    'if (b.length === 6) return 0; const [, , , d] = b; return d;',
    'result === 0 || Object.is(result, b[3])',
    true,
  ],
  ['b: Box', 'return b.length === 4 ? right(b) : b[2];', 'Object.is(result, b[2])', true],
  ['b: Box', 'return right(b as Flat);', 'true', false],
  ['b: Box', 'return east(b);', 'Object.is(result, b.length === 6 ? b[4] : b[2])', true],
  ['b: Flat', 'return east(b);', 'Object.is(result, b[2])', true],
  ['x: number', 'return east([1, 2, 3, 4, x, 6]);', 'Object.is(result, x)', true],
  ['x: number', 'return east([1, 2, x, 4]);', 'Object.is(result, x)', true],
  ['x: number', 'return east([1, 2, x, 4]);', 'result === 4', false],
  ['b: Box', 'return six(b);', 'true', false],
  ['b: Flat', 'return six(b);', 'true', false],
  ['b: Box', 'return b.length === 6 ? six(b) : 0;', 'true', true],
  ['b?: Box', 'return b ? b.length : 0;', 'result === (b === undefined ? 0 : b.length)', true],
  ['t: Tag', 'return t.length === 2 ? t[1] : t[2];', "t[0] !== 'a' || Object.is(result, t[1])", true],
  ['p: { readonly b: Box }', 'return p.b.length === 6 ? p.b[5] : 0;', 'p.b.length === 4 || result === p.b[5]', false],
  ['bs: readonly Box[]', 'const b = bs[0]!; return b.length;', 'result >= 4', false],
  ['bs: readonly Box[]', 'return bs.length > 0 ? bs[0]!.length : 4;', 'result >= 4', true],
])('f(%s) { %s } with %s', async (param, body, post, ok) => {
  const { verified, diagnostics } = await verify([
    save(`${boxes}/** @ensures ${post} */\nexport function f(${param}): number { ${body} }`),
  ]);
  expect({ ok: verified.includes('f'), messages: diagnostics.map((d) => d.message) }).toMatchObject({ ok });
});

// Without a declared result, TypeScript infers the arrays with a fixed length from `as const`.
test.each([
  [
    'x: number',
    'if (x < 0) return [0, 1] as const; return [x, 0] as const;',
    'result[1] === 0 || result[1] === 1',
    true,
  ],
  ['x: number', 'if (x < 0) return [0, 1] as const; return [x, 0] as const;', 'result[1] === 1', false],
  [
    'x: number',
    "return [x, 'a'] as const;",
    "Object.is(result[0], x) && result[1] === 'a' && result.length === 2",
    true,
  ],
  ['b: boolean', "return b ? ([b, 'a'] as const) : ([false, 'b'] as const);", 'result[0] === b', true],
  ['x: number | null', 'return [x, 1] as const;', 'Object.is(result[0], x)', true],
  ['x: number | null', 'return [x, 1] as const;', 'result[0] === 1', false],
  // Other results.
  ['x: number', 'return x < 0 ? ([x] as const) : ([x, 1] as const);', 'true', false],
  ['x: number', "return x < 0 ? ([x, 'a'] as const) : ([x, 1] as const);", 'true', false],
  ['x: number', 'return x < 0 ? undefined : ([x, 1] as const);', 'true', false],
  ['x: number', 'return [{ x }, 1] as const;', 'true', false],
])('an inferred result of f(%s) { %s } with %s', async (param, body, post, ok) => {
  const { verified, diagnostics } = await verify([
    save(`/** @ensures ${post} */\nexport function f(${param}) { ${body} }`),
  ]);
  expect({ ok: verified.includes('f'), messages: diagnostics.map((d) => d.message) }).toMatchObject({ ok });
});

test.each([
  ['b: [number, number] | [string, string]', 'return b.length;', 'needs another length in each member'],
  ['b: [number] | [number, number]', 'b[0] = 1; return 0;', ''],
  // The length of an array is not enumerable, so a spread does not copy it.
  ['b: [number] | [number, number]', 'const o = { min: 0, ...b }; return o.length;', 'Spread an object with declared'],
])('refuses f(%s) { %s }', async (param, body, message) => {
  const { verified, diagnostics } = await verify([
    save(`/** @ensures true */\nexport function f(${param}): number { ${body} }`),
  ]);
  expect(verified).toEqual([]);
  expect(diagnostics.map((d) => d.message).join('\n')).toContain(message);
});

test('a caller knows of an inferred result only what the contract says', async () => {
  const code = (post: string) => `/** @ensures Object.is(result[0], x) */
export function split(x: number) { return x < 0 ? ([x, 1] as const) : ([x, 0] as const); }
/** @ensures ${post} */
export function f(x: number): number { const [a, b] = split(x); return b; }
/** @ensures Object.is(result, x) */
export function g(x: number): number { const [a] = split(x); return a; }`;
  expect((await verify([save(code('result === 0 || result === 1'))])).verified).toEqual(['split', 'g']);
  expect((await verify([save(code('Object.is(result, split(x)[1]) || true'))])).verified).not.toContain('f');
});

test.each([';[i, text] = next(i)', 'if (i > 0) { ;[i, text] = next(i) }'])(
  'assign tuple results to locals with %s',
  async (store) => {
    const source = `/** @ensures result[1] === 'a' */
  export const next = (i: number): [number, string] => [i + 1, 'a']
  /** @requires start === 1
   * @ensures target: result === 'a' */
  export const read = (start: number): string => {
    let i: number = start
    let text: string = ''
    ${store}
    return text
  }`;
    expect(await verify([save(source)])).toEqual({ verified: ['next', 'read'], diagnostics: [] });
    const failure = await verify([save(source.replace("result === 'a'", "result === ''"))]);
    expect(failure.diagnostics).toMatchObject([
      { line: 4, clause: 'target', message: 'Postcondition failed', counterexample: { start: '1', $result: '"a"' } },
    ]);
  },
);

test('a nullable tuple call cannot be destructured unconditionally', async () => {
  const result = await one('r: R | null', 'number', 'let a = 0; let b = 0; [a,b] = flip(r)!; return b;');
  expect(result.ok).toBe(false);
});
