import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, expect, test } from 'vitest';
import { compile, verify, verifyWithAssumptions } from '../packages/core/src/verify.js';

// `Object.keys(o)` is an array of strings about which nothing else is known. Each refuted claim below would pass if the
// proof relied on the fields in the type of the object.
const dir = mkdtempSync(join(tmpdir(), 'verifyscript-object-keys-'));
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
  // The quantified filter claim can exhaust the solver's budget before it finds a witness.
  const failure = body.includes('.filter(')
    ? expect.stringMatching(/^(?:Postcondition failed|Inconclusive solver result for unproved postcondition)/)
    : expect.stringContaining('Postcondition failed');
  expect(messages).toEqual([failure]);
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
  ['(o: readonly number[])', count(), 'no extra enumerable string keys'],
  ['(o: string)', count(), kind],
  ['(o: any)', count(), 'may not be an object'],
  ['<T extends object>(o: T | null)', count('o!'), kind],
  [point, 'for (const k of Object.keys(o)) o.x = 1; return 1;', kind],
  [dictionary, 'return Object.values(o).length;', 'Object.values is unsupported'],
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
  const { diagnostics, outputs } = await compile([save(source, 'vts')]);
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

test.each([point, dictionary])(
  'visits values and entries of %s without assuming the types of extra fields',
  async (param) => {
    for (const source of ['v of Object.values(o)', '[k, v] of Object.entries(o)']) {
      const count = `let n = 0; for (const ${source}) n++; return n;`;
      expect(await one(param, 'number', count, 'result >= 0')).toEqual({ verified: ['f'], messages: [] });
      const test = `for (const ${source}) if (typeof v !== 'number') return false; return true;`;
      expect((await one(param, 'boolean', test, 'result')).messages).toEqual(['Postcondition failed']);
    }
    const body = "for (const [k, v] of Object.entries(o)) if (k.length > 1) return k; return 'none';";
    expect(await one(param, 'string', body, 'result.length > 1')).toEqual({ verified: ['f'], messages: [] });
  },
);

test('values need a type check and extra enumerable fields can change the result in Node', async () => {
  const source = (guard: string, post: string) => `/** @ensures ${post} */
export function first(o: { x: number }): number {
  for (const [k, v] of Object.entries(o)) if (k === "extra" ${guard}) return v;
  return 0;
}`;
  const valid = source("&& typeof v === 'number' && v > 0", 'result >= 0');
  expect(await check(valid)).toEqual({ verified: ['first'], messages: [] });
  expect((await check(source('', 'result >= 0'))).verified).toEqual([]);
  const compiled = await compile([save(valid)], { checkedExports: true });
  expect(compiled.diagnostics.map((d) => d.message).join()).toContain('getters on extra fields');
  const wrong = source("&& typeof v === 'number' && v > 0", 'result === 0');
  expect((await check(wrong)).messages).toEqual(['Postcondition failed']);
  const { first } = await import(
    'data:text/javascript,' + encodeURIComponent(wrong.replace('o: { x: number }', 'o').replace('): number', ')'))
  );
  expect(first({ x: 0, extra: 3 })).toBe(3);
  expect(first({ x: 0, extra: 'str' })).toBe(0);
});

test('entries require a pair of simple names', async () => {
  const bad = await one(point, 'number', 'for (const entry of Object.entries(o)) {} return 1;');
  expect(bad.messages.join()).toContain('for (const [key, value]');
});

test('an array parameter can have a different key count even when dense', async () => {
  const xs = Object.assign(['a'], { extra: true });
  expect(Object.keys(xs)).toHaveLength(2);
  const source = `/** @param {readonly string[]} xs
   * @returns {int}
   * @ensures result === xs.length */
  export function count(xs) { return Object.keys(xs).length; }`;
  expect((await check(source, 'js')).messages).toEqual([expect.stringContaining('enumerable own property')]);
});

test.each(['var', 'let'])('stable %s array bindings keep the length of their source', async (keyword) => {
  const source = `/** @param {readonly string[]} a
   * @returns {int}
   * @ensures result === a.length */
  export function size(a) { ${keyword} keys = a.slice(); return keys.length; }`;
  expect(await check(source, 'js')).toEqual({ verified: ['size'], messages: [] });
  expect((await check(source.replace('a.length', 'a.length + 1'), 'js')).messages).toEqual(['Postcondition failed']);
  const changed = source.replace('return keys', 'keys = []; return keys');
  const report = await check(changed, 'js');
  if (keyword === 'var') expect(report.messages).toEqual([expect.stringContaining('never assigned again')]);
  else {
    expect(report.messages).toEqual(['Postcondition failed']);
    expect(await check(changed.replace('result === a.length', 'result === 0'), 'js')).toEqual({
      verified: ['size'],
      messages: [],
    });
  }
});

test('Object.hasOwn permits inherited and extra fields', async () => {
  const body = "return key !== '' && Object.hasOwn(table,key)";
  for (const post of ["implies(key === '', !result)", '!result']) {
    const success = post !== '!result';
    const expected = success ? [] : ['Postcondition failed'];
    expect((await one('(table:Readonly<Record<string,string>>,key:string)', 'boolean', body, post)).messages).toEqual(
      expected,
    );
    expect(
      (
        await check(`export class View {
 private readonly fields:Record<string,unknown>={};
 /** @ensures ${post} */
 complete(key:string):boolean { ${body.replace('table', 'this.fields')} }
 }`)
      ).messages,
    ).toEqual(expected);
  }
});

test('counts of names and filtered entries have no fixed upper bound from the type', async () => {
  for (const [param, body] of [
    ['(o:object)', 'return Object.getOwnPropertyNames(o).length'],
    ['(o:{camera?:boolean,usb?:boolean})', 'return Object.entries(o).filter(([,value])=>value).length'],
  ] as const) {
    expect(await one(param, 'number', body, 'result >= 0')).toEqual({ verified: ['f'], messages: [] });
    expect(await one(param, 'number', body, 'result <= 2')).toEqual({
      verified: [],
      messages: ['Postcondition failed'],
    });
  }
  expect((await one(point, 'number', 'return Object.entries(o).filter(([,v])=>v>0).length')).messages.join()).toContain(
    'Object.entries is unsupported',
  );
});
test('strict identity with Object distinguishes objects from null and other primitives', async () => {
  const body = 'return Object(x) === x';
  expect(await one('(x:unknown)', 'boolean', body, 'implies(x === null,!result)')).toEqual({
    verified: ['f'],
    messages: [],
  });
  expect(await one('(x:unknown)', 'boolean', body, '!result')).toEqual({
    verified: [],
    messages: ['Postcondition failed'],
  });
  expect((await one('(x:unknown)', 'boolean', 'return Object(x) == x')).verified).toEqual([]);
});

test('the trust report describes class dictionary membership', async () => {
  const file = save(`export class View {
  private readonly fields:Record<string,unknown>={};
  /** @ensures true */
  complete(key:string):boolean {return Object.hasOwn(this.fields,key)}
}`);
  const report = await verifyWithAssumptions([file]);
  expect(report.verified).toEqual(['View.complete']);
  expect(report.assumptions.flatMap((a) => a.trusted.map((t) => t.name))).toContain('Object.hasOwn');
});
