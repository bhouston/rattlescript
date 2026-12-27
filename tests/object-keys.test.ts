import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import ts from 'typescript';
import { afterAll, expect, test } from 'vitest';
import { compile, verify } from '../packages/core/src/verify.js';

// `Object.keys(o)` is an array of strings about which nothing else is known. Each refuted claim below would pass if the
// proof relied on the fields in the type of the object.
const dir = mkdtempSync(join(tmpdir(), 'rattlescript-object-keys-'));
afterAll(() => rmSync(dir, { recursive: true, force: true }));
let id = 0;
function save(source: string, extension = 'ts') {
  const file = join(dir, `m${id++}.${extension}`);
  writeFileSync(file, source);
  return file;
}
async function check(source: string, extension?: string) {
  const { verified, diagnostics } = await verify([save(source, extension)]);
  return { verified, messages: diagnostics.map((d) => d.message) };
}
const one = (param: string, result: string, body: string, post = 'true') =>
  check(`/** @ensures ${post} */\nexport function f${param}: ${result} { ${body} }`);

const count = (object = 'o') => `let n = 0; for (const k of Object.keys(${object})) n++; return n;`;
const point = '(o: { x: number; y: number })';
const dictionary = '(o: Record<string, number>)';

test.each([
  [point, 'number', count(), 'result >= 0', 'result >= 2'],
  [point, 'number', count(), 'result >= 0', 'result <= 2'],
  [dictionary, 'number', count(), 'result >= 0', 'result === 0'],
  ["(o: Record<'a' | 'b', number>)", 'number', count(), 'result >= 0', 'result === 2'],
  [point, 'boolean', 'return Object.keys(o).length === 0;', 'true', '!result'],
  [dictionary, 'string[]', 'return Object.keys(o);', 'result.length >= 0', 'result.length > 0'],
  [
    dictionary,
    'string[]',
    "return Object.keys(o).filter((k) => k !== 'a');",
    "result.every((k) => k !== 'a')",
    "result.every((k) => k !== 'b')",
  ],
  [
    point,
    'string',
    "for (const k of Object.keys(o)) if (k.length > 2) return k; return 'none';",
    'result.length > 2',
    "result === 'none'",
  ],
  [point, 'boolean', "const k = Object.keys(o); return k.length === 0 || k[0] === 'x';", 'true', 'result'],
  [point, 'boolean', 'const k = Object.keys(o); return k.length < 2 || k[0] !== k[1];', 'true', 'result'],
  ['(o: { x: number } | null)', 'number', `if (o === null) return -1; ${count()}`, 'result >= -1', 'result >= 0'],
  ['(o: { a: Record<string, string> })', 'number', count('o.a'), 'result >= 0', 'result > 0'],
  ['({ a }: { a: Record<string, string> })', 'number', count('a'), 'result >= 0', 'result > 0'],
  [
    '(o: readonly { x: number }[])',
    'number',
    `if (o.length === 0) return 0; ${count('o[0]')}`,
    'result >= 0',
    'result > 0',
  ],
  ['<T extends object>(o: T)', 'number', count(), 'result >= 0', 'result > 0'],
])('%s returns %s from %s', async (param, result, body, holds, wrong) => {
  expect(await one(param, result, body, holds)).toEqual({ verified: ['f'], messages: [] });
  const { verified, messages } = await one(param, result, body, wrong);
  expect(verified).toEqual([]);
  expect(messages).toEqual([expect.stringContaining('Postcondition failed')]);
});

test('two calls can see objects with different keys', async () => {
  const size =
    '/** @ensures result >= 0 */\nfunction size(o: { a: number }): number { return Object.keys(o).length; }\n';
  const same = (post: string) =>
    check(
      `${size}/** @requires p.a === q.a\n * @ensures ${post} */\nexport function f(p: { a: number }, q: { a: number }): boolean { return size(p) === size(q); }`,
    );
  expect((await same('true')).verified).toEqual(['size', 'f']);
  expect(await same('result')).toEqual({ verified: ['size'], messages: ['Postcondition failed'] });
});

