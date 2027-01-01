import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, describe, expect, test } from 'vitest';
import { compile, verify } from '../packages/core/src/verify.js';
import { expectProofPair } from './proof-pair.js';

test('a for loop can return from the body without a condition', async () => {
  await expectProofPair({
    source: `/** @requires Number.isInteger(maximum) && 1 <= maximum && maximum <= 1000
 * @ensures target: result >= maximum */
export function subject(maximum: number): number {
  /** @invariant Number.isInteger(value) && 1 <= value && value <= 1000
   * @decreases 1000 - value */
  for (let value = 1; ; value++) if (value >= maximum) return value;
}`,
    property: 'result >= maximum',
    replacement: 'result > maximum',
    witness: { maximum: expect.any(String) },
  });
});

test('a continue executes comma-separated updates from left to right', async () => {
  await expectProofPair({
    source: `/** @ensures target: result === 2 */
export function subject(): number {
  let j = -1;
  /** @invariant 0 <= i && i <= 3 && j === i - 1
   * @decreases 3 - i */
  for (let i = 0; i < 3; j = i, i++) continue;
  return j;
}`,
    property: 'result === 2',
    replacement: 'result === 3',
    witness: { $result: '2' },
  });
});

test('the previous index is assigned before advancing the counter', async () => {
  const body = `/**
 * @param {readonly number[]} values
 * @returns {number}
 * @ensures target: values.length > 0 || result === 0
 */
export function changes(values) {
  let count = 0;
  for (let i = 0, j = values.length - 1; i < values.length; j = i, i += 1) {
    if (values[i] !== values[j]) count += 1;
  }
  return count;
}`;
  const run = (source: string) => verify([fixture(source, 'js')], { isolated: true });
  expect(await run(body)).toMatchObject({ verified: ['changes'], diagnostics: [] });
  expect((await run(body.replace('=== 0', '!== 0'))).diagnostics).toMatchObject([
    {
      line: 4,
      clause: 'target',
      message: expect.stringMatching(/^Postcondition failed/),
      counterexample: { 'values.length': '0' },
    },
  ]);
});

// Counted for loops lower to `let i = a; while (test) { body; update }` and
// for...of loops to a hidden index loop. Each counterexample below would pass
// if that lowering were wrong.
const dir = mkdtempSync(join(tmpdir(), 'verifyscript-for-'));
afterAll(() => rmSync(dir, { recursive: true, force: true }));
let id = 0;
function fixture(text: string, ext = 'ts') {
  const file = join(dir, 'input' + ++id + '.' + ext);
  writeFileSync(file, text);
  return file;
}
const prelude = "import { decreases, ensures, forall, invariant, requires } from '@verifyscript/core';\n";
async function check(body: string) {
  const report = await verify([fixture(prelude + body)], { numericMode: 'safe-integer' });
  return {
    verified: report.verified,
    diagnostics: report.diagnostics.map(({ line, column, message }) => ({ line, column, message })),
  };
}

test.each([
  ['', "['-', '_', ' ']", 'includes'],
  ["const BLOCKED: readonly string[] = ['.local/share'];", 'BLOCKED', 'startsWith'],
  ["export const BLOCKED = Object.freeze(['a', 'b']);", 'BLOCKED', 'startsWith'],
])('visits each element of %s %s', async (declaration, source, method) => {
  await expectProofPair({
    source: `${declaration}
/** @ensures target: implies(text === '', result === false) */
export function subject(text: string): boolean {
  for (const item of ${source}) {
    if (text.${method}(item)) return true;
  }
  return false;
}`,
    property: "implies(text === '', result === false)",
    replacement: "implies(text === '', result === true)",
    witness: { text: '""', $result: 'false' },
  });
});

test('a loop reads the value that the array literal saved before the body', async () => {
  await expectProofPair({
    source: `/** @ensures target: result === -1 || result === 7 */
export function subject(): number {
  let x = 7;
  for (const saved of [x, x]) {
    x = 12;
    return saved;
  }
  return -1;
}`,
    property: 'result === -1 || result === 7',
    replacement: 'result === -1',
    witness: { $result: '7' },
  });
});

