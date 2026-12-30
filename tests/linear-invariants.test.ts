// Loops whose proof needs a linear relation between the counter and another local that the contract does not
// mention (issue #502). Each accepted program has a wrong twin, which is rejected and really breaks its contract in Node.
import { expect, test } from 'vitest';
import { checker, evaluate } from './adversarial-helpers.js';

const check = checker('verifyscript-linear-invariants-');

// oxlint-disable-next-line typescript/no-explicit-any -- one harness for bigint and number fixtures
type Holds = (result: any, ...args: any[]) => boolean;

interface Case {
  name: string;
  /** The program, with `fn` exported. */
  right: string;
  /** Replacements in `right` that each give a wrong program, with its contract if that is what changes. */
  wrong: [from: string, to: string, holds?: Holds, args?: bigint[] | number[]][];
  /** Arguments that the precondition allows, for which every wrong program breaks its contract. */
  args: bigint[] | number[];
  /** The postcondition of `right`. */
  holds: Holds;
}

const cases: Case[] = [
  {
    name: 'counts a bigint down to zero',
    right: `
/** @param {bigint} n
 *  @returns {bigint}
 *  @requires n >= 0n
 *  @ensures result === 3n * n */
export function fn(n) {
  let i = n;
  let s = 0n;
  while (i > 0n) {
    s = s + 3n;
    i = i - 1n;
  }
  return s;
}`,
    wrong: [
      ['s = s + 3n', 's = s + 2n'],
      ['result === 3n * n', 'result === 3n * n + 1n', (r, n) => r === 3n * n + 1n],
      ['let s = 0n', 'let s = 1n'],
    ],
    args: [4n],
    holds: (r, n) => r === 3n * n,
  },
  {
    name: 'counts an int down with -- and +=',
    right: `
/** @param {int} n
 *  @returns {int}
 *  @requires 0 <= n && n <= 1000
 *  @ensures result === 3 * n */
export function fn(n) {
  /** @type {int} */
  let s = 0;
  /** @type {int} */
  let i = n;
  while (i > 0) {
    s += 3;
    i--;
  }
  return s;
}`,
    wrong: [
      ['s += 3', 's += 4'],
      ['result === 3 * n', 'result === 3 * n - 1', (r, n) => r === 3 * n - 1],
    ],
    args: [5],
    holds: (r, n) => r === 3 * n,
  },
  {
    name: 'reads the limit on the left of the guard',
    right: `
/** @param {bigint} n
 *  @returns {bigint}
 *  @requires n >= 0n
 *  @ensures result === 7n * n */
export function fn(n) {
  let i = n;
  let s = 0n;
  while (0n < i) {
    i -= 1n;
    s += 7n;
  }
  return s;
}`,
    wrong: [['s += 7n', 's += 6n']],
    args: [3n],
    holds: (r, n) => r === 7n * n,
  },
  {
    name: 'counts down while the counter is at least one',
    right: `
/** @param {bigint} n
 *  @returns {bigint}
 *  @requires n >= 0n
 *  @ensures result === -2n * n */
export function fn(n) {
  let i = n;
  let s = 0n;
  while (i >= 1n) {
    s = s - 2n;
    i = i - 1n;
  }
  return s;
}`,
    wrong: [
      ['s = s - 2n', 's = s + 2n'],
      ['i >= 1n', 'i >= 2n'],
    ],
    args: [3n],
    holds: (r, n) => r === -2n * n,
  },
  {
    name: 'counts down until the counter is zero',
    right: `
/** @param {bigint} n
 *  @returns {bigint}
 *  @requires n >= 0n
 *  @ensures result === 3n * n */
export function fn(n) {
  let i = n;
  let s = 0n;
  while (i !== 0n) {
    s = s + 3n;
    i = i - 1n;
  }
  return s;
}`,
    wrong: [['s = s + 3n', 's = s + 4n']],
    args: [2n],
    holds: (r, n) => r === 3n * n,
  },
  {
    name: 'counts up to and including the limit',
    right: `
/** @param {bigint} n
 *  @returns {bigint}
 *  @requires n >= 0n
 *  @ensures result === 2n * n */
export function fn(n) {
  let s = 0n;
  for (let i = 1n; i <= n; i++) {
    s += 2n;
  }
  return s;
}`,
    wrong: [
      ['let i = 1n', 'let i = 0n'],
      ['s += 2n', 's += 3n'],
    ],
    args: [3n],
    holds: (r, n) => r === 2n * n,
  },
  {
    name: 'counts from one parameter to another',
    right: `
/** @param {bigint} a
 *  @param {bigint} b
 *  @returns {bigint}
 *  @requires a <= b
 *  @ensures result === 2n * (b - a) */
export function fn(a, b) {
  let s = 0n;
  for (let i = a; i < b; i++) {
    s += 2n;
  }
  return s;
}`,
    wrong: [
      ['s += 2n', 's += 1n'],
      ['result === 2n * (b - a)', 'result === 2n * b', (r, _a, b) => r === 2n * b],
    ],
    args: [2n, 5n],
    holds: (r, a, b) => r === 2n * b - 2n * a,
  },
  {
    name: 'starts the sum at a parameter',
    right: `
/** @param {bigint} base
 *  @param {bigint} n
 *  @returns {bigint}
 *  @requires n >= 0n
 *  @ensures result === base + 3n * n */
export function fn(base, n) {
  let i = n;
  let s = base;
  while (i > 0n) {
    s = s + 3n;
    i = i - 1n;
  }
  return s;
}`,
    wrong: [['let s = base', 'let s = 0n']],
    args: [10n, 2n],
    holds: (r, base, n) => r === base + 3n * n,
  },
  {
    name: 'steps the counter by two',
    right: `
/** @param {bigint} n
 *  @returns {bigint}
 *  @requires n >= 0n && n % 2n === 0n
 *  @ensures 2n * result === 5n * n */
export function fn(n) {
  let i = n;
  let s = 0n;
  while (i > 0n) {
    s += 5n;
    i -= 2n;
  }
  return s;
}`,
    wrong: [['n >= 0n && n % 2n === 0n', 'n >= 0n', undefined, [3n]]],
    args: [4n],
    holds: (r, n) => 2n * r === 5n * n,
  },
  {
    name: 'keeps the sum of two counters',
    right: `
/** @param {bigint} x
 *  @param {bigint} y
 *  @returns {bigint}
 *  @requires y >= 0n
 *  @ensures result === x + y */
export function fn(x, y) {
  let a = x;
  let b = y;
  while (b > 0n) {
    a = a + 1n;
    b = b - 1n;
  }
  return a;
}`,
    wrong: [['a = a + 1n', 'a = a + 2n']],
    args: [1n, 2n],
    holds: (r, x, y) => r === x + y,
  },
  {
    name: 'allows a start below the limit, where no iteration runs',
    right: `
/** @param {bigint} n
 *  @returns {bigint}
 *  @ensures result === (n > 0n ? 3n * n : 0n) */
export function fn(n) {
  let i = n;
  let s = 0n;
  while (i > 0n) {
    s = s + 3n;
    i = i - 1n;
  }
  return s;
}`,
    wrong: [['(n > 0n ? 3n * n : 0n)', '3n * n', (r, n) => r === 3n * n]],
    args: [-2n],
    holds: (r, n) => r === (n > 0n ? 3n * n : 0n),
  },
  {
    name: 'relates three locals to the counter',
    right: `
/** @param {bigint} n
 *  @returns {bigint}
 *  @requires n >= 0n
 *  @ensures result === 4n * n */
export function fn(n) {
  let i = n;
  let p = 0n;
  let q = 0n;
  let r = 100n;
  while (i > 0n) {
    p += 2n;
    q += 3n;
    r -= 1n;
    i -= 1n;
  }
  return p + q + r - 100n;
}`,
    wrong: [['r -= 1n', 'r -= 2n']],
    args: [2n],
    holds: (r, n) => r === 4n * n,
  },
  {
    name: 'multiplies by adding a parameter',
    right: `
/** @param {bigint} a
 *  @param {bigint} n
 *  @returns {bigint}
 *  @requires n >= 0n
 *  @ensures result === a * n */
export function fn(a, n) {
  let r = 0n;
  let i = n;
  while (i > 0n) {
    r = r + a;
    i = i - 1n;
  }
  return r;
}`,
    wrong: [
      ['r = r + a', 'r = r - a'],
      ['result === a * n', 'result === a * n + a', (r, a, n) => r === a * n + a],
    ],
    args: [3n, 2n],
    holds: (r, a, n) => r === a * n,
  },
  {
    name: 'uses the sum after the loop',
    right: `
/** @param {int} n
 *  @returns {int}
 *  @requires 0 <= n && n <= 1000
 *  @ensures result === 3 * n + 1 */
export function fn(n) {
  /** @type {int} */
  let s = 0;
  for (let i = 0; i < n; i++) s += 3;
  return s + 1;
}`,
    wrong: [['s += 3', 's += 2']],
    args: [4],
    holds: (r, n) => r === 3 * n + 1,
  },
];

