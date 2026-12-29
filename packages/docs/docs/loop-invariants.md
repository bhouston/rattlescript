---
title: Loop invariants in JavaScript and TypeScript
sidebar_label: Loop invariants
---

# Loop invariants in JavaScript and TypeScript

A loop invariant is a fact that is true before a loop and after every iteration. After a loop, the checker knows about a variable that the loop changes only what the invariants say. Write an invariant in a comment before the loop. The comment needs no import and does nothing at runtime.

## Start without one

A counted `for` loop or `for...of` over a readonly array infers its index bounds and progress. Many simple loops need nothing else. Save this as `count.js` and check it with `verifyscript check count.js`.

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

VerifyScript also guesses invariants from the function contract and keeps only the guesses it can prove. When a proof still fails, the diagnostic names the loop to annotate. [Loop proofs](rts/loops.md#infer-invariants-for-sums-counts-maxima-and-searches) lists what it guesses.

## Write an invariant and a measure

When the checker asks for a loop invariant, state what is true at the start of every iteration in a comment before the loop.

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

- **`@invariant`** must hold before the loop and after every iteration. Use as many `@invariant` tags as you need.
- **`@decreases`** gives the measure: an integer that stays at or above zero and shrinks in every iteration. Use at most one.
- Both can use the counter of a `for` loop and the index of `for (const [i, x] of xs.entries())`, but not the element or a local of the body.
- Leave one out if the checker can [infer it](rts/loops.md#infer-bounds-and-progress-for-an-integer-scan).
- The comment starts with `/**` and stands on its own line before the loop. An expression can have several lines.

## Say what the loop has done so far

This function finds the last element that reaches a limit. The second invariant describes the elements that the loop has already visited. Save it as `reaches.js`. It verifies in the default mode and with `--isolated`.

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

A return inside a loop must satisfy the function postconditions. Only paths continuing to the next iteration must preserve invariants and decrease the measure.

## Build an array in a loop

Like any other local, a loop forgets a local array, so it needs invariants for the length and contents. This function keeps the positive amounts.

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

Here `xs.filter((x) => x > 0)` would verify without an invariant. See [Build an array with push](rts/collections.md#build-an-array-with-push) for the rules.

## Give reduce an invariant

`reduce` is a loop too. Write the comment directly before the arrow function. The invariant can use the accumulator, the index and names from outside the callback, but not the element.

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

Without the invariant, `notNegative` cannot be proved. See [Fold an array with reduce](rts/collections.md#fold-an-array-with-reduce) for what it must say.

## Keep loop annotations in a separate file

For a TypeScript function, you can store invariants and a decreasing measure in JSON while leaving the program untouched. Save this example as `search.ts`.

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

Run `verifyscript check search.ts --init-proof search.proof.json`. This writes a new template and exits without checking. It refuses to overwrite a file.

In the entry for `advance`, set `invariants` to `["0 <= i && i <= n"]` and `decreases` to `"n - i"`. Keep the generated function name and fingerprint. Now run `verifyscript check search.ts --proof search.proof.json`. The checker reads the clauses in the scope of the loop and applies the same obligations as for inline JSDoc. Try changing the measure to `"n"`. The measure stays constant through an iteration, so the checker points to the loop and the proof entry.

- Each template names its source relative to the JSON file. It covers `while` and ordinary `for` loops in named top-level TypeScript function declarations. Each hint must be a single expression on one line. Comments, strings and additional tags are rejected.
- You can remove entries you do not need. Supply at least one invariant or measure. The source is checked in full, including functions without a proof entry. Plain `verifyscript check` ignores proof files unless you pass `--proof`.
- Formatting changes preserve the loop fingerprint. If you rename a variable in the loop or change its body, generate a fresh template at a new path and review the hints. Two structurally identical loops in the same function are ambiguous. Use inline annotations for those loops.

The Node API provides `createLoopProof(sourcePath, proofPath)` to return a template and `verifyWithLoopProof(sourcePath, proofPath)` to read the saved proof and return a verification report.

## Look up a rule

| Question                                                | Where                                                                                         |
| ------------------------------------------------------- | --------------------------------------------------------------------------------------------- |
| Where can the comment stand, and which ones are errors? | [Loop invariants and assertions](jsdoc.md#loop-invariants-and-assertions)                     |
| Which loops need no annotations?                        | [Infer bounds and progress](rts/loops.md#infer-bounds-and-progress-for-an-integer-scan)       |
| What does `while (++i < n)` mean for an invariant?      | [Update the counter in the condition](rts/loops.md#update-the-counter-in-the-condition)       |
| What must hold at `break` and `continue`?               | [Leave or skip an iteration](rts/loops.md#leave-or-skip-an-iteration-with-break-and-continue) |
| How do I loop over a `Map` or `Set`?                    | [Visit a local Map or Set](rts/collections.md#visit-a-local-map-or-set)                       |
| How do I write a loop in a class method?                | [Class methods](classes.md)                                                                   |
| How do I write the clauses in a `.rts` module?          | [Loop proofs](rts/loops.md)                                                                   |

Labeled loops and `do` loops are unsupported.