test('an exported list may have changed before the loop', async () => {
  const report = await check(`export const BLOCKED: readonly string[] = ['x'];
/** @ensures true */
export function f(): string {
  for (const item of BLOCKED) return item;
  return '';
}`);
  expect(report.verified).toEqual([]);
  expect(report.diagnostics[0]?.message).toMatch(/exported/);
});

test.each([
  [
    'an unbraced for...of sums bounded elements',
    `export function f(xs: readonly number[]): number {
      requires(xs.length < 1000 && xs.every((x) => 0 <= x && x < 1000));
      let s = 0;
      for (const x of xs) s += x;
      return s;
    }`,
  ],
  [
    'an unbraced while advances the counter',
    `export function f(xs: readonly number[]): number {
      ensures((r: number) => r === xs.length);
      let i = 0;
      while (i < xs.length) i++;
      return i;
    }`,
  ],
  [
    'an unbraced counted loop contains an unbraced if',
    `export function f(xs: readonly number[]): number {
      ensures((r: number) => -1 <= r && r < xs.length);
      for (let i = 0; i < xs.length; i++) if (xs[i] === 3) return i;
      return -1;
    }`,
  ],
  [
    'a canonical scan infers its bounds and progress',
    `export function f(xs: readonly number[]): number {
      ensures((r: number) => -1 <= r && r < xs.length);
      for (let i = 0; i < xs.length; i++) {
        if (xs[i] === 3) return i;
      }
      return -1;
    }`,
  ],
  [
    'the update runs after the body',
    `export function f(n: number): number {
      requires(n >= 0);
      let last = -1;
      for (let i = 0; i < n; i++) {
        invariant(0 <= i && i <= n && last === i - 1);
        last = i;
      }
      return last;
    }`,
  ],
  [
    'a stride infers its remainder',
    `export function f(xs: readonly number[]): number {
      requires(xs.length % 3 === 0);
      let t = 0;
      for (let i = 0; i < xs.length; i += 3) {
        if (xs[i + 2] === 0) t = 1;
      }
      return t;
    }`,
  ],
  [
    'a bigint counter counts down with explicit clauses',
    `export function f(n: bigint): bigint {
      requires(n >= 0n);
      let t = 0n;
      for (let i = n; i > 0n; i--) {
        invariant(0n <= i && i <= n);
        decreases(i);
        t += i;
      }
      return t;
    }`,
  ],
  [
    'a counter reaches MAX_SAFE_INTEGER without overflow',
    `export function f(): number {
      for (let i = 0; i < 9007199254740991; i++) {}
      return 0;
    }`,
  ],
  [
    'sequential and nested loops reuse names',
    `export function f(xs: readonly bigint[], ys: readonly bigint[]): bigint {
      let t = 0n;
      for (let i = 0; i < xs.length; i++) {}
      for (let i = 0; i < xs.length; i++) {
        for (const [j, y] of ys.entries()) {
          t += xs[i] * y;
        }
      }
      for (const x of xs) {
        for (const y of ys) {
          t += x * y;
        }
      }
      return t;
    }`,
  ],
  [
    'for...of entries bound the index so invariants can use it',
    `export function f(xs: readonly number[]): number {
      requires(xs.length <= 1000 && forall(0, xs.length, (j) => 0 <= xs[j] && xs[j] <= 100));
      ensures((r: number) => 0 <= r && r <= 100 * xs.length);
      let t = 0;
      for (const [i, x] of xs.entries()) {
        invariant(0 <= t && t <= 100 * i);
        t += x;
      }
      return t;
    }`,
  ],
  [
    'for...of visits a mapped const array and calls a callback on its element',
    `export function f(xs: readonly number[]): number {
      requires(xs.every((x) => 0 <= x && x <= 10));
      const ys = xs.map((x) => x + 1);
      let c = 0;
      for (const [i, y] of ys.entries()) {
        invariant(0 <= c && c <= i);
        if (ys.some((z) => z === y)) c++;
      }
      return c;
    }`,
  ],
])('verifies when %s', async (_, body) => {
  expect((await check(body)).diagnostics).toEqual([]);
});

