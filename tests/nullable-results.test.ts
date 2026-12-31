import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, describe, expect, test } from 'vitest';
import { compile, verify } from '../packages/core/src/verify.js';

const root = mkdtempSync(join(tmpdir(), 'verifyscript-nullable-results-'));
afterAll(() => rmSync(root, { recursive: true, force: true }));
let count = 0;
function save(source: string) {
  const file = join(root, `m${count++}.ts`);
  writeFileSync(file, source);
  return file;
}
// oxlint-disable-next-line typescript/no-explicit-any -- evaluated fixtures are untyped JS
async function load(source: string): Promise<any> {
  const { outputs, diagnostics } = await compile([save(source)], { checkedExports: true });
  expect(diagnostics).toEqual([]);
  return import('data:text/javascript,' + encodeURIComponent(outputs[0]!.javascript));
}

const types = `interface P { readonly id: bigint; readonly s?: string }
interface W { id: bigint }
type M = readonly (P | null)[];
type Maybe = bigint | null | undefined;
/** @ensures k === 0n ? result === null : result !== null && result.id === 1n */
function g(k: bigint): P | null { return k === 0n ? null : { id: 1n }; }
/** @ensures k === 0n ? result === null : result !== null && result.length === 2 && result[0] === 1n */
function h(k: bigint): readonly bigint[] | null { return k === 0n ? null : [1n, 3n]; }
/** @ensures p === null ? result === 0n : result === p.id */
function idOf(p: P | null): bigint { return p ? p.id : 0n; }
/** @ensures result === xs.length */
function len(xs: M): number { return xs.length; }
/** @requires xs.length > 0
 * @ensures result === xs[0].id */
function first(xs: readonly P[]): bigint { return xs[0].id; }
/** @ensures k === 0n ? result === null : result !== null && result.id === k */
function made(k: bigint): W | null { return k === 0n ? null : { id: k }; }
`;
const one = async (param: string, result: string, body: string, post = 'true', pre = '') => {
  const { verified, diagnostics } = await verify([
    save(`${types}/** ${pre}\n * @ensures ${post} */\nexport function f(${param}): ${result} { ${body} }`),
  ]);
  return { ok: verified.includes('f'), messages: diagnostics.map((d) => d.message) };
};
type Case = [param: string, result: string, body: string, post: string];
/** Each body has its contract, and does not have the opposite one. */
const holds = (cases: Case[]) =>
  test.each(cases)('f(%s): %s { %s } has %s', async (param, result, body, post) => {
    expect(await one(param, result, body, post)).toEqual({ ok: true, messages: [] });
    expect(await one(param, result, body, `!(${post})`)).toEqual({
      ok: false,
      messages: [expect.stringMatching(/^Postcondition failed/)],
    });
  });
/** Node breaks each of these claims, or the checker has no exact model of the code. */
const refuses = (cases: [...Case, message: string][]) =>
  test.each(cases)('f(%s): %s { %s } has no %s', async (param, result, body, post, message) => {
    const { ok, messages } = await one(param, result, body, post);
    expect(ok).toBe(false);
    expect(messages).toEqual([expect.stringContaining(message)]);
  });
const wrong = 'Postcondition failed';

describe('an object or null as a result', () => {
  holds([
    ['k: bigint', 'P | null', 'return g(k);', 'k === 0n ? result === null : result?.id === 1n'],
    ['k: bigint', 'P | null', 'const p = g(k); if (p) return p; return null;', 'k !== 0n || result === null'],
    ['k: bigint', 'P | undefined', 'if (k === 0n) return; return { id: k };', 'k === 0n || result?.id === k'],
    ['k: bigint', 'P | undefined', 'if (k !== 0n) return { id: k };', 'k !== 0n || result === undefined'],
    ['k: bigint', 'P', 'return g(k) ?? { id: 9n };', 'result.id === (k === 0n ? 9n : 1n)'],
    ['k: bigint', 'P | null', 'return g(k) && { id: 9n };', 'k === 0n ? result === null : result?.id === 9n'],
    ['k: bigint', 'P | null', 'return g(k) && g(1n);', 'k !== 0n || result === null'],
    ['p: P | null', 'bigint', 'return idOf(p ?? { id: 7n });', 'p !== null || result === 7n'],
    ['p: P | null', 'bigint', 'return idOf(p && { id: 5n });', 'p === null ? result === 0n : result === 5n'],
    ['k: bigint', 'bigint', 'const p = g(k); return p ? p.id : 8n;', 'result === (k === 0n ? 8n : 1n)'],
    [
      'k: bigint',
      'string | undefined',
      'const p: P | null = k > 0n ? { id: k } : null; return p?.s;',
      'result === undefined',
    ],
    [
      'xs: readonly P[]',
      'P',
      'return xs.find((x) => x.id === 3n) ?? { id: 7n };',
      'result.id === 7n || result.id === 3n',
    ],
  ]);
  refuses([
    // A function that returns no new object gives an element of an array.
    ['k: bigint', 'P', 'return g(k)!;', 'true', 'Expected an element of an array of objects'],
    ['k: bigint', 'bigint', 'const p = g(k); return p!.id;', 'true', 'p can be null'],
    ['k: bigint', 'P | null', 'return g(k) && { id: 9n };', 'result !== null', wrong],
    [
      'k: bigint',
      'string | undefined',
      "const p: P | null = k > 0n ? { id: k, s: '' } : null; return p?.s;",
      'result === undefined',
      wrong,
    ],
  ]);
});