test.each(cases)('$name', async ({ right, wrong, args, holds }) => {
  const report = await check(right);
  expect(report.diagnostics).toEqual([]);
  expect(report.verified).toEqual(['fn']);
  expect(holds(evaluate(right, 'fn').fn(...args), ...args)).toBe(true);
  for (const [from, to, promised = holds, input = args] of wrong) {
    const source = right.replace(from, to);
    expect(source).not.toBe(right);
    const twin = await check(source);
    expect(twin.verified).toEqual([]);
    expect(twin.diagnostics.length).toBeGreaterThan(0);
    // The twin breaks what its contract promises for these arguments.
    expect(promised(evaluate(source, 'fn').fn(...input), ...input)).toBe(false);
  }
});

// What breaks the relation is a write that the guess does not see as a constant step.
const body = (loop: string, post = 'result === 3n * n') => `
/** @param {bigint} n
 *  @returns {bigint}
 *  @requires n >= 0n
 *  @ensures ${post} */
export function fn(n) {
  let i = n;
  let s = 0n;
  ${loop}
  return s;
}`;

test.each([
  ['a continue before the step', 'while (i > 0n) { i = i - 1n; if (i === 5n) continue; s = s + 3n; }', 7n],
  ['a break', 'while (i > 0n) { if (i === 5n) break; s = s + 3n; i = i - 1n; }', 6n],
  ['an inner loop', 'while (i > 0n) { s = s + 3n; for (let j = 0n; j < 2n; j++) s = s + 1n; i = i - 1n; }', 1n],
  ['a second write', 'while (i > 0n) { s = s + 3n; i = i - 1n; s = s + 1n; }', 1n],
  ['a write in a branch', 'while (i > 0n) { s = s + 3n; if (s > 10n) s = s + 1n; i = i - 1n; }', 4n],
  ['a local of the same name', 'while (i > 0n) { { let s = 5n; s = s + 3n; } i = i - 1n; }', 1n],
  ['a step that grows', 'while (i > 0n) { s = s + i; i = i - 1n; }', 3n],
])('rejects a wrong sum with %s', async (_name, loop, n) => {
  const source = body(loop);
  const report = await check(source);
  expect(report.verified).toEqual([]);
  expect(report.diagnostics.length).toBeGreaterThan(0);
  expect(evaluate(source, 'fn').fn(n)).not.toBe(3n * n);
});

