import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, expect, test } from 'vitest';
import { compile, verify } from '../packages/core/src/verify.js';

// Compound assignment, statement-level ++/-- and same-sort loose equality are
// desugared to forms the checker already supports; each must keep every
// obligation of the long form.
const dir = mkdtempSync(join(tmpdir(), 'verifyscript-compound-'));
afterAll(() => rmSync(dir, { recursive: true, force: true }));
let id = 0;
function fixture(text: string, ext: string) {
  const file = join(dir, 'input' + ++id + '.' + ext);
  writeFileSync(file, text);
  return file;
}
const prelude = "import { ensures, requires } from '@verifyscript/core';\n";
async function check(body: string, numericMode?: 'float64' | 'mixed', ext = 'ts') {
  const report = await verify([fixture((ext === 'ts' ? prelude : '') + body, ext)], {
    numericMode: numericMode ?? 'safe-integer',
  });
  return { verified: report.verified, messages: report.diagnostics.map((d) => d.message) };
}

const overflow = (update: string) => `
    export function ok(a: number, y: number): number {
      requires(a >= -100 && a <= 100 && y >= -100 && y <= 100);
      let x = a; ${update};
      return x;
    }
    export function unsafe(a: number, y: number): number { let x = a; ${update}; return x; }`;

test.each([
  ['x -= y', 'x = x - y'],
  ['x *= y', 'x = x * y'],
  ['x += y', 'x = x + y'],
  ['x++', 'x = x + 1'],
  ['++x', 'x = x + 1'],
  ['x--', 'x = x - 1'],
  ['--x', 'x = x - 1'],
])('safe-integer %s keeps the overflow obligation of %s', async (short, long) => {
  const compact = await check(overflow(short));
  expect(compact).toEqual(await check(overflow(long)));
  expect(compact).toEqual({ verified: ['ok'], messages: ['Unsafe integer arithmetic'] });
});

test('flags decrements below MIN_SAFE_INTEGER and increments above MAX_SAFE_INTEGER', async () => {
  for (const [bound, update] of [
    ['-9007199254740991', 'x -= 1'],
    ['-9007199254740991', 'x--'],
    ['9007199254740991', 'x++'],
    ['9007199254740991', '++x'],
  ])
    expect(
      await check(`export function f(a: number): number { requires(a === ${bound}); let x = a; ${update}; return x; }`),
    ).toEqual({ verified: [], messages: ['Unsafe integer arithmetic'] });
});

test('bigint compound updates are exact', async () => {
  expect(
    await check(`
    export function ok(a: bigint, y: bigint): bigint { ensures((r: bigint) => r === (a - y + 1n) * 2n); let x = a; x -= y; x++; x *= 2n; return x; }
    export function wrong(a: bigint): bigint { ensures((r: bigint) => r === a); let x = a; x--; return x; }`),
  ).toEqual({ verified: ['ok'], messages: ['Postcondition failed'] });
});

test('float64 updates keep signed-zero and rounding semantics', async () => {
  const result = await check(
    `
    export function minusZero(a: number): number { ensures((r: number) => Object.is(r, a)); let x = a; x -= 0; return x; }
    export function plusZero(a: number): number { ensures((r: number) => Object.is(r, a)); let x = a; x += 0; return x; }
    export function increment(a: number): number { ensures((r: number) => r !== a); let x = a; x++; return x; }
    export function parameter(a: number): number { ensures((r: number) => r === a * 0.5 || a !== a); a *= 0.5; return a; }`,
    'float64',
  );
  // -0 + 0 is +0 and x + 1 === x for large or infinite x, so both of those must fail.
  expect(result).toEqual({
    verified: ['minusZero', 'parameter'],
    messages: ['Postcondition failed', 'Postcondition failed'],
  });
}, 60000);

test('integer refinements are rechecked after compound and step updates', async () => {
  const result = await check(
    `function below() {
  /** @type {uint8} */
  let x = 0;
  x -= 1;
  return x;
}
function above() {
  /** @type {uint8} */
  let x = 255;
  x++;
  return x;
}
function ok() {
  /** @type {uint8} */
  let x = 255;
  x--;
  return x;
}`,
    undefined,
    'js',
  );
  expect(result).toEqual({
    verified: ['ok'],
    messages: ['Type invariant failed: uint8', 'Type invariant failed: uint8'],
  });
});

test('loop counters can use ++', async () => {
  expect(
    await check(`export function count(n: number): number {
      requires(n >= 0 && n <= 1000);
      ensures((r: number) => r === n);
      let i = 0;
      while (i < n) { i++; }
      return i;
    }`),
  ).toEqual({ verified: ['count'], messages: [] });
});

test('loose equality between same-sort primitives is strict equality', async () => {
  expect(
    await check(`
    export function ne(a: number, b: number): boolean { ensures((r: boolean) => r === (a !== b)); return a != b; }
    export function big(a: bigint, b: bigint): boolean { ensures((r: boolean) => r === (a === b)); return a == b; }
    export function flag(a: boolean, b: boolean): boolean { ensures((r: boolean) => r === !(a === b)); return a != b; }
    export function missing(a: number): boolean { ensures((r: boolean) => !r); return a == null; }
    export function wrong(a: number, b: number): boolean { ensures((r: boolean) => r); return a == b; }`),
  ).toEqual({ verified: ['ne', 'big', 'flag', 'missing'], messages: ['Postcondition failed'] });
  expect(
    await check(`export function nan(a: number): boolean { ensures((r: boolean) => r); return a == a; }`, 'float64'),
  ).toEqual({ verified: [], messages: ['Postcondition failed'] });
});