const kind = 'Object.keys needs an object whose type lists its fields or has an index signature';
test.each([
  ['(o?: { x: number })', count('o!'), 'o can be undefined'],
  ['(o: { x: number } | null)', 'return Object.keys(o!).length;', 'o can be null'],
  ['(o: readonly { x: number }[])', count('o[0]'), 'Array index out of bounds'],
  [dictionary, 'return Object.keys(o)[0].length;', 'Array index out of bounds'],
  ['(o: readonly number[])', count(), kind],
  ['(o: string)', count(), kind],
  ['(o: any)', count(), kind],
  ['<T extends object>(o: T | null)', count('o!'), kind],
  [point, 'for (const k of Object.keys(o)) o.x = 1; return 1;', kind],
  [dictionary, 'let i = 0; while (i < Object.keys(o).length) i++; return i;', 'Give this array a name'],
  ['(o: { x: number }, xs: readonly number[])', 'return xs.findIndex((x) => x < Object.keys(o).length);', 'a callback'],
])('%s refuses %s', async (param, body, message) => {
  const { verified, messages } = await one(param, 'number', body);
  expect(verified).toEqual([]);
  expect(messages).toEqual([expect.stringContaining(message)]);
});

test('a contract and code that replaces Object.keys are refused', async () => {
  expect((await one(dictionary, 'number', 'return 1;', 'Object.keys(o).length >= 0')).messages).toEqual([
    expect.stringContaining('An array cannot get a name in a contract'),
  ]);
  const size =
    '/** @ensures result >= 0 */\nexport function f(o: { a: number }): number { return Object.keys(o).length; }';
  expect((await check(size)).verified).toEqual(['f']);
  expect((await check(`Object.keys = () => { throw 1; };\n${size}`)).verified).toEqual([]);
});

test('what is proved holds in Node for objects that have other keys than their type', async () => {
  const source = `
    export function count(o: { length: number }): number
      ensures result >= 0;
    { ${count()} }
    export function long(o: Record<string, number>): string
      ensures result.length > 1;
    { for (const k of Object.keys(o)) if (k.length > 1) return k; return 'none'; }
    export function others(o: { length: number }): string[]
      ensures result.every((k) => k !== 'length');
    { return Object.keys(o).filter((k) => k !== 'length'); }`;
  const { diagnostics, outputs } = await compile([save(source, 'rts')]);
  expect(diagnostics).toEqual([]);
  const {
    count: size,
    long,
    others,
  } = await import('data:text/javascript,' + encodeURIComponent(outputs![0]!.javascript));
  const inherits = Object.assign(Object.create({ inherited: 1 }), { length: 1 });
  const hidden = Object.defineProperty({ length: 1, [Symbol('s')]: 1 }, 'hidden', { value: 1 });
  // An array has no key `length`, and integer keys come first.
  const objects = [[7, 8, 9], { length: 1 }, { b: 1, length: 1, 10: 1, 2: 1 }, inherits, hidden, { length: undefined }];
  expect(objects.map((o) => size(o))).toEqual([3, 1, 4, 1, 1, 1]);
  expect(objects.map((o) => long(o))).toEqual(['none', 'length', '10', 'length', 'length', 'length']);
  expect(objects.map((o) => others(o))).toEqual([['0', '1', '2'], [], ['2', '10', 'b'], [], [], []]);
});

// `Object.values(o)`, `Object.entries(o)` and `o[key]` for a key of `Object.keys(o)` give values of the type of an index
// signature. Nothing is known about their order, their number or which key has which value. Node decides each claim: the
// true one holds for every object below, and the false one fails for the last object of its row.
const inherits = Object.assign(Object.create({ inherited: 1 }), { own: 2 });
const hidden = Object.defineProperty({ shown: 1, [Symbol('s')]: 2 }, 'hidden', { value: 3 });
const numbers: unknown[] = [
  { a: 1 },
  { b: 2, a: -1, 10: 5, 2: 0 },
  { '': 1 },
  inherits,
  hidden,
  JSON.parse('{"__proto__": 3, "constructor": 4}'),
  { a: 1, b: 1 },
  {
    get a() {
      return 1;
    },
  },
];
const run = (body: string, post: string, o: unknown): boolean =>
  // oxlint-disable-next-line typescript/no-implied-eval, typescript/no-unsafe-call -- the body is a constant of this file
  new Function('o', `const result = (() => { ${body} })(); return ${post};`)(o) as boolean;