test('a counter that can start past the limit of !== is rejected', async () => {
  const source = body('while (i !== 0n) { s = s + 3n; i = i - 1n; }').replace(' *  @requires n >= 0n\n', '');
  expect(source).not.toContain('@requires');
  const report = await check(source);
  expect(report.verified).toEqual([]);
  expect(report.diagnostics[0]?.message).toBe('Supply an explicit loop invariant (Loop invariant failed on entry)');
});

test('a second conditional decrement invalidates an exact sum', async () => {
  const report = await check(body('while (i > 0n) { s = s + 3n; i = i - 1n; if (s > 10n) i = i - 1n; }'));
  expect(report.verified).toEqual([]);
  expect(report.diagnostics[0]?.message).toMatch(/^Postcondition failed/);
});

test('an int sum that can leave the safe integers is rejected', async () => {
  const source = `
/** @param {int} n
 *  @returns {int}
 *  @requires n >= 0
 *  @ensures result === 4503599627370496 * n */
export function fn(n) {
  /** @type {int} */
  let i = n;
  /** @type {int} */
  let s = 0;
  while (i > 0) { s = s + 4503599627370496; i = i - 1; }
  return s;
}`;
  const report = await check(source);
  expect(report.verified).toEqual([]);
  expect(report.diagnostics[0]?.message).toMatch(/^Unsafe integer arithmetic/);
  // Past 2^53 the sum is rounded.
  expect(Number.isSafeInteger(evaluate(source, 'fn').fn(3))).toBe(false);
});

