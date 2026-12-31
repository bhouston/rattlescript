// `expect` is what the CLI reports. presets.test.ts checks each one.
export const presets = [
  {
    name: 'Coupon and credit (counterexample)',
    language: 'js',
    expect: {
      message: 'Postcondition failed',
      counterexample: { price: '1', coupon: '1', credit: '1', $result: '-1' },
    },
    source: `/**
 * The amount left to pay after a coupon and store credit, in cents.
 * @param {bigint} price
 * @param {bigint} coupon
 * @param {bigint} credit
 * @returns {bigint}
 * @requires coupon >= 0n && coupon <= price
 * @requires credit >= 0n && credit <= price
 * @ensures result >= 0n
 */
export function amountDue(price, coupon, credit) {
  // Bug: together they can be worth more than the price. Try:
  // const due = price - coupon - credit;
  // return due > 0n ? due : 0n;
  return price - coupon - credit;
}
`,
  },
  {
    name: 'Clamp and NaN (counterexample)',
    language: 'ts',
    expect: { message: 'Postcondition failed', counterexample: { x: 'NaN', $result: 'NaN' } },
    source: `/**
 * Clamp a progress value to the range 0 to 1.
 * @ensures 0 <= result && result <= 1
 */
export function progress(x: number): number {
  // Bug: one number gets through. Try adding this line above @ensures:
  // * @requires !Number.isNaN(x)
  return Math.max(0, Math.min(1, x));
}
`,
  },
  {
    name: 'Integer overflow (counterexample)',
    language: 'ts',
    expect: { message: 'Unsafe integer arithmetic', counterexample: { count: '9007199254740991' } },
    source: `import { type int, ensures, requires } from '@verifyscript/core';

export function increment(count: int): int {
  // Try: requires(count >= 0 && count < Number.MAX_SAFE_INTEGER);
  requires(count >= 0);
  ensures((result: int) => result > count);

  return count + 1;
}
`,
  },
  {
    name: 'Absolute value in .vts (counterexample)',
    language: 'vts',
    expect: { message: 'Postcondition failed', counterexample: { x: '-1', $result: '-1' } },
    source: `// An off-by-one threshold leaves -1n unchanged.
export function abs(x: bigint): bigint
  ensures result >= 0n;
{
  if (x < -1n) return -x;
  return x;
}
`,
  },
  {
    name: 'Binary search (verified)',
    language: 'js',
    expect: { verified: ['lowerBound'] },
    source: `import { decreases, forall, invariant } from '@verifyscript/core';

/**
 * Return the first index whose value is at least \`target\`, or the length
 * when every value is smaller. The values must be in ascending order.
 * @numeric int
 * @param {readonly number[]} values
 * @param {number} target
 * @returns {number}
 * @requires forall(0, values.length, (i) => forall(i, values.length, (j) => values[i] <= values[j]))
 * @ensures 0 <= result && result <= values.length
 * @ensures forall(0, result, (i) => values[i] < target)
 * @ensures forall(result, values.length, (i) => values[i] >= target)
 */
export function lowerBound(values, target) {
  let lo = 0;
  let hi = values.length;
  while (lo < hi) {
    invariant(0 <= lo && lo <= hi && hi <= values.length);
    invariant(forall(0, lo, (i) => values[i] < target));
    invariant(forall(hi, values.length, (i) => values[i] >= target));
    decreases(hi - lo);
    const mid = Math.floor((lo + hi) / 2);
    if (values[mid] < target) lo = mid + 1;
    else hi = mid;
  }
  return lo;
}
`,
  },
  {
    name: 'Regular expression (unsupported)',
    language: 'js',
    expect: {
      message: 'Unsupported regular expression /^(?:(?!--).)*$/: an assertion in a repeated group',
    },
    source: `/**
 * Whether a text has no comment. A pattern with a lookahead in a repeated
 * group is outside the supported subset, so the checker says so instead of
 * guessing.
 * @param {string} text
 * @returns {boolean}
 * @ensures !result || text !== '--'
 */
export function isPlain(text) {
  return /^(?:(?!--).)*$/.test(text);
}
`,
  },
];