const values = (then: string, after: string) => `for (const v of Object.values(o)) ${then} ${after}`;
const entries = (then: string, after: string) => `for (const [k, v] of Object.entries(o)) ${then} ${after}`;
const reads = (then: string, after: string) => `for (const k of Object.keys(o)) ${then} ${after}`;
const texts = '(o: Record<string, string>)';
test.each([
  [dictionary, 'number', values('if (v > 0) return v;', 'return 0;'), 'result >= 0', 'result > 0', [{}]],
  [dictionary, 'number', values('return v;', 'return 0;'), 'true', 'result >= 0', [{ a: -1 }]],
  [dictionary, 'number', values('return v;', 'return 0;'), 'true', 'result === result', [{ a: NaN }]],
  [dictionary, 'number', values('if (v === 0) return 1 / v;', 'return 1;'), 'true', 'result > 0', [{ a: -0 }]],
  [dictionary, 'number', 'return Object.values(o).length;', 'result >= 0', 'result > 0', [hidden, {}]],
  [dictionary, 'number', 'return Object.values(o).length;', 'result >= 0', 'result < 2', [{ a: 1, b: 1 }]],
  [dictionary, 'number[]', 'return Object.values(o);', 'result.length >= 0', 'result.length > 0', [{}]],
  // Keys that are whole numbers come first, whatever the order in which the object got them.
  [
    dictionary,
    'boolean',
    'const v = Object.values(o); return v.length < 2 || v[0] <= v[1];',
    'true',
    'result',
    [{ b: 1, 1: 2 }],
  ],
  // The value of a key that the function reads by name is one of the values, but the proof does not know which.
  [
    dictionary,
    'boolean',
    `const a = o.a; ${values('if (a !== undefined && v !== a) return false;', 'return true;')}`,
    'true',
    'result',
    [{ a: 1, b: 2 }],
  ],
  [
    dictionary,
    'string',
    entries('if (v > 0 && k.length > 0) return k;', "return 'none';"),
    'result.length > 0',
    "result === 'none'",
    [{ a: 1 }],
  ],
  [
    dictionary,
    'number',
    entries('if (!(v <= 0)) return v;', 'return 1;'),
    '!(result <= 0)',
    'result > 0',
    [{ a: NaN }],
  ],
  [dictionary, 'boolean', entries("if (k === 'a') return v > 0;", 'return true;'), 'true', 'result', [{ a: 0 }]],
  [dictionary, 'number', reads('if (o[k] > 0) return o[k];', 'return 0;'), 'result >= 0', 'result === 0', [{ a: 1 }]],
  [dictionary, 'boolean', reads('if (o[k] !== o[k]) return false;', 'return true;'), 'true', 'result', [{ a: NaN }]],
  [
    dictionary,
    'number',
    reads('{ const v = o[k]; if (v < 0) return v; }', 'return -1;'),
    'result < 0',
    'result === -1',
    [{ a: -2 }],
  ],
  [
    texts,
    'string',
    values('if (v.length > 2) return v;', "return 'none';"),
    'result.length > 2',
    "result === 'none'",
    [{ a: 'long' }],
  ],
  [
    '(o: Record<string, number | undefined>)',
    'number',
    values('return v === undefined ? 1 : 0;', 'return 0;'),
    'result >= 0',
    'result === 0',
    [{ a: undefined }],
  ],
  [
    '(o: Record<string, number> | null)',
    'number',
    `if (o === null) return -1; ${values('if (v > 0) return v;', 'return 0;')}`,
    'result >= -1',
    'result >= 0',
    [null],
  ],
  [
    '(o: Record<string, bigint>)',
    'bigint',
    values('if (v > 0n) return v;', 'return 0n;'),
    'result >= 0n',
    'result > 0n',
    [{}],
  ],
  [
    '<T extends Record<string, number>>(o: T)',
    'number',
    values('if (v > 0) return v;', 'return 0;'),
    'result >= 0',
    'result > 0',
    [{}],
  ],
] as const)('%s returns %s from %s', async (param, result, body, holds, wrong, others) => {
  expect(await one(param, result, body, holds)).toEqual({ verified: ['f'], messages: [] });
  const { verified, messages } = await one(param, result, body, wrong);
  expect(verified).toEqual([]);
  expect(messages).toEqual([expect.stringContaining('Postcondition failed')]);
  const fits = param === dictionary || param.startsWith('<T') ? numbers : [];
  for (const o of [...fits, ...others]) expect(run(body, holds, o)).toBe(true);
  expect(run(body, wrong, others.at(-1))).toBe(false);
});