test.each([
  [
    'an out-of-bounds read inside an unbraced loop',
    `export function f(xs: readonly number[]): number {
      for (let i = 0; i < xs.length; i++)
        if (xs[i + 1] === 3) return i;
      return -1;
    }`,
    { line: 4, column: 13, message: 'Array index out of bounds' },
  ],
  [
    'reading xs[i] under i <= xs.length',
    `export function f(xs: readonly number[]): number {
      for (let i = 0; i <= xs.length; i++) {
        invariant(0 <= i && i <= xs.length + 1);
        decreases(xs.length + 1 - i);
        if (xs[i] === 3) return i;
      }
      return -1;
    }`,
    { line: 6, column: 13, message: 'Array index out of bounds' },
  ],
  [
    'a loop without an update',
    `export function f(n: number): number {
      requires(n >= 0);
      for (let i = 0; i < n; ) {}
      return 0;
    }`,
    {
      line: 4,
      column: 23,
      message: 'Supply an explicit loop decreases clause (Loop measure did not strictly decrease)',
    },
  ],
  [
    'an invariant that holds only if the update ran first',
    `export function f(n: number): number {
      requires(n >= 0);
      let last = 0;
      for (let i = 0; i < n; i++) {
        invariant(0 <= i && i <= n && last === i);
        last = i;
      }
      return last;
    }`,
    { line: 6, column: 19, message: 'Loop invariant not preserved' },
  ],
  [
    'an early return that breaks the postcondition',
    `export function f(xs: readonly number[]): number {
      ensures((r: number) => r === -1 || (0 <= r && r < xs.length));
      for (let i = 0; i < xs.length; i++) {
        if (xs[i] === 3) return i + 1;
      }
      return -1;
    }`,
    {
      line: 3,
      column: 30,
      message: 'Postcondition failed. No inferred invariant proves it. Write an invariant for the loop at line 4',
    },
  ],
  [
    'an update past MAX_SAFE_INTEGER',
    `export function f(): number {
      for (let i = 0; i <= 9007199254740991; i++) {
        invariant(0 <= i && i <= 9007199254740991);
        decreases(9007199254740991 - i);
      }
      return 0;
    }`,
    { line: 3, column: 46, message: 'Unsafe integer arithmetic' },
  ],
  [
    'a wrong for...of sum invariant',
    `export function f(xs: readonly number[]): number {
      requires(xs.length <= 1000 && forall(0, xs.length, (j) => 0 <= xs[j] && xs[j] <= 100));
      let t = 0;
      for (const [i, x] of xs.entries()) {
        invariant(0 <= t && t <= 99 * i);
        t += x;
      }
      return t;
    }`,
    { line: 6, column: 19, message: 'Loop invariant not preserved' },
  ],
  [
    'a for...of sum that can overflow',
    `export function f(xs: readonly number[]): number {
      let t = 0;
      for (const x of xs) {
        t += x;
      }
      return t;
    }`,
    {
      line: 5,
      column: 9,
      message: 'Unsafe integer arithmetic. No inferred invariant proves it. Write an invariant for the loop at line 4',
    },
  ],
  [
    'a nested loop whose inner index escapes the outer bound',
    `export function f(xs: readonly number[]): number {
      let t = 0;
      for (let i = 0; i < xs.length; i++) {
        for (let j = 0; j <= i; j++) {
          invariant(0 <= j && j <= i + 1);
          decreases(i + 1 - j);
          if (xs[j + 1] === 0) t = 1;
        }
      }
      return t;
    }`,
    {
      line: 8,
      column: 15,
      message: 'Array index out of bounds. No inferred invariant proves it. Write an invariant for the loop at line 4',
    },
  ],
  [
    'a callback decrement the invariant forbids',
    `export function f(xs: readonly number[]): number {
      requires(xs.every((x) => 0 <= x && x <= 10));
      const ys = xs.map((x) => x + 1);
      let c = 0;
      for (const y of ys) {
        invariant(c >= 0);
        if (ys.every((z) => z <= y)) c = c - 1;
      }
      return c;
    }`,
    { line: 7, column: 19, message: 'Loop invariant not preserved' },
  ],
])('rejects %s', async (_, body, diagnostic) => {
  const report = await check(body);
  expect(report.verified).toEqual([]);
  expect(report.diagnostics).toContainEqual(diagnostic);
});