describe('a parameter on one path and a new object on another', () => {
  const both = 'if (k === 0n) return null; if (k === 1n) return p; return { id: p.id };';
  const whole = 'Pass a record directly to a verified function or read its fields by name';
  const identity = 'Objects in an array are compared by identity';
  holds([
    ['p: P, b: boolean', 'P', 'return b ? p : { id: 1n };', 'result.id === (b ? p.id : 1n)'],
    ['xs: readonly P[], p: P', 'P', 'return p;', 'result.id === p.id'],
    ['xs: readonly P[], p: P, b: boolean', 'P', 'return b ? p : { id: 1n };', 'result.id === (b ? p.id : 1n)'],
    [
      'xs: readonly P[]',
      'P',
      'return xs.length > 0 ? xs[0] : { id: 1n };',
      'xs.length > 0 ? result === xs[0] : result.id === 1n',
    ],
    ['xs: readonly P[]', 'P', 'const found = xs.find((x) => x.id > 3n); return found ?? { id: 4n };', 'result.id > 3n'],
    ['p: P, k: bigint', 'P | null', both, 'k === 0n ? result === null : result?.id === p.id'],
    [
      'p: P, q: P | null, b: boolean',
      'P | null',
      'return b ? p : q;',
      'b ? result?.id === p.id : result?.id === q?.id',
    ],
  ]);
  refuses([
    // The new object has no `s`.
    ['p: P, k: bigint', 'P | null', both, 'result === null || result.s === p.s', wrong],
    // Which object it is has no model, so no contract says it.
    ['p: P, b: boolean', 'P', 'return b ? p : { id: 1n };', 'result === p', identity],
    ['p: P, b: boolean', 'P', 'return b ? p : { id: 1n };', 'b || result !== p', identity],
    ['p: P, q: P | null, b: boolean', 'P | null', 'return b ? p : q;', 'result === p', whole],
  ]);
  test('an element of an array on the other path', async () => {
    const args = ['xs: readonly P[], b: boolean', 'P | null', 'return b ? xs[0] : { id: xs[0].id };'] as const;
    const pre = '@requires xs.length > 0';
    expect(await one(...args, 'result?.id === xs[0].id', pre)).toEqual({ ok: true, messages: [] });
    expect((await one(...args, 'result === xs[0]', pre)).messages).toEqual([expect.stringContaining(whole)]);
    expect((await one(...args, 'result?.s === xs[0].s', pre)).messages).toEqual([wrong]);
  });
});

describe('a caller that changes the result', () => {
  const read = 'is changed here, but a checked function can only read it';
  refuses([
    [
      'k: bigint',
      'bigint',
      'const w = made(k); if (w === null) return k; w.id = 7n; return w.id;',
      'result === k',
      read,
    ],
    ['k: bigint', 'bigint', 'const w = made(k); w!.id = 7n; return 1n;', 'true', read],
    ['w: W, b: boolean', 'bigint', 'const v: W | null = b ? w : null; if (v) v.id = 7n; return w.id;', 'true', read],
  ]);
});

