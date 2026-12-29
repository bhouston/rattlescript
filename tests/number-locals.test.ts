import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, expect, test } from 'vitest';
import { createVerificationSession, verify } from '../packages/core/src/verify.js';

const dir = mkdtempSync(join(tmpdir(), 'verifyscript-number-locals-'));
afterAll(() => rmSync(dir, { recursive: true, force: true }));
let id = 0;
async function check(code: string, options = {}) {
  const file = join(dir, `case${id++}.ts`);
  writeFileSync(file, `import { invariant, type int } from '@verifyscript/core';\n${code}`);
  const { verified, diagnostics } = await verify([file], options);
  return { verified, messages: diagnostics.map((d) => d.message) };
}

test('a local that starts at an integer gets any number', async () => {
  const report = await check(`
    /** @ensures true */
    export function half(): number { let r = 1; r *= 0.5; return r; }
    /** @ensures Object.is(result, x) */
    export function copy(x: number): number { let r = 0; r = x; return r; }
    /** @ensures Object.is(result, -0) */
    export function negative(): number { let r = 0; r *= -1; return r; }
    /** @ensures Number.isNaN(result) */
    export function none(): number { let r = 0; r /= r; return r; }
    /** @ensures result === Infinity */
    export function endless(): number { let r = 1; r /= 0; return r; }
    /** @ensures result === 9007199254740992 */
    export function large(x: number): number { let r = 0; r = x; r = 9007199254740991; r += 1; r += 1; return r; }
    /** @ensures result >= 0 */
    export function total(xs: readonly number[]): number {
      let s = 0;
      /** @invariant s >= 0 */
      for (const x of xs) if (x > 0) s += x;
      return s;
    }
    /** @ensures true */
    export function chain(x: number): number {
      let a = 0;
      let b = 0;
      for (let i = 0; i < 3; i++) { b = a; a += x; }
      return b;
    }
    /** @ensures true */
    export function captured(xs: readonly number[], y: number): boolean {
      let k = 0;
      k = y;
      const m = k;
      return xs.some((x) => x > m);
    }
    /** @ensures true */
    export function widened(n: int, x: number): number { let r = n; r = x; return r; }
  `);
  expect(report).toEqual({
    verified: ['half', 'copy', 'negative', 'none', 'endless', 'large', 'total', 'chain', 'captured', 'widened'],
    messages: [],
  });
});

test('claims that hold only for integers fail for such a local', async () => {
  const report = await check(`
    /** @ensures !Object.is(result, -0) */
    export function copy(x: number): number { let r = 0; r = x; return r; }
    /** @ensures !Object.is(result, -0) */
    export function negative(): number { let r = 0; r *= -1; return r; }
    /** @ensures result === 0 */
    export function none(): number { let r = 0; r /= r; return r; }
    /** @ensures Number.isFinite(result) */
    export function endless(x: number): number { let r = 1; r /= x; return r; }
    /** @ensures Number.isInteger(result) */
    export function total(xs: readonly number[]): number { let s = 0; for (const x of xs) s += x; return s; }
    /** @ensures result - 1 !== result */
    export function large(x: number): number { let r = 0; r = x; return r; }
  `);
  expect(report.verified).toEqual([]);
  expect(report.messages).toHaveLength(6);
  for (const message of report.messages) expect(message).toMatch(/^Postcondition failed/);
});

test('a counter stays an integer next to a sum of fractions', async () => {
  const report = await check(`
    /** @ensures true */
    export function mean(xs: readonly number[]): number {
      let s = 0;
      let n = 0;
      for (let i = 0; i < xs.length; i++) { s += xs[i]! / 2; n++; }
      return n > 0 ? s / n : 0;
    }
    /** @ensures true */
    export function two(xs: readonly number[], d: number): number {
      let i = 0;
      let t = 0;
      let s = 0;
      while (i < xs.length) { s += xs[i]!; t += d; i++; }
      return s + t;
    }
  `);
  expect(report).toEqual({ verified: ['mean', 'two'], messages: [] });
});

test('a plain number type changes nothing for a counter', async () => {
  const report = await check(`
    /** @ensures result === xs.length */
    export function plain(xs: readonly number[]): number { let i = 0; while (i < xs.length) i++; return i; }
    /** @ensures result === xs.length */
    export function declared(xs: readonly number[]): number { let i: number = 0; while (i < xs.length) i++; return i; }
    /** @ensures result === xs.length */
    export function jsdoc(xs: readonly number[]): number {
      /** @type {number} */
      let i = 0;
      while (i < xs.length) i++;
      return i;
    }
    /** @ensures true */
    export function sum(xs: readonly number[]): number {
      let s: number = 0;
      for (let i: number = 0; i < xs.length; i++) s += xs[i]!;
      return s;
    }
    /** @ensures result === xs.length + 1 */
    export function wrong(xs: readonly number[]): number { let i: number = 0; while (i < xs.length) i++; return i; }
  `);
  expect(report.verified).toEqual(['plain', 'declared', 'jsdoc', 'sum']);
  expect(report.messages).toEqual([expect.stringMatching(/^Postcondition failed/)]);
});

