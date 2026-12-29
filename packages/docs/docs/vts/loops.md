---
title: Loop proofs
sidebar_label: Loop proofs
---

# Loop proofs

In a [`.vts` module](../vts.md), write `invariant` and `decreases` clauses between the `)` of a loop and its body. An invariant is a fact that holds before the loop and after every iteration. The measure after `decreases` is an integer that stays at or above zero and shrinks in every iteration. [Specify an algorithm](proofs.md#specify-an-algorithm) and [Build an array with push](collections.md#build-an-array-with-push) have complete examples. Many loops need neither clause, as the first sections show.

In JavaScript and TypeScript, write the same clauses as comments. See [Loop invariants](../loop-invariants.md).

## Infer bounds and progress for an integer scan

In a native module, TypeScript or JavaScript, a simple scan can omit both loop annotations.

```ts
let i = 0;
while (i < items.length && items[i] === 0n) {
  i = i + 1;
}
```

For an integer guard `i < limit`, VerifyScript tries `0 <= i && i <= limit` as the invariant and `limit - i` as the decreasing measure. The limit can be an integer variable, literal or array length. The comparison can be any operand of a conjunction, as in `xs && i < xs.length`, because the loop body runs only when each operand holds. If several operands compare integers, the first one with a counter or a limit that the body changes gives the bounds. A disjunction needs explicit annotations.

The scan can start anywhere. Unless a declaration such as `let i = 0` directly shows a start of zero, the invariant also admits a start outside the bounds, and `start` in the evidence stands for the value of `i` before the loop. The invariant is then `(0 <= i || start < 0) && (i <= limit || i === start)`, which allows a loop that starts past the limit and runs no iteration. A scan from zero to a variable, which can be negative, gets `0 <= i && (i <= limit || i === 0)`. VerifyScript also guesses `start <= i`, which proves that a search from a parameter returns nothing before it:

```ts
export function search(xs: readonly number[], v: number, from: int): int {
  requires(0 <= from && from <= xs.length);
  ensures((r: int) => r === -1 || (from <= r && r < xs.length));
  for (let i = from; i < xs.length; i++) {
    if (xs[i] === v) return i;
  }
  return -1;
}
```

A final update such as `i += 3` or `i = i + 3` (or `i++` for a step of one) lets a zero-based scan infer `i % 3 === 0` and `i - 2 <= limit` under `i < limit`. A scan with another start guesses `i % 3 === start % 3`. The guard `i + 2 < limit` strengthens the upper bound to `i <= limit`. Indexing all three coordinates requires that stronger guard or a separate fact such as `limit % 3 === 0`. Safe-integer remainder accepts a variable divisor when it can prove the divisor is nonzero. A return inside a loop must satisfy the function postconditions. Only paths continuing to the next iteration must preserve invariants and decrease the measure.

A guard `i >= 0` with a final `i--` also needs no annotations. The invariant is `-1 <= i || i === start` and the measure is `i`. The [guessed invariants](#infer-invariants-for-sums-counts-maxima-and-searches) include `i <= start`, bound counters by the distance `start - i` and describe the elements after `i`.

Other guards that compare an integer counter with a limit need no annotations either: `i > limit` and `i >= limit` for a counter that goes down, `i <= limit` for one that goes up, `i !== limit` for a step of one, and each of them with the limit on the left, as in `0n < i`. The body must change the counter in one place, outside any branch, by adding or subtracting an integer literal. The limit is an integer literal or a variable that the body does not assign. Counter and limit are both `bigint` or both safe integers such as `int`. For `while (i > 0n)` with `i = i - 1n`, the invariant is `0n <= i || i === start` and the measure is `i - 0n`. A larger step moves the bound, so `i -= 2n` gives `-1n <= i || i === start`. A guard `i !== limit` gets no way out for another start: `limit <= i` for a counter that goes down, which must hold before the loop, because a counter that starts past the limit never reaches it. VerifyScript also guesses the bound without the start, here `0n <= i`, and `i <= start`.

Any other comparison of such a counter is enough too, if the body changes no other variable in it, or only by adding or subtracting an integer literal in one place. Examples are a limit of type `number`, `i < xs.length - 1`, `i < Math.min(n, 100)`, and `x < y` with `x++` and `y--`. The invariant is that the loop is at its start, or that the comparison held before the last step. For `i < n` and `i++` from zero, that is `start <= i && (i === start || i - 1 < n)`:

```js
/**
 * @param {number} n
 * @returns {number}
 * @requires n <= 1000000
 * @ensures result >= n || Number.isNaN(n)
 */
export function roundUp(n) {
  let i = 0;
  while (i < n) i++;
  return i;
}
```

This is the comparison that the loop makes, so it is exact for a limit that is NaN, infinite or a fraction. In a test with `&&`, each comparison of the counter gives such a guess, as in `i < n && i < 10`. The limit needs an upper bound, or a lower one for a counter that goes down. Without it, the loop may not end: from `2 ** 53`, `i++` does not change a `number`. The checker then reports `Unsafe integer arithmetic` at the step.

A counter can advance in several literal steps, including different branches that make the same total change. For example, two increments in one iteration can overshoot an odd limit by one. A `continue` skips any later increments in that branch.

The verifier checks the inferred clauses on entry and across an arbitrary iteration. For example, incrementing by two can overshoot an odd length. Leaving `i` unchanged fails the progress check. Successful proof evidence includes the inferred clauses. When inference fails, the diagnostic points to the guard and requests an explicit annotation. An explicit measure overrides the inferred measure, and any explicit invariants replace the inferred bounds. The first-match example also verifies without its loop annotations, because the [guessed invariants](#infer-invariants-for-sums-counts-maxima-and-searches) include `allZero(items, index)`. Inferred clauses add no runtime checks.

## Update the counter in the condition

A `while` condition can start with `++i`, `--i`, `i++` or `i--` on a numeric `let` local or parameter. This search needs only its contract:

```js
/**
 * @param {readonly number[]} array
 * @param {number} value
 * @param {int} fromIndex
 * @returns {int}
 * @requires 0 <= fromIndex && fromIndex <= array.length
 * @ensures result === -1 || (fromIndex <= result && result < array.length && array[result] === value)
 */
export function strictIndexOf(array, value, fromIndex) {
  let index = fromIndex - 1;
  const length = array.length;
  while (++index < length) {
    if (array[index] === value) return index;
  }
  return -1;
}
```

`while (++i < n) body` is checked as `i = i + 1; while (i < n) { body; i = i + 1 }`. The update runs before each evaluation of the condition, including the last one, so `i` is `n` after the loop and `while (n--) {}` leaves `n` at `-1`. `continue` runs it and `break` does not. The rest of the condition reads the new value, as in `while (++i < xs.length && xs[i] > 0)`. Invariants and the measure describe the state after the update.

- `i++` and `i--` have the value before the update, which requires an integer or a `bigint` counter.
- `while (n--)` runs until `n` was zero, and `while (n-- && ok)` also stops when `ok` is false. Such a loop is accepted only for an integer that starts at zero or above, so a function that takes any `n` needs `@requires n >= 0`. Every other condition must be a boolean.
- Bounds and progress are inferred for `++i < limit`, `i++ < limit`, `--i >= 0`, `i-- > 0` and `i--`, alone or before `&&`. Other conditions need annotations.
- Elsewhere, only an [index](#update-a-counter-in-an-index) can have a `++` or `--` that is used as a value. The right side of `&&`, `||` or a comparison, the branches of `?:`, the condition of a `for` loop and contracts cannot. Update the variable in its own statement.

## Call a function in the condition

The condition of a `while` or `for` loop can call a checked function, a trusted function or a library function such as `Math.random()`:

```ts
/** @ensures result === s.length */
export function size(s: string): number {
  return s.length;
}

/** @ensures result === words.length || words[result]!.length === 0 */
export function firstEmpty(words: readonly string[]): number {
  let i = 0;
  while (i < words.length && size(words[i]!) > 0) i++;
  return i;
}
```

The call has to prove the `@requires` of the function at each evaluation, from the invariants and the left side of `&&`. What the contract says of the result holds in the body, and after the loop with the condition being false.

- Each evaluation is a new call. So a trusted function or `Math.random()` can give another value in the body, in the next evaluation and after the loop.
- If the call throws, the loop ends with the error, as for a call in the body.
- An invariant or a measure cannot call the function. Bounds and progress are inferred from the other comparisons, such as `i < words.length`.
- `await`, a function that returns an array or an object or changes an object, a method of a class, and a function inside the function whose body has statements are errors in a condition. So is any call of a checked function in the condition of a loop in a method. Store the result in a `const` at the start of the body, and leave the loop there with `if (...) break`.

## Update a counter in an index

An index can update a numeric `let` local or parameter, as in `result[count++] = value`, `const last = xs[--i]` or `return xs[i++]`:

```js
/**
 * @param {readonly number[]} xs
 * @returns {readonly number[]}
 * @ensures result.length <= xs.length && forall(0, result.length, (k) => result[k] > 0)
 */
export function positives(xs) {
  let count = 0;
  /** @type {number[]} */
  const result = [];
  /**
   * @invariant count === result.length && count <= i && i <= xs.length
   * @invariant forall(0, count, (k) => result[k] > 0)
   * @decreases xs.length - i
   */
  for (let i = 0; i < xs.length; i++) {
    const value = xs[i];
    if (value > 0) result[count++] = value;
  }
  return result;
}
```

`xs[++i]` is checked as `i = i + 1` before the statement, and `xs[i++]` as `i = i + 1` after it. So the statement has to be an assignment, a declaration or a `return` that always evaluates the update and does not use the variable anywhere else. It cannot be in an argument of a call or in a `try` statement.

A store in a local array has to be inside the array. `result[count++] = value` and `result[result.length] = value` can also add an element at the end, so `count` can be the length, but no more than that.

## Infer invariants for sums, counts, maxima and searches

A loop without explicit invariants also gets a small set of guessed invariants. VerifyScript keeps only the guesses it can prove inductive, so these loops verify with just the function contract:

```ts
export function allPositive(xs: readonly number[]): boolean {
  ensures((r: boolean) => r === forall(0, xs.length, (j) => xs[j] > 0));
  let ok = true;
  for (let i = 0; i < xs.length; i++) {
    if (!(xs[i] > 0)) {
      ok = false;
      break;
    }
  }
  return ok;
}
```

The guesses come from the loop index `i`, its limit, the locals the body assigns and the function contract:

- Each postcondition conjunct, and each `forall`, `exists`, `every` or `some` inside it, with the limit (such as `xs.length`) replaced by `i` and the result replaced by an assigned local or the index itself, when its type matches. A weakened `forall` or `exists` is also guessed negated. Here this yields `ok === forall(0, i, (j) => xs[j] > 0)`. The same rule covers a running maximum (`forall(0, i, (j) => xs[j] <= m)`), a find-first search and a `return false` inside the loop. A NaN element fails every comparison, so over binary64 data these postconditions can be false. Use `int` elements or account for NaN in the contract.
- `0 <= v`, `v === -1`, `v <= k * i` and `-(k * i) <= v` for each assigned integer `v`, where `k` is 1 or one of the first few integer constants in the contract. For `xs: readonly int[]` with `requires(forall(0, xs.length, (j) => 0 <= xs[j] && xs[j] <= 100))`, the guess `s <= 100 * i` proves that `s += xs[i]` cannot overflow.
- `v <= k * (start - i)` and `-(k * (start - i)) <= v` as well in a loop that counts down, such as `for (let i = xs.length - 1; i >= 0; i--)` or `while (i--)`. Here `start` is the value of `i` on entry to the loop, after the first update in a condition such as `i--`. For a counter `r` that starts at zero and grows by at most one per iteration, this proves `r <= xs.length` after the loop.
- For a loop that fills the array that the function returns, the postconditions about the array so far. `result.length === xs.length` gives `r.length === i`, and `forall(0, result.length, (k) => result[k] > 0)` gives the same fact about `r`.
- `count === r.length` for `r[count++] = e`. A loop with its own invariants gets this guess too.
- `r.length <= i` for `r.push(e)`, or `r.length <= k * i` with `k` pushed values.
- `v` and `!v` for each assigned boolean.
- The declared type of each assigned local or parameter that has a range or [lists its values](../supported/values.md#literal-types), such as `uint8` or `'up' | 'down'`.
- The [bounds from the start of the scan](#infer-bounds-and-progress-for-an-integer-scan), such as `start <= i`.
- A linear relation between the counter and each other integer that the body changes in one place, outside any branch, by adding or subtracting an integer literal or a variable that the body does not assign. For `s = s + 3n` and `i = i - 1n` the guess is `-(s - s0) === 3n * (i - i0)`, where `s0` and `i0` are the values before the loop. For `r = r + a` it is `r - r0 === a * (i - i0)`. The counter must step by a literal.
- A sum of the counter itself. For `s += i` followed by `i++`, starting both variables at zero, the guess is `2 * s === i * (i - 1)`. The order of the two updates matters. The verifier also tries a linear function of the counter. Summing `2 * i - 1` while counting down from `n` through 1 gives `n * n`. The guess accounts for increments or decrements before and after the addition.
- A range for a sum of literal steps across branches, repeated writes and `continue`. If each iteration adds either 2 or 4 to a sum that starts at zero, after `i` iterations the guess is `2 * i <= s && s <= 4 * i`.

This is the Houdini algorithm. The verifier assumes every remaining guess, checks each one on entry and across an iteration, and drops every guess that fails or is inconclusive. It repeats until a round drops nothing, then that final round checks every survivor exactly like an explicit invariant. A guess is never trusted unchecked, so a wrong guess costs time, not soundness. A loop gets at most 24 guesses, apart from at most four relations between counters, and a function at most 8 rounds; over budget, all guesses are dropped. Inference is deterministic apart from the solver's limit on processor time.

With a linear relation, a loop that the contract describes only by its result verifies as it is:

```ts
export function triple(n: bigint): bigint {
  requires(n >= 0n);
  ensures((r: bigint) => r === 3n * n);
  let i = n;
  let s = 0n;
  while (i > 0n) {
    s = s + 3n;
    i = i - 1n;
  }
  return s;
}
```

The relation `-(s - 0n) === 3n * (i - n)` and the bound `0n <= i` give `s === 3n * n` when the loop ends with `i === 0n`. With `s = s + 2n` the relation still holds for the step of two, and the postcondition fails. Exact sums are guessed only for `bigint` and for safe integers such as `int`. With an integer counter and a plain `number` accumulator, a literal step such as `s += 0.1` suggests `s >= s0`, where `s0` is the value on entry. A rounded sum can equal its previous value even when the step is positive. The verifier drops this guess if the accumulator can start at NaN or a branch can violate the bound.

The exact value of a sum of array elements needs a recursive specification, which VerifyScript cannot guess. Use [`reduce` with an invariant](collections.md#fold-an-array-with-reduce) or write the loop invariant. Apart from `count === r.length`, these guesses are only made for loops that have no explicit `invariant`. When a proof still fails after inference dropped guesses, the diagnostic says that no inferred invariant proves it and names the loop to annotate.

## Loop with for and for...of

A counted `for` loop is checked as the `while` loop it abbreviates. `for (let i = a; test; update) body` means `let i = a; while (test) { body; update }`. The update runs after the body, also where a `continue` ends it and after any `finally` block. Use `i++`, `i--`, `i += c` or `i -= c` (or any assignment to a `let` local). Clauses go between `)` and the body exactly as for `while`, or as [`@invariant` and `@decreases`](../jsdoc.md#loop-invariants-and-assertions) in a comment before the loop in TypeScript and JavaScript. `for (let i = 0; i < xs.length; i++)` infers its bounds and progress like the [integer scan](#infer-bounds-and-progress-for-an-integer-scan). A loop without an update fails the progress check.

`for (const x of xs)` visits each element of a readonly array parameter, a [local `Map` or `Set`](collections.md#visit-a-local-map-or-set), a [`Set` or `Map` parameter](collections.md#read-a-set-parameter) or a `const` array local (such as a `map` result) with a hidden index from `0` to `xs.length`. VerifyScript always adds the index bounds and uses `xs.length` minus the index as the measure, so invariants only describe your own state. The element is bound after the invariants, so invariants cannot mention `x`. To refer to how many elements were already processed, destructure the index:

```text
for (const [i, x] of xs.entries())
  invariant 0 <= total && total <= 100 * i;
{
  total += x;
}
```

Here `i` is that hidden index. On entry to each iteration it equals the number of processed elements, and after the loop it equals `xs.length`. It cannot be assigned. Both forms assume the standard array iterator, like the dense array assumption. The array can also be [`Object.keys(o)`](records.md#visit-the-keys-of-an-object). `for...of` over strings, array literals or other iterables, `for...in` and `for await` are rejected. Diagnostics point at the original loop. The compiler emits the loop unchanged.

## Leave or skip an iteration with break and continue

An unlabeled `break` or `continue` applies to the innermost `while`, counted `for` or `for...of` loop. A `break` in a [`switch`](../supported/statements.md#switch) leaves only the `switch`.

```text
let found = -1;
for (let i = 0; i < xs.length; i++)
  invariant 0 <= i && i <= xs.length && found === -1;
{
  if (xs[i] === v) {
    found = i;
    break;
  }
}
```

A `break` leaves the loop with the state at the `break`. The invariants need not hold there, and the code after the loop cannot assume the loop test is false on that path. Here the postcondition can rely on `found === -1` only when the loop ran to completion.

A `continue` starts the next iteration, so like the end of the body it must preserve every invariant, including inferred bounds, and strictly decrease the measure. In a counted `for` loop the update runs first, and in `for...of` the hidden index advances first. A `continue` in a `while` loop that skips the increment fails the progress check. Failures on that path point at the `continue`.

Labeled statements and jumps out of callbacks are rejected.
