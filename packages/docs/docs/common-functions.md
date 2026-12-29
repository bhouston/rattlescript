# Common functions

Start from a function that already verifies. These are the functions people often try first: totals, paging, clamping, retry delays and masking. Each one has a contract you can copy, and the note after it gives a change that makes the check fail, so you can see what the contract catches.

Copy one into a file of its own and run `verifyscript check` on it. Use `.js` for the JavaScript examples and `.ts` for the TypeScript one.

| You are writing                   | Example                                                               | What it shows                         |
| --------------------------------- | --------------------------------------------------------------------- | ------------------------------------- |
| A total of money                  | [Add up an array of cents](#add-up-an-array-of-cents)                 | `bigint`, a `for...of` loop, `reduce` |
| A total of prices with fractions  | [Add up fractions](#add-up-fractions)                                 | `number`, NaN and rounding            |
| Paging                            | [Find the items on a page](#find-the-items-on-a-page)                 | TypeScript, an object result          |
| A value kept between two limits   | [Clamp a number that might be NaN](#clamp-a-number-that-might-be-nan) | NaN in `Math.min` and `Math.max`      |
| A retry delay                     | [Back off between retries](#back-off-between-retries)                 | `int`, a loop with a limit            |
| Text that hides part of its input | [Mask a card number](#mask-a-card-number)                             | `string`, `length` and `slice`        |

## Add up an array of cents

Use `bigint` for money. The arithmetic is exact and cannot overflow.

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

Writing `sum = c` instead of `sum += c` breaks `coversEach`. The contract does not say that the result is the exact sum, which needs a [recursive specification](rts/loops.md#infer-invariants-for-sums-counts-maxima-and-searches). Keep a test for that.

### With `reduce`

The checker needs to be told what stays true of the accumulator. That is an invariant.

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

Without the invariant, `notNegative` cannot be proved. The comment goes directly before the callback and runs nothing.

## Add up fractions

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

The `@requires` also rules out NaN, because `NaN >= 0` is false. Without it, a negative price can make the total negative. The total is a [float64](numbers.md), so it is rounded as in JavaScript.

## Find the items on a page

This one is TypeScript, and returns an object. Pages start at 1, and `end` is one past the last item, as in `slice(start, end)`.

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

Returning `first` as the start is a common mistake. It breaks `ordered` for a page past the end: with 0 items, page 2 at 1 per page would start at 1 and end at 0.

## Clamp a number that might be NaN

```js
/**
 * @param {number} x
 * @param {number} low
 * @param {number} high
 * @returns {number}
 * @requires low <= high
 * @ensures inRange: low <= result && result <= high
 * @ensures unchanged: implies(low <= x && x <= high, result === x)
 * @ensures notANumber: implies(Number.isNaN(x), result === low)
 */
export function clamp(x, low, high) {
  if (Number.isNaN(x)) return low;
  return Math.min(high, Math.max(low, x));
}
```

Remove the first line of the body and `inRange` fails with `x = NaN`, because `Math.min` and `Math.max` return NaN. If callers never pass NaN, you can add `@requires !Number.isNaN(x)` instead.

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

Using `delay * 2` without `Math.min` breaks `inRange`, because the last doubling can pass the limit. The usual one-line version with `2 ** attempt` is rejected, because `**` works only on [integer constants](supported/statements.md#powers-of-constants). The contract does not promise that the delay doubles.

## Mask a card number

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

Without the length check, a four-character input would be shown in full after the stars. That breaks `short`. The mask has a fixed length, so it does not show how long the number is.

## Next

- [Contract patterns](ai-agents.md#contract-patterns) for searching, filtering, rounding and wrapping around
- [Understand a failure](diagnostics.md) when your own version does not verify
- [Will it work on my code?](supported.md) when something is rejected