test.each([
  ['export function f(a: number, b: bigint): boolean { return a == b; }', 'have no overlap'],
  ['export function f(a: number, b: string): boolean { return a == b; }', 'have no overlap'],
  [
    'export function f(a: number): number { let x = a; let y = 0; y = x++; return y; }',
    'Update x in its own statement',
  ],
  ['export function f(a: number): number { let x = a; x /= 2; return x; }', 'Unsupported division'],
])('still rejects %s', async (body, message) => {
  const { verified, messages } = await check(body);
  expect(verified).toEqual([]);
  expect(messages).toEqual([expect.stringContaining(message)]);
});

test('VerifyScript compound updates verify and emit runnable JavaScript', async () => {
  const result = await compile(
    [
      fixture(
        `export function step(a: number, y: number): number
  requires a >= 0 && a <= 10 && y >= 0 && y <= 10;
  ensures result === (a !== y ? 2 * (a - y + 1) : 1);
{
  let x = a;
  x -= y;
  x++;
  if (a != y) { x *= 2; }
  return x;
}`,
        'vts',
      ),
    ],
    { numericMode: 'safe-integer' },
  );
  expect(result.diagnostics).toEqual([]);
  const { step } = await import(
    /* @vite-ignore */ 'data:text/javascript,' + encodeURIComponent(result.outputs[0]!.javascript)
  );
  for (const [a, y] of [
    [0, 0],
    [10, 0],
    [3, 7],
    [7, 7],
  ])
    expect(step(a, y)).toBe(a !== y ? 2 * (a - y + 1) : 1);
});

const method = (type: string, claim: string, body: string) => `export class C {
  constructor() {
    /** @type {string} */
    this.s = 'a';
  }
  /**
   * @param {string} p
   * @returns {${type}}
   * @ensures ${claim}
   */
  run(p) {
    ${body}
  }
}`;
async function methodCheck(source: string, isolated: boolean) {
  const file = join(dir, `method${++id}.js`);
  writeFileSync(file, source);
  const { verified, diagnostics } = await verify([file], { isolated });
  return { verified: verified.includes('C.run'), messages: diagnostics.map((d) => d.message) };
}

// `++` makes a number of a string, so each claim is false in Node.
test.each([
  ['s++', "result === 'a1'", "let s = 'a'; s++; return s;"],
  ['++s', "result === 'a1'", "let s = 'a'; ++s; return s;"],
  ['s--', 'true', "let s = 'a'; s--; return s;"],
  ['a parameter', "result === p + '1'", 'p++; return p;'],
  ['a for update', "result === 'a1'", "let s = 'a'; for (let i = 0; i < 1; s++) i++; return s;"],
  ['a while condition', "result === 'a1'", "let s = 'a'; while (++s !== 'a1') {} return s;"],
  ['a postfix while condition', "result === 'a11'", "let s = 'a'; while (s++ !== 'a1') {} return s;"],
  ['a cast', "result === 'a1'", "let s = /** @type {any} */ ('a'); s++; return s;"],
  ['an any local', "result === 'a1'", "\n/** @type {any} */\nlet s = 'a';\ns++; return s;"],
  ['a union local', "result === 'a1'", "\n/** @type {string|number} */\nlet s = 'a';\ns++; return s;"],
  ['a field', "this.s === old(this.s) + '1'", 'this.s++; return p;'],
  ['s -= 1', 'true', "let s = 'a'; s -= 1; return s;"],
  ['a boolean', 'true', 'let b = false; b++; return p;'],
])('a method rejects an update that is no number: %s', async (_, claim, body) => {
  for (const isolated of [true, false]) {
    const { verified, messages } = await methodCheck(method('string', claim, body), isolated);
    expect(verified).toBe(false);
    expect(messages).not.toEqual([]);
  }
});

test('a method updates numbers and bigints, and += joins strings', async () => {
  for (const [type, claim, wrong, body] of [
    ['int', 'result === 2', 'result === 3', 'let n = 1; n++; return n;'],
    ['bigint', 'result === 0n', 'result === 1n', 'let n = 1n; n--; return n;'],
    ['string', "result === 'a1'", "result === 'a'", "let s = 'a'; s += 1; return s;"],
  ] as const)
    for (const isolated of [true, false]) {
      expect(await methodCheck(method(type, claim, body), isolated)).toEqual({ verified: true, messages: [] });
      expect(await methodCheck(method(type, wrong, body), isolated)).toEqual({
        verified: false,
        messages: ['Postcondition failed'],
      });
    }
});

test('an isolated function rejects ++ on a string behind a cast', async () => {
  const file = join(dir, 'cast.js');
  writeFileSync(
    file,
    "/** @returns {string} @ensures result === 'a1' */\nexport function f() { let s = /** @type {any} */ ('a'); s++; return s; }",
  );
  for (const isolated of [true, false]) expect((await verify([file], { isolated })).verified).toEqual([]);
});
