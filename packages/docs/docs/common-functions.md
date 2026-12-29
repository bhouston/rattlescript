# Common functions

Functions that already verify and that people often try first, each with a contract to copy and a change that makes the check fail.

Copy one into a `.js` file of its own (`.ts` for the paging example) and run `vsc check` on it.

| You are writing                   | Example                                                               | What it shows                         |
| --------------------------------- | --------------------------------------------------------------------- | ------------------------------------- |
| A total of money                  | [Add up an array of cents](#add-up-an-array-of-cents)                 | `bigint`, a `for...of` loop, `reduce` |
| A total of prices with fractions  | [Add up fractions](#add-up-fractions)                                 | `number`, NaN and rounding            |
| Paging                            | [Find the items on a page](#find-the-items-on-a-page)                 | TypeScript, an object result          |
| A value kept between two limits   | [Clamp a number that might be NaN](#clamp-a-number-that-might-be-nan) | NaN in `Math.min` and `Math.max`      |
| A retry delay                     | [Back off between retries](#back-off-between-retries)                 | `int`, a loop with a limit            |
| Text that hides part of its input | [Mask a card number](#mask-a-card-number)                             | `string`, `length` and `slice`        |

## Add up an array of cents

Use `bigint` for money: the arithmetic is exact and cannot overflow.

```js
/**
 * @param {bigint[]} cents
 * @returns {bigint}
 * @requires cents.every((c) => c >= 0n)
 * @ensures notNegative: result >= 0n
 * @ensures coversEach: cents.every((c) => c <= result)
 * @ensures empty: implies(cents.length === 0, result === 0n)
 */
export function total(cents) {
  let sum = 0n;
  for (const c of cents) sum += c;
  return sum;
}
```

**Make it fail:** write `sum = c` instead of `sum += c`, which breaks `coversEach`. The contract does not say that the result is the exact sum, which needs a [recursive specification](vts/loops.md#infer-invariants-for-sums-counts-maxima-and-searches). Keep a test for that.

### With `reduce`

With `reduce`, an [invariant](loop-invariants.md#give-reduce-an-invariant) tells the checker what stays true of the accumulator.

```js
/**
 * @param {bigint[]} cents
 * @returns {bigint}
 * @requires cents.every((c) => c >= 0n)
 * @ensures notNegative: result >= 0n
 * @ensures empty: implies(cents.length === 0, result === 0n)
 */
export function total(cents) {
  return cents.reduce(
    /** @invariant sum >= 0n */
    (sum, c) => sum + c,
    0n,
  );
}
```

**Make it fail:** remove the invariant, and `notNegative` cannot be proved.

## Add up fractions

With `number`, the total is a [float64](numbers.md), so it is rounded as in JavaScript.

```js
/**
 * @param {number[]} prices
 * @returns {number}
 * @requires prices.every((p) => p >= 0)
 * @ensures result >= 0
 * @ensures implies(prices.length === 0, result === 0)
 */
export function total(prices) {
  let sum = 0;
  for (const p of prices) sum += p;
  return sum;
}
```

**Make it fail:** remove the `@requires`, and a negative price can make the total negative. The `@requires` also rules out NaN, because `NaN >= 0` is false.

## Find the items on a page

This TypeScript function returns an object. Pages start at 1, and `end` is one past the last item, as in `slice(start, end)`.

```ts
/**
 * @requires total >= 0n && page >= 1n && perPage >= 1n
 * @ensures ordered: 0n <= result.start && result.start <= result.end && result.end <= total
 * @ensures fits: result.end - result.start <= perPage
 * @ensures full: result.end === total || result.end - result.start === perPage
 */
export function pageRange(
  total: bigint,
  page: bigint,
  perPage: bigint,
): { readonly start: bigint; readonly end: bigint } {
  const first = (page - 1n) * perPage;
  const start = first < total ? first : total;
  const end = start + perPage < total ? start + perPage : total;
  return { start, end };
}
```

**Make it fail:** return `first` as the start. It breaks `ordered` for a page past the end: with 0 items, page 2 at 1 per page would start at 1 and end at 0.

## Clamp a number that might be NaN

`Math.min` and `Math.max` return NaN for a NaN input, so the function handles it first.

```js
/**
 * @param {number} x
 * @param {number} low
 * @param {number} high
 * @returns {number}
 * @requires low <= high
 * @ensures inRange: low <= result && result <= high
 * @ensures unchanged: implies(low <= x && x <= high, result === x)
 * @ensures below: implies(x < low, result === low)
 * @ensures above: implies(x > high, result === high)
 * @ensures notANumber: implies(Number.isNaN(x), result === low)
 */
export function clamp(x, low, high) {
  if (Number.isNaN(x)) return low;
  return Math.min(high, Math.max(low, x));
}
```

**Make it fail:** remove the first line of the body, and `inRange` fails with `x = NaN`. If callers never pass NaN, you can add `@requires !Number.isNaN(x)` instead.

Without `below` and `above`, any value in the range would do for an `x` outside it. [`--review`](ai-agents.md#review-the-contract) finds such gaps.

## Back off between retries

The delay doubles on each attempt until it reaches a limit.

```js
/**
 * @param {int} attempt
 * @param {int} baseMs
 * @param {int} maxMs
 * @returns {int}
 * @requires attempt >= 0
 * @requires 1 <= baseMs && baseMs <= maxMs && maxMs <= 3600000
 * @ensures inRange: baseMs <= result && result <= maxMs
 * @ensures first: implies(attempt === 0, result === baseMs)
 */
export function backoffMs(attempt, baseMs, maxMs) {
  let delay = baseMs;
  for (let i = 0; i < attempt && delay < maxMs; i++) {
    delay = Math.min(delay * 2, maxMs);
  }
  return delay;
}
```

**Make it fail:** use `delay * 2` without `Math.min`, and the last doubling can pass the limit, which breaks `inRange`. The usual one-line version with `2 ** attempt` is rejected, because `**` with a variable exponent is [unsupported](supported/statements.md#powers-of-constants). The contract does not promise that the delay doubles.

## Mask a card number

The mask has a fixed length, so it does not show how long the number is.

```js
/**
 * @param {string} card
 * @returns {string}
 * @ensures short: implies(card.length < 12, result === '****')
 * @ensures lastFour: implies(card.length >= 12, result === '****' + card.slice(-4))
 */
export function maskCard(card) {
  if (card.length < 12) return '****';
  return '****' + card.slice(-4);
}
```

**Make it fail:** remove the length check. A four-character input would be shown in full after the stars, which breaks `short`.

## Next

- [Contract patterns](ai-agents.md#contract-patterns) for searching, filtering, rounding and wrapping around
- [Understand a failure](diagnostics.md) when your own version does not verify
- [Will it work on my code?](supported.md) when something is rejected