const scalars = 'needs an object whose type is only an index signature with values of one scalar type';
test.each([
  [point, values('return v;', 'return 0;'), `Object.values ${scalars}`],
  [point, entries('return v;', 'return 0;'), `Object.entries ${scalars}`],
  ['(o: Record<string, number | string>)', 'return Object.values(o).length;', scalars],
  ["(o: Record<'a' | 'b', number>)", 'return Object.values(o).length;', scalars],
  ['(o: { [k: string]: number; total: number })', 'return Object.values(o).length;', scalars],
  ['(o: Record<string, { x: number }>)', 'return Object.values(o).length;', scalars],
  ['(o: Record<string, any>)', 'return Object.values(o).length;', scalars],
  ['(o: Record<string, null>)', 'return Object.values(o).length;', scalars],
  ['(o: Record<string, undefined>)', 'return Object.values(o).length;', scalars],
  ['(o: Record<string, void>)', 'return Object.values(o).length;', scalars],
  ['<T extends object>(o: T)', 'return Object.values(o).length;', scalars],
  ['(o: readonly number[])', 'return Object.values(o).length;', scalars],
  [dictionary, 'return Object.entries(o).length;', 'Object.entries is supported only in for (const [key, value] of'],
  [dictionary, 'let n = 0; for (const e of Object.entries(o)) n++; return n;', 'Expected for (const [key, value] of'],
  [
    dictionary,
    'let n = 0; for (const [, v] of Object.entries(o)) n++; return n;',
    'Expected for (const [key, value] of',
  ],
  [dictionary, 'return Object.values(o)[0];', 'Array index out of bounds'],
  ['(o: Record<string, number> | null)', 'return Object.values(o!).length;', 'o can be null'],
  [
    '(o: Record<string, number>, xs: readonly number[])',
    'return xs.findIndex((x) => x < Object.values(o).length);',
    'a callback',
  ],
  // A key of another object can be missing, or name a member that every object has.
  [
    '(o: Record<string, number>, p: Record<string, number>)',
    reads('return p[k];', 'return 0;'),
    'Read record fields by name',
  ],
  ['(o: Record<string, number>, k: string)', 'return o[k];', 'Read record fields by name'],
  [
    '(o: Record<string, number>, xs: readonly number[])',
    reads('return xs.findIndex((x) => x < o[k]);', 'return 0;'),
    'Read record fields by name',
  ],
  [point, reads("return o[k as 'x'];", 'return 0;'), 'Read record fields by name'],
  [dictionary, reads('o[k] = 1;', 'return 0;'), 'Object parameter o[k] is changed here'],
  [
    '(o: Record<string, number>, p: Record<string, number>)',
    reads('{ o = p; return o[k]; }', 'return 0;'),
    'changed here',
  ],
])('%s refuses %s', async (param, body, message) => {
  const { verified, messages } = await one(param, 'number', body);
  expect(verified).toEqual([]);
  expect(messages).toEqual([expect.stringContaining(message)]);
});