describe('an array or null as a result', () => {
  const read = 'Array parameter xs can only be read here';
  holds([
    ['k: bigint', 'readonly bigint[] | null', 'return h(k);', 'k === 0n ? result === null : result?.length === 2'],
    ['n: bigint', 'bigint[] | null', 'return n > 0n ? [n] : null;', 'n > 0n ? result?.[0] === n : result === null'],
    ['n: bigint', 'bigint[] | undefined', 'if (n > 0n) return [n];', 'n > 0n || result === undefined'],
    ['k: bigint', 'bigint[] | null', 'const r = h(k); return r && r.slice(1);', 'k === 0n || result?.length === 1'],
    ['k: bigint', 'number', 'const r = h(k); return r ? r.length : -1;', 'result === (k === 0n ? -1 : 2)'],
    [
      'xs: readonly bigint[], b: boolean',
      'readonly bigint[] | null',
      'return b ? xs : null;',
      'b ? result?.length === xs.length : result === null',
    ],
    [
      'xs: readonly P[]',
      'P[] | null',
      'return xs.length > 0 ? xs.filter((x) => x.id > 0n) : null;',
      'xs.length > 0 || result === null',
    ],
  ]);
  refuses([
    ['k: bigint', 'number', 'const r = h(k); return r!.length;', 'true', 'r can be null'],
    // The caller could change the array of the parameter.
    ['xs: bigint[], b: boolean', 'bigint[] | null', 'return b ? xs : null;', 'true', read],
    ['xs: readonly bigint[], b: boolean', 'readonly bigint[] | null', 'return b ? xs : null;', 'result === xs', ''],
    [
      'b: boolean',
      'number',
      'const xs = [1n]; const ys = b ? xs : null; xs.push(2n); return ys ? ys.length : 1;',
      'result === 1',
      '',
    ],
  ]);
});

describe('elements that can be null', () => {
  holds([
    [
      'xs: M',
      'number',
      'let n = 0; for (const x of xs) if (x !== null) n++; return n;',
      'xs.length > 0 || result === 0',
    ],
    [
      'xs: M',
      'boolean',
      'for (const x of xs) if (x?.id === 3n) return true; return false;',
      'result === xs.some((x) => x?.id === 3n)',
    ],
    ['xs: M', 'boolean', 'return !xs.some((x) => x !== null);', 'result === xs.every((x) => x === null)'],
    ['xs: M', 'bigint', 'return xs[0]?.id ?? 0n;', 'xs.length > 0 || result === 0n'],
    [
      'xs: M',
      'P | null',
      'for (const x of xs) if (x?.id === 4n) return x; return null;',
      'result === null || result.id === 4n',
    ],
    ['xs: M', 'P | null', 'return xs.find((x) => x?.id === 4n) ?? null;', 'result === null || result.id === 4n'],
    ['xs: M', 'P | null | undefined', 'return xs.find((x) => x === null);', 'result === undefined || result === null'],
    ['xs: readonly P[]', 'number', 'return len(xs);', 'result === xs.length'],
  ]);
  holds([
    ['xs: M', 'boolean', 'return xs.length === 0 || xs[0] === xs[0];', 'result'],
    ['xs: M', 'boolean', 'return xs.length === 0 || xs.includes(xs[0]);', 'result'],
    ['xs: M', 'boolean', 'return xs.length === 0 || xs.indexOf(xs[0]) === 0;', 'result'],
    ['xs: M', 'boolean', 'return xs[0] === xs[1];', 'xs[0] !== null || result === (xs[1] === null)'],
    ['xs: M', 'boolean', 'return xs[0] == xs[1];', 'xs[0] !== null || result === (xs[1] == null)'],
  ]);
  refuses([
    ['xs: M', 'bigint', 'let n = 0n; for (const x of xs) n += x!.id; return n;', 'true', 'xs[] can be null'],
    ['xs: M', 'boolean', 'return xs.some((x) => x!.id === 3n);', 'true', 'xs[] can be null'],
    ['xs: M', 'boolean', 'return xs.every((x) => x !== null);', 'result', wrong],
    ['xs: M', 'bigint', 'return first(xs as P[]);', 'true', ''],
    // The same object can be in an array twice.
    ['xs: M', 'boolean', 'return xs.length > 1 && xs[0] === xs[1];', 'result', wrong],
    [
      'xs: (W | null)[]',
      'bigint',
      'const [a, b] = [xs[0], xs[1]]; if (a) a.id = 7n; return b ? b.id : 0n;',
      'true',
      '',
    ],
    [
      'xs: readonly (W | null)[]',
      'number',
      'for (const x of xs) if (x) x.id = 1n; return 0;',
      'true',
      'x.id is changed here',
    ],
  ]);
  test('an index has to be inside', async () => {
    const args = ['xs: M', 'bigint', 'return xs[0]!.id;', 'true'] as const;
    expect((await one(...args)).messages).toEqual(['Array index out of bounds']);
    expect((await one(...args, '@requires xs.length > 0')).messages).toEqual(['xs[] can be null']);
    const pre = '@requires xs.length > 0 && xs[0] !== null';
    expect(await one(...args, pre)).toEqual({ ok: true, messages: [] });
  });
  test('two elements with the same fields can be one object or two', async () => {
    const pre = '@requires xs.length === 2 && xs[0] !== null && xs[1] !== null && xs[0].id === xs[1].id';
    expect((await one('xs: M', 'boolean', 'return xs[0]?.s === xs[1]?.s;', 'result', pre)).messages).toEqual([wrong]);
  });
});