// A sum of binary64 values is rounded, so a plain number gets no relation and no inferred guard.
test.each([
  ['{number}', '{number}', '0.1 * n', '0.1', 8],
  ['{number}', '{number}', '3 * n', '3', 2.5],
])('a %s counter with a %s sum is not verified', async (counter, sum, post, step, n) => {
  const source = `
/** @param ${counter} n
 *  @returns ${sum}
 *  @requires n >= 0
 *  @ensures result === ${post} */
export function fn(n) {
  let i = n;
  let s = 0;
  while (i > 0) { s = s + ${step}; i = i - 1; }
  return s;
}`;
  const report = await check(source);
  expect(report.verified).toEqual([]);
  expect(report.diagnostics.length).toBeGreaterThan(0);
  expect(evaluate(source, 'fn').fn(n)).not.toBe(Number(step) * n);
});

test.each([
  ['s += i; i--;', '2n*s === n*(n+1n)'],
  ['i--; s += i;', '2n*s === n*(n-1n)'],
  ['s += 3n; i--; s += 4n;', 's === 7n*n'],
  ['if(i === 3n) s += 2n; else s += 4n; i--;', '2n*n <= s && s <= 4n*n'],
  ['i--; if(i === 3n) continue; s += 4n;', '0n <= s && s <= 4n*n'],
])('checks accumulated steps in %s', async (steps, claim) => {
  const loop = 'while(i>0n){' + steps + '}';
  const contract = claim.replaceAll('s', 'result');
  expect((await check(body(loop, contract))).diagnostics).toEqual([]);
  const wrong = body(loop, contract).replace('return s;', 'return s+100n;');
  expect((await check(wrong)).verified).toEqual([]);
});

test('sums a rising int counter from zero', async () => {
  const source = `/** @param {int} n
   * @returns {int}
   * @requires 0 <= n && n <= 100
   * @ensures 2 * result === n * (n - 1) */
  export function fn(n) {
    /** @type {int} */
    let s = 0;
    /** @type {int} */
    let i = 0;
    while(i < n) { s += i; i++; }
    return s;
  }`;
  expect((await check(source)).diagnostics).toEqual([]);
  expect((await check(source.replace('s += i; i++;', 'i++; s += i;'))).verified).toEqual([]);
});

test.each([
  ['+= 0.1', '>=', '-= 0.1'],
  ['-= 0.2', '<=', '+= 0.2'],
])('a rounded sum with step %s keeps a weak bound against its start', async (step, order, wrong) => {
  const source = `/** @param {int} n
 * @param {number} x
 * @returns {number}
 * @requires n >= 0 && x >= 0
 * @ensures result ${order} x */
export function fn(n, x) {
  /** @type {int} */
  let i=n;
  let s=x;
  while (i>0) { s ${step}; i--; }
  return s;
}`;
  const options = { isolated: true, numericMode: 'float64', queryResourceLimit: 100_000 } as const;
  expect((await check(source, options)).verified).toEqual(['fn']);
  const reversed = source.replace(step, wrong);
  expect((await check(reversed, options)).verified).toEqual([]);
  const value = evaluate(reversed, 'fn').fn(1, 1);
  expect(order === '>=' ? value < 1 : value > 1).toBe(true);
  const conditional = source.replace('s ' + step, 'if (i > 1) s ' + step);
  expect((await check(conditional, options)).verified).toEqual(['fn']);
  const reset = conditional.replace('i--;', 'else s ' + wrong + '; i--;');
  expect((await check(reset, options)).verified).toEqual([]);
  expect((await check(source.replace(' && x >= 0', ''), options)).verified).toEqual([]);
  const strict = source.replace('n >= 0', 'n > 0').replace(order + ' x', order[0] + ' x');
  expect((await check(strict, options)).verified).toEqual([]);
  expect(evaluate(strict, 'fn').fn(1, Number.MAX_VALUE)).toBe(Number.MAX_VALUE);
});