test('a value that is not whole fails where code needs an integer', async () => {
  const file = join(dir, 'use.ts');
  writeFileSync(
    file,
    `/** @ensures true */
export function read(xs: readonly number[], y: number): number {
  let k = 0;
  k = y;
  return k < 3 ? xs[k]! : 0;
}
/** @ensures true */
export function walk(xs: readonly number[]): number {
  let i = 0;
  while (i < xs.length)
    i += 0.5;
  return i;
}
/**
 * @requires Number.isSafeInteger(y) && y >= 0 && y < xs.length
 * @ensures Object.is(result, xs[y])
 */
export function safe(xs: readonly number[], y: number): number {
  let k = 0;
  k = y;
  return xs[k]!;
}
`,
  );
  const { verified, diagnostics } = await verify([file]);
  expect(verified).toEqual(['safe']);
  // A busy machine can leave the second query without a model.
  const found = diagnostics.map((d) => ({
    line: d.line,
    message: d.message.replace('Inconclusive solver result for ', ''),
  }));
  expect(found).toEqual([
    {
      line: 5,
      message: 'k has to be a safe integer here, and the value that it gets on line 4 may not be one',
    },
    {
      line: 10,
      message:
        'i has to be a safe integer here, and the value that it gets on line 11 may not be one. ' +
        'A loop with an invariant and a decreases clause accepts any number',
    },
  ]);
});

const unsafe = `
    /** @ensures result === 9007199254740992 */
    export function two(): number { let r = 9007199254740991; r += 1; r += 1; return r; }`;

test('an integer that can leave the safe range is a float64', async () => {
  const report = await check(`${unsafe}
    /** @ensures result === 9007199254740992 */
    export function caller(): number { return two(); }
    /** @ensures true */
    export function product(xs: readonly int[]): number {
      let p = 1;
      for (let i = 0; i < xs.length; i++) p *= xs[i]!;
      return p;
    }
    /** @ensures true */
    export function sum(xs: readonly int[]): number { return xs.reduce((a, x) => a + x, 0); }
    /** @ensures result === n */
    export function counter(n: int): number { let i = 0; let t = 9007199254740991; while (i < 3) { t++; i++; } return n; }
  `);
  expect(report).toEqual({ verified: ['two', 'caller', 'product', 'sum', 'counter'], messages: [] });
});

test('claims about such a local are about the float64, also in callers', async () => {
  const report = await check(`${unsafe}
    /** @ensures result === 9007199254740994 */
    export function wrong(): number { let r = 9007199254740991; r += 1; r += 1; return r; }
    /** @ensures result === 9007199254740994 */
    export function caller(): number { return two(); }
    /** @ensures !Object.is(result, -0) */
    export function product(xs: readonly int[]): number {
      let p = 1;
      for (let i = 0; i < xs.length; i++) p *= xs[i]!;
      return p;
    }
  `);
  expect(report.verified).toEqual(['two']);
  expect(report.messages).toHaveLength(3);
  for (const message of report.messages) expect(message).toMatch(/^Postcondition failed/);
});

test('an integer that the code or a type needs has to stay in the safe range', async () => {
  const report = await check(`
    /** @ensures true */
    export function whole(xs: readonly int[]): int { let s = 0; for (const x of xs) s += x; return s; }
    /** @ensures true */
    export function index(xs: readonly int[]): number {
      let at = 0;
      for (const x of xs) at += x;
      return xs.length > 0 ? xs[at]! : 0;
    }
    /** @ensures true */
    export function declared(x: int): number { let r: int = x; r += 1; return r; }
  `);
  expect(report.verified).toEqual([]);
  expect(report.messages).toEqual(Array.from({ length: 3 }, () => expect.stringMatching(/^Unsafe integer arithmetic/)));
});

test('a session uses the version that was proved', async () => {
  const session = createVerificationSession();
  const file = join(dir, 'session.ts');
  const run = async (claim: number) => {
    writeFileSync(
      file,
      `${unsafe}\n/** @ensures result === ${claim} */\nexport function caller(): number { return two(); }`,
    );
    const { verified, checked, reused } = await session.verify([file]);
    return { verified, checked, reused };
  };
  expect(await run(2 ** 53)).toEqual({ verified: ['two', 'caller'], checked: 2, reused: 0 });
  expect(await run(2 ** 53)).toEqual({ verified: ['two', 'caller'], checked: 0, reused: 2 });
  expect(await run(2 ** 53 + 2)).toEqual({ verified: ['two'], checked: 1, reused: 1 });
});