test('Node distinguishes a missing element from null and keeps the other missing value in a filter', () => {
  const xs = [null, undefined, { id: 1n }];
  expect(xs[0] === xs[1]).toBe(false);
  expect(xs.includes(xs[0])).toBe(true);
  expect(xs.indexOf(xs[1])).toBe(1);
  expect(xs.filter((x) => x !== undefined).every((x) => x !== null)).toBe(false);
});

describe('a filter that removes null', () => {
  const both = 'xs: readonly (bigint | null | undefined)[]';
  for (const param of [both, 'xs: readonly Maybe[]']) {
    holds([
      [param, '(bigint | undefined)[]', 'return xs.filter(x => x !== null);', 'result.every(x => x !== null)'],
      [param, '(bigint | null)[]', 'return xs.filter(x => x !== undefined);', 'result.every(x => x !== undefined)'],
    ]);
  }
  refuses([
    [
      both,
      '(bigint | null)[]',
      'return xs.filter((x): x is bigint | null => x === undefined);',
      'true',
      'where this filter keeps it',
    ],
    [both, '(bigint | null)[]', 'return xs.filter(x => x !== undefined);', 'result.every(x => x !== null)', wrong],
  ]);
  const N = 'xs: readonly (bigint | null)[]';
  const keeps = 'An element can be null where this filter keeps it';
  holds([
    ['xs: M', 'P[]', 'return xs.filter((x) => x !== null);', 'result.length <= xs.length'],
    ['xs: M', 'P[]', 'return xs.filter((x): x is P => x !== null && x.id > 0n);', 'result.every((x) => x.id > 0n)'],
    ['xs: M', '(P | null)[]', 'return xs.filter((x) => x !== null);', 'result.every((x) => x !== null)'],
    [
      'xs: M',
      'bigint',
      'const ys = xs.filter((x) => x !== null); return ys.length > 0 ? first(ys) : 0n;',
      'xs.length > 0 || result === 0n',
    ],
    [N, 'bigint[]', 'return xs.filter((x) => x !== null);', 'result.length <= xs.length'],
    [N, 'bigint[]', 'return xs.filter((x): x is bigint => x !== null && x > 1n);', 'result.every((x) => x > 1n)'],
    [N, 'bigint[]', 'return xs.filter((x) => x !== null).map((x) => x + 1n);', 'result.length <= xs.length'],
    [N, '(bigint | null)[]', 'const ys = xs.filter((x) => x !== null); return ys;', 'result.every((x) => x !== null)'],
  ]);
  refuses([
    ['xs: M', 'P[]', 'return xs.filter((x) => x !== null);', 'result.length === xs.length', wrong],
    ['xs: M', 'P[]', 'return xs.filter((x): x is P => x !== null);', 'result.every((x) => x.id > 0n)', wrong],
    // TypeScript trusts the declared predicate.
    ['xs: M', 'P[]', 'return xs.filter((x): x is P => x === null);', 'true', keeps],
    ['xs: M', 'P[]', 'return xs.filter((x): x is P => x === null || x.id > 0n);', 'true', keeps],
    ['xs: M', 'number', 'return xs.filter((x): x is P => x === null).length;', 'true', keeps],
    [N, 'bigint[]', 'return xs.filter((x): x is bigint => x === null);', 'true', keeps],
    [N, 'bigint[]', 'return xs.filter((x) => x !== null);', 'result.every((x) => x > 1n)', wrong],
  ]);
});

