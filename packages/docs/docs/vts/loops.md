---
title: Loop proofs
sidebar_label: Loop proofs
---

# Loop proofs

VerifyScript often infers what a counted loop needs. When it does not, describe the loop with `invariant` and `decreases`. This page shows the `.vts` syntax and lists what VerifyScript infers. In JavaScript and TypeScript, [write the clauses in comments](../loop-invariants.md). The inference rules are the same in all three languages.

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

An invariant holds before the loop and after every iteration. The measure after `decreases` is an integer that stays at or above zero and shrinks in every iteration. [Loop invariants](../loop-invariants.md) explains how to find them. This loop is from [Specify an algorithm](proofs.md#specify-an-algorithm), and it also verifies without its clauses, as the next two sections explain.

## Infer bounds and progress for an integer scan

A scan with one counter needs neither clause.

```ts
let i = 0;
while (i < items.length && items[i] === 0n) {
  i = i + 1;
}
```

VerifyScript infers the bounds of the counter as the invariant and its distance to the limit as the measure, and checks both like explicit clauses. If inference fails, the diagnostic points to the guard and asks for an explicit annotation.

| Guard                             | Invariant                                                  | Measure     |
| --------------------------------- | ---------------------------------------------------------- | ----------- |
| `i < limit`, from `let i = 0`     | `0 <= i && i <= limit`                                     | `limit - i` |
| `i < limit`, from any other start | `(0 <= i \|\| start < 0) && (i <= limit \|\| i === start)` | `limit - i` |
| `i >= 0` with a final `i--`       | `-1 <= i \|\| i === start`                                 | `i`         |
| `i > 0n` with `i = i - 1n`        | `0n <= i \|\| i === start`                                 | `i - 0n`    |

Here `start` is the value of `i` before the loop.

**Limits.**

- The guard compares the counter with a limit using `<`, `<=`, `>`, `>=` or, for a step of one, `!==`. The comparison can be an operand of `&&`. A guard with `||` needs explicit clauses.
- The limit is an integer variable that the body does not assign, a literal or an array length. Counter and limit are both `bigint` or both safe integers such as `int`.
- Each path through the body must move the counter in the same direction by adding or subtracting integer literals. A body that leaves `i` unchanged fails the progress check.
- A limit of type `number` needs an upper bound, such as `@requires n <= 1000000`, or a lower one for a counter that goes down. Without it the loop may not end, because `i++` does not change a `number` from `2 ** 53`, and the checker reports `Unsafe integer arithmetic` at the step.
- An explicit measure overrides the inferred one, and explicit invariants replace the inferred bounds.

## Infer invariants for sums, counts, maxima and searches

For a loop without explicit invariants, VerifyScript also guesses invariants and keeps those that it can prove.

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

- **Postconditions.** Each postcondition, and each `forall`, `exists`, `every` or `some` inside it, with the limit (such as `xs.length`) replaced by `i` and the result replaced by an assigned local. This covers a running maximum, a find-first search and a `return false` inside the loop.
- **Integer bounds.** `0 <= v` and `v <= k * i` for each assigned integer `v`, where `k` is 1 or an integer constant from the contract. If a precondition bounds every element by 100, the guess `s <= 100 * i` proves that `s += xs[i]` cannot overflow.
- **Arrays.** For a loop that fills the array that the function returns, the postconditions about the array so far: `result.length === xs.length` gives `r.length === i`.
- **Booleans and types.** `v` and `!v` for each assigned boolean, and the declared range of each assigned local, such as `uint8`.
- **Sums and linear relations.** A relation between the counter and another integer that the body changes by a fixed step, and the sum of the counter values: for `s += i` followed by `i++`, both from zero, the guess is `2 * s === i * (i - 1)`.
- **Folds.** That a running sum equals [the `reduce` of the elements so far](../loop-invariants.md#sum-an-array-in-order).

Every guess that survives is checked exactly like an explicit invariant, so a wrong guess costs time and cannot make a false contract pass.

**Limits.**

- Only loops without an explicit `invariant` get guesses.
- The number of guesses is limited. When a proof still fails, the diagnostic says that no inferred invariant proves it and names the loop to annotate.
- A NaN element fails every comparison, so over `number` data a postcondition about a maximum or a search can be false. Use `int` elements or account for NaN in the contract.
- Exact sums of counter values are guessed only for `bigint` and for safe integers such as `int`.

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

`for (let i = a; test; update) body` means `let i = a; while (test) { body; update }`. The update also runs after a `continue`. A loop without a test needs an invariant, a measure and a `return` or `break`.

**Limits.**

- `for...of` visits an array literal of scalars, a module constant with known array contents, a readonly array parameter, a `const` array local such as a `map` result, [`Object.keys(o)`](records.md#visit-the-keys-of-an-object), a [local `Map` or `Set`](collections.md#visit-a-local-map-or-set), a [`Set` or `Map` parameter](collections.md#read-a-set-parameter) or [a string](../strings.md#visit-each-character).
- The element is bound after the invariants, so an invariant cannot mention `x`. The index `i` cannot be assigned.
- `for...of` assumes the standard iterator of an array or a string.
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
- **The measure** must shrink, and stay at or above zero, only where another pass starts.
- `continue` goes to the test, and `break` skips it.

## Leave or skip an iteration with break and continue

An unlabeled `break` or `continue` applies to the innermost loop.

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

A `continue` must preserve every invariant and decrease the measure, like the end of the body. In a counted `for` loop the update runs first, and in `for...of` the hidden index advances first.

**Limits.**

- A `continue` in a `while` or `do` loop that skips the increment fails the progress check.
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

- `continue` runs the update and `break` does not.
- `while (n--)` is accepted only for an integer that starts at zero or above, so a function that takes any `n` needs `@requires n >= 0`. Every other condition must be a boolean.
- Bounds and progress are inferred for `++i < limit`, `i++ < limit`, `--i >= 0`, `i-- > 0` and `i--`, alone or before `&&`. Other conditions need annotations.
- Elsewhere, only an [index or a direct argument](#update-a-counter-in-an-index) can have a `++` or `--` that is used as a value. Update the variable in its own statement.

## Update a counter in an index

An index or a direct call argument can update a numeric `let` local or parameter, as in `result[count++] = value`, `const last = xs[--i]`, `return xs[i++]` or `text.charCodeAt(i++)`.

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

- The statement has to be an assignment, a declaration or a `return` that always evaluates the update and does not use the variable anywhere else. The update cannot be in a `try` statement.
- An update inside an argument must be the entire argument, so `Math.abs(i++)` works and `Math.abs(xs[i++])` does not.
- A store in a local array has to be inside the array. `result[count++] = value` can also add an element at the end, so `count` can be the length, but no more than that.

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

Each evaluation has to prove the `@requires` of the function, from the invariants and the left side of `&&`. What the contract says of the result holds in the body, and after the loop with the condition being false.

**Limits.**

- Each evaluation is a new call. So a trusted function or `Math.random()` can give another value in the body, in the next evaluation and after the loop.
- An invariant or a measure cannot call the function.
- `await`, a function that returns an array or an object or changes an object, and a method of a class are errors in a condition, and so is any call of a checked function in the condition of a loop in a method. Store the result in a `const` at the start of the body, and leave the loop there with `if (...) break`.