// TypeScript accepts `{ b: 'x', a: 1 }` for a parameter of type `{ a: number }`, and `byValue` gives 0 for it in Node.
test('a value of another type breaks what a function proves about the values', () => {
  expect(run(values('return v === v + 0 || v !== v ? 1 : 0;', 'return 1;'), 'result === 1', { b: 'x', a: 1 })).toBe(
    false,
  );
});
const readers = `
  /** @ensures result === 1 */
  function byValue(o: Record<string, number>): number { ${values('return v === v + 0 || v !== v ? 1 : 0;', 'return 1;')} }
  /** @ensures result === 1 */
  function byEntry(o: Record<string, number>): number { ${entries('return v === v + 0 || v !== v ? 1 : 0;', 'return 1;')} }
  /** @ensures result === 1 */
  function byKey(o: Record<string, number>): number { ${reads('return o[k] === o[k] + 0 || o[k] !== o[k] ? 1 : 0;', 'return 1;')} }
  /** @ensures result === 1 */
  function inside(o: { d: Record<string, number> }): number { return byValue(o.d); }
  /** @ensures result === 1 */
  function passes(o: Record<string, number>): number { return byValue(o); }
  /** @ensures result === 1 */
  function either(o: Record<string, number>, q: Record<string, number>, c: boolean): number { return byValue(c ? o : q); }
  /** @ensures result === 1 */
  function other(o: Record<string, number> | null, q: Record<string, number>): number { return byValue(o ?? q); }
  /** @ensures result === 0 || result === 1 */
  function named(o: Record<string, number>): number { return o.a === undefined ? 0 : 1; }
`;
const call = (param: string, value: string, post = 'result === 1') =>
  check(`${readers}/** @ensures ${post} */\nexport function first(${param}): number { return ${value}; }`);
const local = ['byValue', 'byEntry', 'byKey', 'inside', 'passes', 'either', 'other', 'named'];
test.each([
  ['p: { a: number }', 'byValue(p)'],
  ['p: { a: number }', 'byEntry(p)'],
  ['p: { a: number }', 'byKey(p)'],
  ['p: { a: number }', 'passes(p)'],
  ['p: { a: number }, q: Record<string, number>', 'either(p, q, true)'],
  ['p: { a: number }, q: Record<string, number>', 'other(p, q)'],
  ['p: { a: number }', 'inside({ d: p })'],
  ['p: { d: { a: number } }', 'inside(p)'],
  ['p: { a: number }, q: Record<string, number>, c: boolean', 'byValue(c ? p : q)'],
  ['p: readonly { a: number }[]', 'p.length > 0 ? byValue(p[0]) : 1'],
])('a call cannot pass %s as %s to a function that reads all the values', async (param, value) => {
  const { verified, messages } = await call(param, value);
  expect(verified).toEqual(local);
  expect(messages).toEqual([expect.stringContaining('The called function reads the values of all the keys')]);
});

// A call gives its result the type that it names, and an element of an array has the type that the array gives it.
// Neither is the type of the object that the caller holds.
const eachValue =
  'for (const d of o) for (const v of Object.values(d)) return v === v + 0 || v !== v ? 1 : 0; return 1;';