test('an array of values goes where they can be null, but not back to a caller that can change it', async () => {
  const param = 'xs: readonly (bigint | null)[]';
  const source = (body: string, result = 'number') =>
    `/** @ensures result === xs.length */
function size(${param}): number { return xs.length; }
/** @ensures true */
export function f(xs: readonly bigint[]): ${result} { ${body} }`;
  const run = async (...args: Parameters<typeof source>) => {
    const { verified, diagnostics } = await verify([save(source(...args))]);
    return verified.includes('f') ? 'verified' : diagnostics.map((d) => d.message).join();
  };
  expect(await run('return size(xs);')).toBe('verified');
  expect(await run('return xs;', 'readonly (bigint | null)[]')).toBe('verified');
  expect(await run('return xs as bigint[];', '(bigint | null)[]')).not.toBe('verified');
});

test('compiled code returns what the contract says', async () => {
  const m = await load(`${types}
/** @ensures k !== 0n || result === null */
export function obj(k: bigint): P | null { return g(k) && { id: 9n }; }
/** @ensures result.length <= xs.length */
export function kept(xs: M): P[] { return xs.filter((x) => x !== null); }
/** @ensures k !== 0n || result === null */
export function list(k: bigint): readonly bigint[] | null { return h(k); }`);
  expect([m.obj(0n), m.obj(1n), m.list(0n), m.list(1n)]).toEqual([null, { id: 9n }, null, [1n, 3n]]);
  expect(m.kept([null, { id: 2n }, null])).toEqual([{ id: 2n }]);
  expect(() => m.kept([undefined])).toThrow('invalid argument xs');
  expect(() => m.kept([1])).toThrow('invalid argument xs');
});

describe('calls and choices of optional records', () => {
  const helpers = `interface Row {readonly id: bigint}
  /** @ensures result === (p == null ? -1n : p.id) */
  function label(p: Row | null | undefined): bigint { return p == null ? -1n : p.id; }
  /** @ensures k > 0n ? result?.id === k : result === null */
  function find(k: bigint): Row | null {return k > 0n ? {id:k} : null;}
  /** @requires k <= 0n
   * @ensures result === null */
  function fallback(k: bigint): Row | null {return null;}`;
  test.each([
    ['f(k: bigint): bigint {return label(find(k));}', 'result === (k > 0n ? k : -1n)', 'result === k', 'f(0n) === 0n'],
    [
      'f(k: bigint): Row {return find(k) ?? fallback(k) ?? {id:1n};}',
      'result.id > 0n',
      'result.id === k',
      'f(0n).id === 0n',
    ],
    [
      'f(c:boolean, p?: Row): bigint {const r = c ? p : undefined; return r?.id ?? -1n; }',
      'result === (c && p ? p.id : -1n)',
      'result === -1n',
      'f(true,{id:3n}) === -1n',
    ],
    [
      'f(xs: readonly Row[]): bigint {const e=xs.find(x=>x.id>0n) ?? xs[0]; return e ? e.id : 0n; }',
      'xs.length > 0 || result === 0n',
      'result > 0n',
      'f([{id:-1n}]) > 0n',
    ],
    [
      'f(c:boolean,p?:Row): Row|undefined {let b:Row|undefined; if(c)b=p; try{return b;}finally{b=undefined;}}',
      'result?.id === (c ? p?.id : undefined)',
      'result === undefined',
      'f(true,{id:3n}) === undefined',
    ],
  ])('%s', async (body, correct, wrong, example) => {
    const source = (post: string) => `${helpers}\n/** @ensures ${post} */\nexport function ${body}`;
    expect((await verify([save(source(correct))])).diagnostics).toEqual([]);
    expect((await verify([save(source(wrong))])).diagnostics.map((d) => d.message)).toEqual(['Postcondition failed']);
    const { f } = await load(source(correct));
    expect(new Function('f', 'return ' + example)(f)).toBe(false);
  });
});

test('isolated JSDoc results can be a fresh record or null', async () => {
  const file = join(root, 'wrapped.js');
  const source = `/** @param {number} x
    * @returns {{ value: number } | null}
    * @requires Number.isFinite(x)
    * @ensures present: (result === null) === (x < 0)
    */
    export function wrapped(x) { return x < 0 ? null : { value: x }; }`;
  writeFileSync(file, source);
  expect(await verify([file], { isolated: true })).toMatchObject({ verified: ['wrapped'], diagnostics: [] });
  writeFileSync(file, source.replace('=== (x', '!== (x'));
  expect((await verify([file], { isolated: true })).diagnostics[0]).toMatchObject({
    clause: 'present',
    message: expect.stringMatching(/^Postcondition failed/),
    counterexample: expect.any(Object),
  });
});