test.each([
  [
    'for (const k in xs) {}',
    'for...in is unsupported, because it also visits inherited fields. Name the fields, or use for...of over Object.keys or a readonly array',
  ],
  ['for (const x of [1, , 2]) {}', 'Arrays with holes are unsupported. Write a value for every element'],
  ['for (let x of xs) {}', 'Expected for (const x of xs) or for (const [i, x] of xs.entries())'],
  ['for (const [i] of xs.entries()) {}', 'Expected for (const [i, x] of xs.entries()) over a readonly array'],
  ['for (const x of xs) { invariant(x >= 0); }', "Unknown or unsupported variable 'x'"],
  ['for (const x of xs) invariant(x >= 0);', "Unknown or unsupported variable 'x'"],
  [
    'for (let i = 0; ; i++) {}',
    'Unsupported loop. Add /** @invariant ... @decreases ... */ directly before it, or start the body with invariant(...) followed by decreases(...)',
  ],
  ['for (n++; n < 2; n++) {}', 'Expected a let declaration or an assignment such as i = 0 in the for initializer'],
  ['for (let i = 0; i < 2; f(xs)) {}', 'Expected an update such as i++, i--, i += c or i -= c'],
])('rejects %s', async (loop, message) => {
  const report = await check(`export function f(xs: readonly number[]): number {
      let n = 0;
      ${loop}
      return n;
    }`);
  expect(report.diagnostics.map((d) => d.message)).toEqual([message]);
});

describe('a counter that is declared above the loop', () => {
  // Isolated mode reads a plain JavaScript file and treats numbers as binary64 unless they only count.
  const run = async (claim: string, body: string, types = '@param {readonly number[]} xs') => {
    const file = fixture(
      `/** ${types}\n * @returns {number}\n * @ensures ${claim}\n */\nexport function f(xs) {\n${body}\n}\n`,
      'js',
    );
    const { verified, diagnostics } = await verify([file], { isolated: true });
    return diagnostics.length ? diagnostics.map((d) => d.message.split('. ')[0]) : verified;
  };
  const search = 'let i;\nfor (i = 0; i < xs.length; i++) if (xs[i] === 3) break;\nreturn i;';

  test.each([
    ['keeps its last value', 'result === xs.length', 'let i;\nfor (i = 0; i < xs.length; i++) {}\nreturn i;'],
    ['keeps its value after a break', '0 <= result && result <= xs.length', search],
    ['points at the element that stopped the loop', 'result === xs.length || xs[result] === 3', search],
    ['is one of several', 'result === xs.length', 'let i, n;\nfor (i = 0, n = xs.length; i < n; i++) {}\nreturn i;'],
    ['had another value', 'result === xs.length', 'let i = 7;\nfor (i = 0; i < xs.length; i++) {}\nreturn i;'],
    [
      'is a var that two loops use',
      'result === xs.length',
      'var i;\nfor (i = 0; i < 2; i++) {}\nfor (i = 0; i < xs.length; i++) {}\nreturn i;',
    ],
    [
      'counts an inner loop',
      'result === 2',
      'let i, j;\nfor (i = 0; i < 2; i++) for (j = 0; j < xs.length; j++) if (j > 2) break;\nreturn i;',
    ],
  ])('%s', async (_, claim, body) => {
    expect(await run(claim, body)).toEqual(['f']);
  });

  test.each([
    [
      'the last value is not the last index',
      'result === xs.length - 1',
      'let i;\nfor (i = 0; i < xs.length; i++) {}\nreturn i;',
    ],
    ['a break can stop the loop early', 'result === xs.length', search],
    ['the loop starts again', 'result === 7', 'let i = 7;\nfor (i = 0; i < xs.length; i++) {}\nreturn i;'],
  ])('fails because %s', async (_, claim, body) => {
    expect(await run(claim, body)).toEqual(['Postcondition failed']);
  });

  test('is a bigint', async () => {
    const body = 'let i;\nfor (i = 0n; i < xs; i++) {}\nreturn i === xs ? 1 : 0;';
    const types = '@param {bigint} xs\n * @requires xs >= 0n';
    expect(await run('result === 1', body, types)).toEqual(['f']);
    expect(await run('result === 0', body, types)).toEqual(['Postcondition failed']);
  });

  test('is undefined where no assignment has run', async () => {
    const body = 'let i;\nconst unset = i === undefined;\ni = 4;\nreturn unset ? 1 : 0;';
    expect(await run('result === 1', body)).toEqual(['f']);
    expect(await run('result === 0', body)).toEqual(['Postcondition failed']);
    const maybe = 'let i;\nif (xs.length > 2) i = 4;\nreturn i === undefined ? 1 : 0;';
    expect(await run('result === 0', maybe)).toEqual(['Postcondition failed']);
  });

  test('can hold a fraction or a missing value', async () => {
    expect(await run('result === 1', 'let i;\ni = 0.5;\nreturn i + i;')).toEqual(['f']);
    expect(await run('result === 1', 'let i;\ni = 0;\ni = 0.5;\nreturn i;')).toEqual(['Postcondition failed']);
  });
});