const generics = `
  /** @ensures true */
  function same<T>(x: T): T { return x; }
  /** @ensures result === 1 */
  function each<T extends Record<string, number>>(o: readonly T[]): number { ${eachValue} }
  /** @ensures result === 1 */
  function counted<T extends Record<string, number>>(o: readonly T[]): number {
    for (let i = 0; i < o.length; i++) { const d = o[i]; for (const v of Object.values(d)) return v === v + 0 || v !== v ? 1 : 0; }
    return 1;
  }
`;
const wrong = 'return v === v + 0 || v !== v ? 1 : 0;';
const widened = 'const o = same<Record<string, number>>(p);';
const narrow = 'const o: Record<string, number> = p;';
test.each([
  ['p: { a: number }', 'const o: Record<string, number> = same(p); return byValue(o);', 'The called function reads'],
  ['p: { a: number }', `${widened} ${values(wrong, 'return 1;')}`, `Object.values ${scalars}`],
  ['p: { a: number }', `${widened} ${entries(wrong, 'return 1;')}`, `Object.entries ${scalars}`],
  ['p: { a: number }', `${widened} ${reads('return o[k] > 0 ? 1 : 1;', 'return 1;')}`, 'Read record fields by name'],
  // A declared type is wider than that of the value too.
  ['p: { a: number }', 'const o: Record<string, number> = p; return byValue(o);', 'The called function reads'],
  ['p: { a: number }', `${narrow} ${values(wrong, 'return 1;')}`, `Object.values ${scalars}`],
  ['p: { a: number }', `${narrow} ${entries(wrong, 'return 1;')}`, `Object.entries ${scalars}`],
  ['p: { a: number }', `${narrow} ${reads('return o[k] > 0 ? 1 : 1;', 'return 1;')}`, 'Read record fields by name'],
  ['p: { d: { a: number } }', `const q: { d: Record<string, number> } = p; return inside(q);`, 'The called function'],
  ['p: readonly { a: number }[]', 'return each(p);', 'The called function reads the values of all the keys'],
  ['p: readonly { a: number }[]', 'return counted(p);', 'The called function reads the values of all the keys'],
])('%s cannot reach a read of all the values through %s', async (param, body, message) => {
  expect(run(eachValue, 'result === 1', [{ b: 'x', a: 1 }])).toBe(false);
  const { verified, messages } = await check(
    `${readers}${generics}/** @ensures result === 1 */\nexport function first(${param}): number { ${body} }`,
  );
  expect(verified).toEqual([...local, 'same', 'each', 'counted']);
  expect(messages).toEqual([expect.stringContaining(message)]);
});

// The names of the call decide that a function reads the values, not its text, which can hold a comment.
test.each(['for (const v of Object./* all */ values(o))', 'for (const [k, v] of Object /* all */ .entries(o))'])(
  'a call cannot pass { a: number } to a function with %s',
  async (head) => {
    const { verified, messages } = await check(`
      /** @ensures result === 1 */
      function reader(o: Record<string, number>): number { ${head} return v === v + 0 || v !== v ? 1 : 0; return 1; }
      /** @ensures result === 1 */
      export function first(p: { a: number }): number { return reader(p); }`);
    expect(verified).toEqual(['reader']);
    expect(messages).toEqual([expect.stringContaining('The called function reads the values of all the keys')]);
  },
);

test('a name with the declared type of its value can have its values read', async () => {
  const body = `const o: Record<string, number> = p; ${values('if (v > 0) return v;', 'return byValue(o) - 1;')}`;
  const { verified, messages } = await check(
    `${readers}/** @ensures result >= 0 */\nexport function first(p: Record<string, number>): number { ${body} }`,
  );
  expect({ verified, messages }).toEqual({ verified: [...local, 'first'], messages: [] });
});

// JavaScript declares a type and casts in a comment.
test.each([
  ['\n/** @type {Record<string, number>} */\nconst o = p;\n', 'Object.values(o)'],
  ['const o = /** @type {Record<string, number>} */ (p);', 'Object.values(o)'],
  ['', 'Object.values(/** @type {Record<string, number>} */ (p))'],
])('JavaScript cannot read the values of a { a: number } through %s %s', async (before, list) => {
  const source = (type: string) => `
    /**
     * @param {${type}} p
     * @returns {number}
     * @ensures result === 1
     */
    export function first(p) { ${before} for (const v of ${list}) ${wrong} return 1; }`;
  const { verified, messages } = await check(source('{ a: number }'), 'js');
  expect(verified).toEqual([]);
  expect(messages).toEqual([expect.stringContaining(`Object.values ${scalars}`)]);
  expect(await check(source('Record<string, number>'), 'js')).toEqual({ verified: ['first'], messages: [] });
});

