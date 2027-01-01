---
title: Loop invariants in JavaScript and TypeScript
sidebar_label: Loop invariants
---

# Loop invariants in JavaScript and TypeScript

A loop invariant holds before the loop and after every iteration.

## Start without one

VerifyScript often infers index bounds and progress for counted `for` loops and `for...of` loops over readonly arrays. Save this example as `count.js` and run `vsc check count.js` without adding a loop invariant.

```js
/**
 * Count the positive amounts.
 * @param {readonly bigint[]} amounts
 * @returns {int}
 * @ensures 0 <= result && result <= amounts.length
 */
export function countPositive(amounts) {
  let count = 0;
  for (const amount of amounts) {
    if (amount > 0n) count++;
  }
  return count;
}
```

VerifyScript also guesses invariants from the function contract and keeps only the guesses it can prove. When a proof still fails, the diagnostic names the loop to annotate. [Loop proofs](vts/loops.md#infer-invariants-for-sums-counts-maxima-and-searches) lists what it guesses.

## Remember where a nested loop started

If two loops advance the same index, the outer loop may need a proof that the inner loop never moves it back. Give the index a name in the comment before the inner loop.

```ts
/** @snapshot start = i
 * @invariant start <= i && i <= text.length
 * @decreases text.length - i */
for (; i < text.length; i++) {
  if (text[i] === '"') break;
}
```

Each entry into this loop saves the current value of `i` as `start`. It stays fixed across that loop's iterations. Name a scalar local or parameter, and use the snapshot only in the loop's `@invariant` and `@decreases` comments. In a counted loop the initializer runs before the snapshot. In a `while` loop with a leading counter update, the first update runs before the snapshot.

## Sum an array in order

VerifyScript infers that after `i` iterations, `sum` equals the result of adding the first `i` elements from left to right. This lets you compare the loop with `reduce` without writing an invariant.

```ts
/** @ensures Object.is(result, xs.reduce((sum, x) => sum + x, 0)) */
export function total(xs: readonly number[]): number {
  let sum = 0;
  for (let i = 0; i < xs.length; i++) sum += xs[i];
  return sum;
}
```

The order matters for floating-point numbers. With `[1e20, -1e20, 1]`, the forward sum is 1 and the reverse sum is 0. `Object.is` also handles a sum of `NaN`.

## Binary search

The checker can infer that the search interval stays inside the array. Here the postcondition allows either a valid index or the sentinel `-1`. It does not guarantee that the search finds every matching element.

```ts
/** @ensures result >= -1 && result < a.length */
export function binarySearch(a: number[], x: number): number {
  let lo = 0;
  let hi = a.length;
  while (lo < hi) {
    const mid = lo + Math.floor((hi - lo) / 2);
    if (a[mid] === x) return mid;
    if (a[mid] < x) lo = mid + 1;
    else hi = mid;
  }
  return -1;
}
```

## Write an invariant and a measure

After a loop, the checker knows about a variable that the loop changes only what the invariants say. When it asks for an invariant, state what is true at the start of every iteration.

```js
/**
 * @param {int} n
 * @returns {int}
 * @requires 0 <= n && n <= 1000
 * @ensures result === n
 */
export function countTo(n) {
  let i = 0;
  /**
   * @invariant 0 <= i && i <= n
   * @decreases n - i
   */
  while (i < n) {
    i++;
    /** @assert i <= n */
  }
  return i;
}
```

- **`@invariant`** must hold before the loop and after every iteration. Use as many as you need.
- **`@decreases`** gives the measure: an integer that stays at or above zero and shrinks in every iteration. Use at most one.
- A `float64` local can count in whole numbers too. Say so in an invariant, and convert the measure: `@invariant (level | 0) === level && level <= last` with `@decreases BigInt(last - level)`. The limit in the invariant can be a number, or a constant local such as `const limit = 30`.
- Leave either out if the checker can [infer it](vts/loops.md#infer-bounds-and-progress-for-an-integer-scan).
- Both can use the counter of a `for` loop and the index of `for (const [i, x] of xs.entries())`, but not the element or a local of the body.
- The comment starts with `/**` and stands on its own line before the loop.

## Say what the loop has done so far

This function scans backward for an element that reaches a limit. The second invariant describes the elements that the loop has already visited. Save it as `reaches.js`.

```js
/**
 * @param {readonly float64[]} values
 * @param {float64} limit
 * @returns {boolean}
 * @ensures result === values.some((v) => v >= limit)
 */
export function reaches(values, limit) {
  /**
   * @invariant -1 <= i && i < values.length
   * @invariant forall(i + 1, values.length, (j) => !(values[j] >= limit))
   * @decreases i + 1
   */
  for (let i = values.length - 1; i >= 0; i--) {
    /** @assert i < values.length */
    if (values[i] >= limit) return true;
  }
  return false;
}
```

A return inside a loop must satisfy the function postconditions. Only paths that continue to the next iteration must preserve the invariants and decrease the measure.

## Build an array in a loop

A local array that a loop changes needs invariants for its length and contents. This function keeps the positive amounts.

```js
/**
 * @param {readonly number[]} xs
 * @returns {readonly number[]}
 * @ensures result.length <= xs.length
 * @ensures result.every((x) => x > 0)
 */
export function positives(xs) {
  /** @type {number[]} */
  const kept = [];
  /**
   * @invariant kept.length <= i
   * @invariant kept.every((k) => k > 0)
   */
  for (const [i, x] of xs.entries()) {
    if (x > 0) kept.push(x);
  }
  return kept;
}
```

Here `xs.filter((x) => x > 0)` would verify without an invariant. See [Build an array with push](vts/collections.md#build-an-array-with-push) for the rules.

## Give reduce an invariant

For a sum that starts at zero, the checker can infer that the accumulator remains nonnegative when the inputs have known nonnegative bounds.

```ts
/**
 * @requires xs.every(x => 0 <= x && x <= 100)
 * @ensures result >= 0
 */
export function total(xs: number[]): number {
  return xs.reduce((sum, x) => sum + x, 0);
}
```

For stronger properties, `reduce` may need an explicit invariant. Write the comment directly before the callback. The invariant can use the accumulator, the index and names from outside the callback, but not the element.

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

Without the invariant, `notNegative` cannot be proved. See [Fold an array with reduce](vts/collections.md#fold-an-array-with-reduce) for what it must say.

## Keep loop annotations in a separate file

For a TypeScript function, you can store the invariants and the measure in a JSON file and leave the source untouched. Save this as `search.ts`.

```ts
import type { int } from '@verifyscript/core';
/** @requires n >= 0
 * @ensures result === n */
export function advance(n: int): int {
  let i: int = 0;
  while (i < n) {
    i++;
  }
  return i;
}
```

1. Run `vsc check search.ts --init-proof search.proof.json`. It writes a template and exits without checking.
2. In the entry for `advance`, set `invariants` to `["0 <= i && i <= n"]` and `decreases` to `"n - i"`. Keep the generated function name and fingerprint.
3. Run `vsc check search.ts --proof search.proof.json`. The clauses carry the same obligations as inline JSDoc.

Change the measure to `"n"`, and the checker points to the loop and the proof entry, because the measure no longer shrinks.

Details:

- A template covers `while`, `do` and ordinary `for` loops in named top-level TypeScript function declarations, and names its source relative to the JSON file.
- Each hint is a single expression on one line. Comments, strings and additional tags are rejected.
- Supply at least one invariant or measure per entry, and remove entries you do not need. The source is still checked in full.
- `--init-proof` refuses to overwrite a file, and plain `vsc check` ignores proof files unless you pass `--proof`.
- Formatting changes preserve the loop fingerprint. After you rename a variable in the loop or change its body, generate a fresh template at a new path and review the hints.
- Two structurally identical loops in the same function are ambiguous. Use inline annotations for those.
- In the Node API, `createLoopProof(sourcePath, proofPath)` returns a template and `verifyWithLoopProof(sourcePath, proofPath)` returns a verification report.

## Look up a rule

| Question                                                | Where                                                                                         |
| ------------------------------------------------------- | --------------------------------------------------------------------------------------------- |
| Where can the comment stand, and which ones are errors? | [Loop invariants and assertions](jsdoc.md#loop-invariants-and-assertions)                     |
| Which loops need no annotations?                        | [Infer bounds and progress](vts/loops.md#infer-bounds-and-progress-for-an-integer-scan)       |
| What does `while (++i < n)` mean for an invariant?      | [Update the counter in the condition](vts/loops.md#update-the-counter-in-the-condition)       |
| What must hold at `break` and `continue`?               | [Leave or skip an iteration](vts/loops.md#leave-or-skip-an-iteration-with-break-and-continue) |
| Where is the invariant of a `do` loop checked?          | [Run the body first](vts/loops.md#run-the-body-first-with-do-and-while)                       |
| How do I loop over a `Map` or `Set`?                    | [Visit a local Map or Set](vts/collections.md#visit-a-local-map-or-set)                       |
| How do I write a loop in a class method?                | [Class methods](classes.md)                                                                   |
| How do I write the clauses in a `.vts` module?          | [Loop proofs](vts/loops.md)                                                                   |

Labeled loops are unsupported.