test.each([
  ['i--; i--;', '3n * n <= 2n * result && 2n * result <= 3n * (n + 1n)'],
  ['if(i === 3n) i--; else i -= 1n;', 'result === 3n * n'],
  ['if(i === 3n) { i--; continue; } i--;', 'result === 3n * n'],
])('sums a countdown with equal progress on each path: %s', async (steps, claim) => {
  const right = body('while(i > 0n) {s += 3n; ' + steps + '}', claim);
  expect((await check(right)).diagnostics).toEqual([]);
  const wrong = right.replace('s += 3n', 's += 5n');
  expect((await check(wrong)).verified).toEqual([]);
  expect(evaluate(wrong, 'fn').fn(4n)).not.toBe(evaluate(right, 'fn').fn(4n));
});

test('a rising counter can advance by two smaller increments', async () => {
  const source = body('while(i < n) { s += 1n; i++; i++; }', 'n <= 2n * result && 2n * result <= n + 1n').replace(
    'let i = n',
    'let i = 0n',
  );
  expect((await check(source)).diagnostics).toEqual([]);
  expect((await check(source.replace('i++; i++;', 'i++;'))).verified).toEqual([]);
});

test.each([
  ['s += 2n*i - 1n; i--;', 'result === n*n'],
  ['i--; s += i*2n + 1n;', 'result === n*n'],
  ['s -= 3n*(i-1n); i--;', '2n*result === -3n*n*(n-1n)'],
  ['s += 5n - i; i--;', '2n*result === (9n-n)*n'],
  ['i--; s += 2n*i; i--;', '2n*result === n*n || 2n*result === n*n-1n'],
])('infers an arithmetic series for %s', async (step, claim) => {
  const source = body('while (i > 0n) {' + step + '}', claim);
  expect((await check(source)).diagnostics).toEqual([]);
  expect((await check(source.replace('return s;', 'return s+1n;'))).verified).toEqual([]);
});

test('sums odd integers under a safe int limit', async () => {
  const source = `/** @param {int} n
 * @returns {int}
 * @requires 0 <= n && n <= 100
 * @ensures result === n * n */
export function fn(n) {
  /** @type {int} */
  let i = n;
  /** @type {int} */
  let s = 0;
  while (i > 0) { s += 2 * i - 1; i--; }
  return s;
}`;
  expect((await check(source)).diagnostics).toEqual([]);
  expect((await check(source.replace('2 * i - 1', '2 * i + 1'))).verified).toEqual([]);
});

test.each([
  ['i > 0n', 'i--; if (i > 3n) i--;', 'result >= -1n && result <= 0n'],
  ['0n < i', 'if (i === 1n) { i -= 2n; continue; } i--;', 'result >= -1n && result <= 0n'],
  ['i < 10n', 'if (i === 9n) i += 3n; else i++;', 'result >= 10n && result <= 12n'],
])('bounds unequal advances under %s with %s', async (guard, steps, claim) => {
  const source = body('while (' + guard + ') { ' + steps + ' }', claim)
    .replace('let s = 0n;', '')
    .replace('return s;', 'return i;')
    .replace('n >= 0n', 'n >= 0n && n <= 10n');
  expect((await check(source)).diagnostics).toEqual([]);
  expect((await check(source.replace(claim, 'result === 42n'))).verified).toEqual([]);
});

test('a counter that can stall or pass an equality guard needs a proof', async () => {
  for (const loop of ['while(i > 0n){ if(i > 1n) i--; }', 'while(i !== 0n){ if(i === 1n) i -= 2n; else i--; }']) {
    expect((await check(body(loop, 'true'))).verified).toEqual([]);
  }
});