// Other code runs while a function waits. The values that a loop over the keys reads are from before the loop.
test('a loop that waits cannot read o[key]', async () => {
  const source = (loop: string, read: string) => `
    /** @ensures result === true */
    export async function same(o: Record<string, number>, p: Promise<number>): Promise<boolean> {
      for (${loop}) { const before = ${read}; await p; if (!Object.is(${read}, before)) return false; }
      return true;
    }`;
  const keyed = source('const k of Object.keys(o)', 'o[k]');
  const { outputText } = ts.transpileModule(keyed, { compilerOptions: { target: ts.ScriptTarget.ES2022 } });
  const { same } = (await import(`data:text/javascript,${encodeURIComponent(outputText)}`)) as {
    same: (o: Record<string, number>, p: Promise<number>) => Promise<boolean>;
  };
  const o: Record<string, number> = { a: 1 };
  const result = same(o, Promise.resolve(0));
  o.a = 2;
  expect(await result).toBe(false);
  expect(await check(keyed)).toEqual({
    verified: [],
    messages: [expect.stringContaining('Other code can change o while this loop waits')],
  });
  expect(await check(source('const [k, v] of Object.entries(o)', 'v'))).toEqual({ verified: ['same'], messages: [] });
});

test.each([
  ['p: Record<string, number>', 'byValue(p) + byEntry(p) + byKey(p) + passes(p) - 3', undefined],
  ['p: { d: Record<string, number> }', 'inside(p) + byValue(p.d) + inside({ d: p.d }) - 2', undefined],
  ['x: number', 'byValue({ a: x, b: 2 }) + inside({ d: { a: x } }) - 1', undefined],
  ['p: { a: number }', 'named(p)', 'result >= 0'],
])('a call can pass %s as %s', async (param, value, post) => {
  expect(await call(param, value, post)).toEqual({ verified: [...local, 'first'], messages: [] });
});

test('checked exports refuse a function that reads all the values, also through a call', async () => {
  const source = `
    /** @ensures result >= 0 */
    function inner(o: Record<string, number>): number { ${values('if (v > 0) return v;', 'return 0;')} }
    /** @ensures result >= 0 */
    export function outer(o: Record<string, number>): number { return inner(o); }
    /** @ensures result >= 0 */
    export function keyed(o: Record<string, number>): number { ${reads('if (o[k] > 0) return o[k];', 'return 0;')} }
    /** @ensures result >= 0 */
    export function size(o: Record<string, number>): number { return Object.keys(o).length; }`;
  expect(await check(source)).toEqual({ verified: ['inner', 'outer', 'keyed', 'size'], messages: [] });
  const { diagnostics, outputs } = await compile([save(source)], { checkedExports: true });
  expect(diagnostics.map((d) => [d.line, d.message.slice(0, 68)])).toEqual([
    [5, 'Checked exports cannot check the values of all the keys of an object'],
    [7, 'Checked exports cannot check the values of all the keys of an object'],
  ]);
  expect(outputs).toEqual([]);
});

test('what is proved about the values holds in Node', async () => {
  const source = `
    export function positive(o: Record<string, number>): number
      ensures result >= 0;
    { ${values('if (v > 0) return v;', 'return 0;')} }
    export function named(o: Record<string, number>): string
      ensures result.length > 0;
    { ${entries('if (v > 0 && k.length > 0) return k;', "return 'none';")} }
    export function negative(o: Record<string, number>): number
      ensures result < 0;
    { ${reads('if (o[k] < 0) return o[k];', 'return -1;')} }`;
  const { diagnostics, outputs } = await compile([save(source, 'rts')]);
  expect(diagnostics).toEqual([]);
  const { positive, named, negative } = await import(
    'data:text/javascript,' + encodeURIComponent(outputs![0]!.javascript)
  );
  expect(numbers.map((o) => positive(o))).toEqual([1, 5, 1, 2, 1, 3, 1, 1]);
  expect(numbers.map((o) => named(o))).toEqual(['a', '10', 'none', 'own', 'shown', '__proto__', 'a', 'a']);
  expect(numbers.map((o) => negative(o))).toEqual([-1, -1, -1, -1, -1, -1, -1, -1]);
});