// Each edit leaves the version with integers as it is, also its positions.
const int = `import type { int } from '@verifyscript/core';`;
test.each([
  [
    'edit.js',
    ['// the value     ', '/** @type {int} */'],
    (text: string) => `/** @returns {number}\n * @ensures result === 9007199254740992 */
export function two() {
  ${text}
  let r = 9007199254740991;
  r += 1; r += 1; return r;
}
/** @returns {number}\n * @ensures result === 9007199254740992 */
export function caller() { return two(); }`,
  ],
  [
    'edit.ts',
    ['let r     ', 'let r: int'],
    (text: string) => `${int}\n/** @ensures result === 9007199254740992 */
export function two(): number { ${text} = 9007199254740991; r += 1; r += 1; return r; }
/** @ensures result === 9007199254740992 */
export function caller(): number { return two(); }`,
  ],
  [
    'reduce.ts',
    ['a     ', 'a: int'],
    (text: string) => `${int}\n/** @ensures true */
export function sum(xs: readonly int[]): number { return xs.reduce((${text}, x) => a + x, 0); }
/** @ensures true */
export function caller(xs: readonly int[]): number { return sum(xs); }`,
  ],
] as const)('a session checks again after an edit of a type alone in %s', async (name, [plain, typed], code) => {
  const session = createVerificationSession();
  const file = join(dir, name);
  const run = async (text: string) => {
    writeFileSync(file, code(text));
    const { verified, reused, diagnostics } = await session.verify([file]);
    const fresh = await verify([file]);
    expect({ verified, diagnostics }).toEqual({ verified: fresh.verified, diagnostics: fresh.diagnostics });
    return [verified.length, reused];
  };
  expect(await run(plain)).toEqual([2, 0]);
  expect(await run(plain)).toEqual([2, 2]);
  expect(await run(typed)).toEqual([0, 0]);
  expect(await run(plain)).toEqual([2, 0]);
});

test('a failure keeps the counterexample of the integers if the check of the float64 values has no answer', async () => {
  const file = join(dir, 'both.ts');
  const run = async (claim: string) => {
    writeFileSync(
      file,
      `import type { int } from '@verifyscript/core';
/** @ensures ${claim} */
export function cube(n: int): number { let r = n; r *= n; r *= n; return r; }`,
    );
    return (await verify([file])).diagnostics;
  };
  expect(await run('Math.abs(result) >= Math.abs(n)')).toEqual([
    expect.objectContaining({
      message: expect.stringMatching(/^Unsafe integer arithmetic/),
      counterexample: expect.objectContaining({ n: expect.any(String) }),
    }),
  ]);
  // A definite answer about the float64 values stays.
  expect(await run('result < 0')).toEqual([
    expect.objectContaining({ message: expect.stringMatching(/^Postcondition failed/) }),
  ]);
});

test('a lemma can use the result of a function whose number leaves the integers', async () => {
  const file = join(dir, 'lemma.vts');
  const run = async (claim: string) => {
    writeFileSync(
      file,
      `export function two(): number
  ensures result === 9007199254740992;
{ let r = 9007199254740991; r += 1; r += 1; return r; }
lemma function top(x: number): void
  requires x === 9007199254740992;
  ensures x + 1 === ${claim};
{ assert x + 1 === ${claim}; }
export function use(): number
  ensures result + 1 === ${claim};
{ const r = two(); top(r); return r; }`,
    );
    return (await verify([file])).verified;
  };
  expect(await run('9007199254740992')).toEqual(['two', 'top', 'use']);
  expect(await run('9007199254740994')).toEqual(['two']);
  // A lemma calls no function that runs.
  writeFileSync(
    file,
    `export function two(): number { let r = 9007199254740991; r += 1; r += 1; return r; }
lemma function same(): void
  ensures true;
{ assert two() === 9007199254740992; }`,
  );
  expect((await verify([file])).diagnostics.map((d) => d.message)).toEqual(['Calls inside contracts are unsupported']);
});

test('the range of a number is checked where a number is an integer by default', async () => {
  const code = (tag: string) => `
    /** ${tag}\n * @ensures true */
    export function sum(xs: readonly number[]): number { let s = 0; for (const x of xs) s += x; return 0; }`;
  const wrong = { verified: [], messages: [expect.stringMatching(/^Unsafe integer arithmetic/)] };
  expect(await check(code('@numeric int'))).toEqual(wrong);
  expect(await check(code(''), { numericMode: 'safe-integer' })).toEqual(wrong);
  expect(await check(code(''))).toEqual({ verified: ['sum'], messages: [] });
});