test('native clauses attach to for loops and the emitted JavaScript keeps them', async () => {
  const path = fixture(
    `export function sum(xs: readonly number[]): number
  requires xs.length <= 1000 && forall(0, xs.length, j => 0 <= xs[j] && xs[j] <= 100);
  ensures 0 <= result && result <= 100 * xs.length;
{
  let t = 0;
  for (const [i, x] of xs.entries())
    invariant 0 <= t && t <= 100 * i;
  {
    t += x;
  }
  return t;
}

export function evens(n: number): number
  requires 0 <= n && n <= 1000;
  ensures result <= n;
{
  let c = 0;
  for (let i = 0; i < n; i += 2)
    invariant 0 <= i && i - 1 <= n && i % 2 === 0;
    invariant 0 <= c && 2 * c <= i;
    decreases n - i;
  {
    c++;
  }
  return c;
}

export function positives(xs: readonly bigint[]): bigint
  ensures result >= 0n;
{
  let c = 0n;
  for (const x of xs)
    invariant c >= 0n;
  {
    if (x > 0n) c++;
  }
  return c;
}`,
    'vts',
  );
  const result = await compile([path], { numericMode: 'safe-integer' });
  expect(result.diagnostics).toEqual([]);
  const js = result.outputs[0]!.javascript;
  expect(js).toContain('for (const [i, x] of xs.entries())');
  expect(js).toContain('for (let i = 0; i < n; i += 2)');
  expect(js).not.toContain('invariant');
  const { sum, evens, positives } = await import('data:text/javascript,' + encodeURIComponent(js));
  expect(sum([1, 2, 3])).toBe(6);
  expect(evens(5)).toBe(3);
  expect(positives([1n, 0n, 2n])).toBe(2n);

  const wrong = await verify(
    [
      fixture(
        `export function f(n: number): number
  requires 0 <= n;
{
  let c = 0;
  for (let i = 0; i < n; i++)
    invariant 0 <= i && i <= n && c === i + 1;
  {
    c++;
  }
  return c;
}`,
        'vts',
      ),
    ],
    { numericMode: 'safe-integer' },
  );
  expect(wrong.diagnostics).toEqual([
    expect.objectContaining({ line: 6, column: 15, message: 'Loop invariant failed on entry' }),
  ]);
});

test('a loop forgets a variable that only an else branch assigns', async () => {
  const claim = (result: string) =>
    check(`export function f(n: bigint): bigint {
      ensures((r: bigint) => ${result});
      let x = 0n;
      for (let i = 0n; i < n; i++) {
        invariant(0n <= i && (x === 0n || x === 1n));
        if (i < 0n) continue;
        else x = 1n;
      }
      return x;
    }`);
  expect(await claim('r === 0n || r === 1n')).toMatchObject({ verified: ['f'], diagnostics: [] });
  expect((await claim('r === 0n')).verified).toEqual([]);
});

test('a function that changes an object counts with a variable from above the loop', async () => {
  const claim = (result: string) =>
    verify(
      [
        fixture(`/**
 * @requires Number.isSafeInteger(n) && 0 <= n && n <= 10
 * @ensures p.x === ${result}
 */
export function setCount(p: { x: number }, n: number): void {
  let i;
  /** @invariant 0 <= i && i <= n */
  for (i = 0; i < n; i++) {}
  p.x = i;
}`),
      ],
      {},
    );
  expect(await claim('n')).toMatchObject({ verified: ['setCount'], diagnostics: [] });
  expect((await claim('n + 1')).diagnostics).toEqual([expect.objectContaining({ message: 'Postcondition failed' })]);
});
