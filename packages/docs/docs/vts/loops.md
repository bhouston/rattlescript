---
title: Loop proofs
sidebar_label: Loop proofs
---

# Loop proofs

In `.vts` files, use `invariant` and `decreases` to describe a loop. In JavaScript and TypeScript, [write the clauses in comments](../loop-invariants.md). VerifyScript uses the same inference rules in all three languages.

## Write an invariant and a measure

Write `invariant` and `decreases` clauses between the `)` of a loop and its body, or after the `do` of a `do` loop.

```text
while (index < items.length && items[index] === 0n)
  invariant 0 <= index && index <= items.length;
  invariant allZero(items, index);
  decreases items.length - index;
{
  index = index + 1;
}
```

An invariant holds before the loop and after every iteration, and the measure after `decreases` is an integer that stays at or above zero and shrinks in every iteration. [Loop invariants](../loop-invariants.md) explains how to find them. This loop is from [Specify an algorithm](proofs.md#specify-an-algorithm), and it also verifies without its clauses, as the next two sections explain.

## Infer bounds and progress for an integer scan

A simple scan needs neither clause.

```ts
let i = 0;
while (i < items.length && items[i] === 0n) {
  i = i + 1;
}
```

VerifyScript infers the bounds of the counter as the invariant and its distance to the limit as the measure. It checks both on entry and across an arbitrary iteration, like explicit clauses, and the proof evidence includes them. If inference fails, the diagnostic points to the guard and asks for an explicit annotation.

| Guard                             | Invariant                                                  | Measure     |
| --------------------------------- | ---------------------------------------------------------- | ----------- |
| `i < limit`, from `let i = 0`     | `0 <= i && i <= limit`                                     | `limit - i` |
| `i < limit`, from any other start | `(0 <= i \|\| start < 0) && (i <= limit \|\| i === start)` | `limit - i` |
| `i >= 0` with a final `i--`       | `-1 <= i \|\| i === start`                                 | `i`         |
| `i > 0n` with `i = i - 1n`        | `0n <= i \|\| i === start`                                 | `i - 0n`    |

Here `start` is the value of `i` before the loop, and `i === start` allows a loop that runs no iteration. VerifyScript also guesses `start <= i`, which proves that a search with `for (let i = from; i < xs.length; i++)` returns nothing before `from`.

**Limits.**

- The limit of `i < limit` is an integer variable, a literal or an array length. The comparison can be any operand of `&&`, as in `xs && i < xs.length`, and the first one with a counter or a limit that the body changes gives the bounds. A guard with `||` needs explicit clauses.
- An explicit measure overrides the inferred one, and explicit invariants replace the inferred bounds.
- The counter of `i < limit` can advance in several literal steps, including branches with different totals. For steps of one or three, the counter can pass the limit by at most two. Only equal totals justify an exact step for sums and remainders. A body that leaves `i` unchanged fails the progress check.
- A final `i += 3` from zero adds `i % 3 === 0` and `i - 2 <= limit`. Indexing all three coordinates needs the guard `i + 2 < limit` or a fact such as `limit % 3 === 0`.
- The other guards are `i > limit` and `i >= limit` for a counter that goes down, `i <= limit` for one that goes up, `i !== limit` for a step of one, and each of them with the limit on the left, as in `0n < i`. Each path must advance the counter in the same direction by adding or subtracting integer literals. A guard with `!==` needs a unit step on every path. The limit is an integer literal or a variable that the body does not assign. Counter and limit are both `bigint` or both safe integers such as `int`.
- Under `i !== limit`, a counter that goes down must be at or above the limit before the loop, because one that starts past the limit never reaches it.
- Any other comparison of such a counter is enough if the body changes no other variable in it, or only by adding or subtracting an integer literal in one place. Examples are `i < xs.length - 1`, `i < Math.min(n, 100)`, `x < y` with `x++` and `y--`, and a limit of type `number`. The invariant is that the loop is at its start or that the comparison held before the last step, so it is exact for a limit that is NaN, infinite or a fraction.
- A limit of type `number` needs an upper bound, such as `@requires n <= 1000000`, or a lower one for a counter that goes down. Without it the loop may not end, because `i++` does not change a `number` from `2 ** 53`, and the checker reports `Unsafe integer arithmetic` at the step.

## Infer invariants for sums, counts, maxima and searches

A loop without explicit invariants also gets a small set of guessed invariants, of which VerifyScript keeps those that it can prove.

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

This loop verifies with only the function contract, from the guess `ok === forall(0, i, (j) => xs[j] > 0)`. The guesses come from the loop index `i`, its limit, the locals that the body assigns and the function contract:

- **Postconditions.** Each postcondition conjunct, and each `forall`, `exists`, `every` or `some` inside it, also negated, with the limit (such as `xs.length`) replaced by `i` and the result replaced by an assigned local or the index of a matching type. This covers a running maximum (`forall(0, i, (j) => xs[j] <= m)`), a find-first search and a `return false` inside the loop.
- **Integer bounds.** `0 <= v`, `v === -1`, `v <= k * i` and `-(k * i) <= v` for each assigned integer `v`, where `k` is 1 or one of the first few integer constants in the contract. If a precondition bounds every element by 100, the guess `s <= 100 * i` proves that `s += xs[i]` cannot overflow. A loop that counts down, such as `while (i--)`, uses `start - i` in place of `i`, where `start` is the value of `i` on entry, after the first update in such a condition.
- **Arrays.** For a loop that fills the array that the function returns, the postconditions about the array so far: `result.length === xs.length` gives `r.length === i`. Also `r.length <= k * i` for a `push` of `k` values, and `count === r.length` for `r[count++] = e`.
- **Booleans and types.** `v` and `!v` for each assigned boolean, and the declared type of each assigned local or parameter that has a range or [lists its values](../supported/values.md#literal-types), such as `uint8` or `'up' | 'down'`.
- **Linear relations.** A relation between the counter and each other integer that the body changes in one place, outside any branch, by adding or subtracting an integer literal or a variable that the body does not assign. For `s = s + 3n` and `i = i - 1n` from `n` down to zero, the guess `-(s - s0) === 3n * (i - i0)` proves `s === 3n * n`. The counter must step by a literal.
- **Sums.** For `s += i` followed by `i++`, both from zero, the guess is `2 * s === i * (i - 1)`, and the order of the two updates matters. A linear function of the counter works too: summing `2 * i - 1` while counting down from `n` through 1 gives `n * n`. If each iteration adds either 2 or 4 to a sum that starts at zero, also across branches and `continue`, the guess is `2 * i <= s && s <= 4 * i`.

This is the Houdini algorithm. The verifier checks every guess on entry and across an iteration, drops those that fail or are inconclusive, and repeats until a round drops nothing. That final round checks every survivor exactly like an explicit invariant, so a wrong guess costs time, not soundness.

**Limits.**

- Apart from `count === r.length` and the test of a [`do` loop](#run-the-body-first-with-do-and-while), only loops without an explicit `invariant` get guesses.
- A loop gets at most 24 guesses, apart from at most four relations between counters, and a function at most 40 rounds. Over budget, all guesses are dropped.
- When a proof still fails, the diagnostic says that no inferred invariant proves it and names the loop to annotate.
- A NaN element fails every comparison, so over `number` data a postcondition about a maximum or a search can be false. Use `int` elements or account for NaN in the contract.
- Exact polynomial sums of counter values are guessed only for `bigint` and for safe integers such as `int`. A `number` accumulator with a literal step such as `s += 0.1` gets only `s >= s0`, because a rounded sum can equal its previous value.

### Sum an array in order

The verifier infers that after `i` iterations, `s` is the result of folding the first `i` elements from left to right. No explicit invariant is needed.

```js
/** @param {readonly number[]} xs
 * @returns {number}
 * @ensures Object.is(result, xs.reduce((s, x) => s + x, 0))
 */
export function total(xs) {
  let s = 0;
  for (let i = 0; i < xs.length; i++) s += xs[i];
  return s;
}
```

Each addition rounds in order. Reversing the loop can change the result. `Object.is` accepts matching NaNs and distinguishes the two signs of zero, so changing only the loop seed to `-0` breaks the contract for an empty array.

For a `bigint` array, start at `0n` and use `@ensures result === xs.reduce((s, x) => s + x, 0n)`. Other folds may need [an invariant](collections.md#fold-an-array-with-reduce).

## Loop with for and for...of

A counted `for` loop is checked as the `while` loop that it abbreviates, and `for...of` adds its own index bounds and measure.

```text
for (const [i, x] of xs.entries())
  invariant 0 <= total && total <= 100 * i;
{
  total += x;
}
```

`for (const x of xs)` visits the elements with a hidden index from `0` to `xs.length`, so invariants describe only your own state. Destructure `xs.entries()` to name that index: on entry to each iteration `i` is the number of processed elements, and after the loop it is `xs.length`.

`for (let i = a; test; update) body` means `let i = a; while (test) { body; update }`. `for (let i = 0; i < xs.length; i++)` infers its bounds and progress like the [integer scan](#infer-bounds-and-progress-for-an-integer-scan).

Omitting the test gives a loop with a constant true condition. Supply an invariant and a decreasing measure and leave the loop with a `return` or `break`.

The loop can also assign a local from above it, as in `let i; for (i = 0; i < n; i++)` or `for (i = 0, n = xs.length; i < n; i++)`. The local keeps its last value after the loop, also after a `break`.

**Limits.**

- The update of a counted `for` loop runs after the body, also where a `continue` ends it and after any `finally` block. It is `i++`, `i--`, `i += c`, `i -= c` or any assignment to a `let` local. Multiple updates run from left to right. For example, `j = i, i += 1` saves the old index in `j` before advancing `i`.
- `for...of` visits a nonempty array literal of scalars, a module constant with known array contents, a readonly array parameter, a `const` array local such as a `map` result, [`Object.keys(o)`](records.md#visit-the-keys-of-an-object), a [local `Map` or `Set`](collections.md#visit-a-local-map-or-set), a [`Set` or `Map` parameter](collections.md#read-a-set-parameter) or [a string](../strings.md#visit-each-character).
- The element is bound after the invariants, so an invariant cannot mention `x`. The index `i` cannot be assigned.
- Both forms of `for...of` assume the standard iterator of an array or a string.
- `for...of` over other iterables, `for...in` and `for await` are rejected. An `Iterable<T>` can be endless, so take a `readonly T[]` and let callers write `[...items]`.

## Run the body first with do and while

A `do` loop runs its body before the first test. This function writes an integer in groups of seven bits, and zero still gives one byte. Check it with `vsc check --safe-integer`.

```ts
/**
 * @requires Number.isInteger(value) && value >= 0 && value <= 4294967295
 * @ensures result.length > 0 && result.every((b) => b >= 0 && b <= 255)
 */
export function varint(value: number): number[] {
  const bytes: number[] = [];
  /**
   * @invariant Number.isInteger(value) && value >= 0
   * @invariant bytes.length + value <= 4294967295
   * @invariant bytes.every((b) => b >= 0 && b <= 255)
   * @decreases value
   */
  do {
    const rest = Math.floor(value / 128);
    bytes.push((value % 128) | (rest ? 128 : 0));
    value = rest;
  } while (value);
  return bytes;
}
```

- **Invariants** are about the start of each pass, as in a `while` loop. They must hold before the loop, and again each time the test is true. `bytes.length > 0` is not an invariant here, because no byte exists before the first pass.
- **After the loop**, the checker knows what the last pass did and that the test was false or a `break` ran. So `result.length > 0` needs no invariant.
- **The measure** must shrink, and stay at or above zero, only where another pass starts. The last pass owes nothing, so zero need not shrink.
- `continue` goes to the test, and `break` skips it.
- The test held before every pass except the first. VerifyScript tries that as a [guess](#infer-invariants-for-sums-counts-maxima-and-searches), also next to your own invariants, and it adds the bounds and the measure of a [simple counter](#infer-bounds-and-progress-for-an-integer-scan), as in `do { i++; } while (i < n)`.

## Leave or skip an iteration with break and continue

An unlabeled `break` or `continue` applies to the innermost `while`, `do`, counted `for` or `for...of` loop.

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

A `break` leaves the loop with the state at the `break`. The invariants need not hold there, and the code after the loop cannot assume that the loop test is false on that path. Here the postcondition can rely on `found === -1` only when the loop ran to completion.

A `continue` must preserve every invariant, including inferred bounds, and strictly decrease the measure, like the end of the body. In a counted `for` loop the update runs first, and in `for...of` the hidden index advances first.

**Limits.**

- A `continue` in a `while` or `do` loop that skips the increment fails the progress check. Failures on that path point at the `continue`.
- A `break` in a [`switch`](../supported/statements.md#switch) leaves only the `switch`.
- Labeled statements and jumps out of callbacks are rejected.

## Update the counter in the condition

The condition of a `while` or `do` loop can start with `++i`, `--i`, `i++` or `i--` on a numeric `let` local or parameter.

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

This search needs only its contract. `while (++i < n) body` is checked as `i = i + 1; while (i < n) { body; i = i + 1 }`, so invariants and the measure describe the state after the update. The update runs before each evaluation of the condition, including the last one, so `i` is `n` after the loop and `while (n--) {}` leaves `n` at `-1`.

**Limits.**

- `continue` runs the update and `break` does not. The rest of the condition reads the new value, as in `while (++i < xs.length && xs[i] > 0)`.
- `i++` and `i--` have the value before the update, which requires an integer or a `bigint` counter.
- `while (n--)` runs until `n` was zero, and `while (n-- && ok)` also stops when `ok` is false. Such a loop is accepted only for an integer that starts at zero or above, so a function that takes any `n` needs `@requires n >= 0`. Every other condition must be a boolean.
- Bounds and progress are inferred for `++i < limit`, `i++ < limit`, `--i >= 0`, `i-- > 0` and `i--`, alone or before `&&`. Other conditions need annotations.
- A boolean variable can choose between two leading updates, as in `while (fromRight ? index-- : ++index < array.length)`. Only the selected branch updates the counter. Write invariants and a measure for the state after the update.
- Elsewhere, only an [index or a direct argument](#update-a-counter-in-an-index) can have a `++` or `--` that is used as a value. The right side of `&&`, `||` or a comparison, the condition of a `for` loop and contracts cannot. Update the variable in its own statement.

## Update a counter in an index

An index or a direct call argument such as `text.charCodeAt(i++)` can update a numeric `let` local or parameter, as in `result[count++] = value`, `const last = xs[--i]` or `return xs[i++]`.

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

`xs[++i]` is checked as `i = i + 1` before the statement, and `xs[i++]` as `i = i + 1` after it.

**Limits.**

- The statement has to be an assignment, a declaration or a `return` that always evaluates the update and does not use the variable anywhere else. No function inside the function can use the variable, because the statement could call it. The update cannot be in a `try` statement or in the default of a destructuring pattern, which runs only for `undefined`. An update inside an argument must be the entire argument, so `Math.abs(i++)` works and `Math.abs(xs[i++])` does not.
- A store in a local array has to be inside the array. `result[count++] = value` and `result[result.length] = value` can also add an element at the end, so `count` can be the length, but no more than that.

## Call a function in the condition

The condition of a `while`, `do` or `for` loop can call a checked function, a trusted function or a library function such as `Math.random()`.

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

**Limits.**

- Each evaluation is a new call. So a trusted function or `Math.random()` can give another value in the body, in the next evaluation and after the loop.
- If the call throws, the loop ends with the error, as for a call in the body.
- An invariant or a measure cannot call the function. Bounds and progress are inferred from the other comparisons, such as `i < words.length`.
- `await`, a function that returns an array or an object or changes an object, a method of a class, and a function inside the function whose body has statements are errors in a condition. So is any call of a checked function in the condition of a loop in a method. Store the result in a `const` at the start of the body, and leave the loop there with `if (...) break`.
