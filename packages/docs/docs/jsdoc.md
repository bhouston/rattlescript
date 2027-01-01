---
description: Add preconditions, postconditions and loop invariants to JavaScript and TypeScript with JSDoc tags, with a working example for each task.
---

# JavaScript and TypeScript with JSDoc

A contract is a set of tags in the comment above a function. `@requires` states what callers must provide. `@ensures` states what the function guarantees when it returns normally.

The examples use the `vsc` command from [`verifyscript`](tutorial.md#1-install). The [JSDoc Reference](jsdoc-reference.md) lists every tag and where it goes.

## Check a discount

Each tag holds one JavaScript expression, and `result` names the return value. The tags are comments, so they need no import and do not change what the function does.

Save this as `discount.js`.

```js
/**
 * Apply a fixed discount to a price in cents.
 * @param {bigint} price
 * @param {bigint} coupon
 * @returns {bigint}
 * @requires price >= 0n && coupon >= 0n
 * @ensures result >= 0n && result <= price
 * @ensures coupon >= price || result + coupon === price
 * @ensures coupon < price || result === 0n
 */
export function discount(price, coupon) {
  return coupon >= price ? 0n : price - coupon;
}
```

```sh
vsc check discount.js
```

The check passes. For every nonnegative price and coupon, the result stays between zero and the price, a smaller coupon reduces the price by exactly its value, and a coupon worth at least the price makes the purchase free.

Change `? 0n` to `? price` and the check fails with a counterexample. Only the last guarantee catches this mistake.

In a file that also has untyped or unsupported code, add [`--isolated`](supported.md#default-and-isolated-mode) to check only the functions with a contract.

## Check a TypeScript function

In TypeScript the signature gives the types, so `@param` and `@returns` are not needed. The contract lines are the same. Save this as `discount.ts`.

```ts
/**
 * Apply a fixed discount to a price in cents.
 * @requires price >= 0n && coupon >= 0n
 * @ensures result >= 0n && result <= price
 * @ensures coupon >= price || result + coupon === price
 * @ensures coupon < price || result === 0n
 */
export function discount(price: bigint, coupon: bigint): bigint {
  return coupon >= price ? 0n : price - coupon;
}
```

```sh
vsc check discount.ts
```

When you name a TypeScript file, `vsc check` checks every function in it, so each one must be typed and supported. For a whole project, see [which files are checked](tsconfig.md#which-files-are-checked).

## Prove an array access is in bounds

VerifyScript checks every array access. Here the caller must supply a valid index. Save this as `lookup.js`.

```js
/**
 * Return the requested sample from a dense array.
 * @param {readonly int[]} samples
 * @param {int} index
 * @returns {int}
 * @requires 0 <= index && index < samples.length
 * @ensures result === samples[index]
 */
export function lookup(samples, index) {
  return samples[index];
}
```

```sh
vsc check lookup.js
```

Remove the upper bound and VerifyScript finds a length and an index for which the access fails.

A tag can use `forall` and `exists` over a range of indexes, as in `@ensures forall(0, result, (i) => a[i] !== 0n)`, and `every` and `some` on an array. The [reference](jsdoc-reference.md#javascript-types-and-contract-expressions) lists the other contract expressions.

**Limits.**

- Contract tags go on top-level named functions and [class methods](classes.md). In a `.vts` file they are an error: use [native clauses](vts.md).
- A contract cannot call the functions of your program, except a [specification](#name-a-property-with-a-specification).
- Function bodies use the [checked subset](verification.md#what-is-checked). For a function that cannot be proved, [`@trusted`](contracts.md#trust-a-function-of-your-own) lets callers rely on its contract without a check of its body.

## State a conditional guarantee

Use `implies(condition, consequence)` when a guarantee holds only in some cases. This function returns the first number, or zero for an empty array.

```js
/**
 * @param {readonly int[]} xs
 * @ensures implies(xs.length > 0, result === xs[0])
 * @ensures implies(xs.length === 0, result === 0)
 */
export function head(xs) {
  return xs.length > 0 ? xs[0] : 0;
}
```

`implies` means `!condition || consequence`. The checker checks the array access only where the condition holds. In executable code, write the `||` form.

## Name an entry value

Use `@snapshot name = expression` to name a value that several clauses need. The expression is evaluated when the function is called. Later snapshots and every `@ensures` can use the name.

```ts
/**
 * @requires Number.isFinite(x) && Number.isFinite(y)
 * @snapshot distance = Math.sqrt(x * x + y * y)
 * @ensures result === (distance >= inner && distance <= outer)
 */
export function inRing(x: number, y: number, inner: number, outer: number): boolean {
  const distance = Math.sqrt(x * x + y * y);
  return distance >= inner && distance <= outer;
}
```

- The value is a number, bigint, boolean or string. It can use scalar parameters and earlier snapshots. In an [async function](supported/async.md) or a function that [changes an object parameter](vts/records.md#change-a-record), it can also read fields and array elements.
- A local of the body can have the same name, as `distance` does here. The two are separate, so the check compares them. A `var` or a parameter needs another name.
- Code cannot use the name. Unless the function changes an object parameter, `@requires`, `@decreases` and the comments in the body cannot use it either.
- A class method has [its own rules for snapshots](classes/isolated.md#name-an-entry-value).

## Loop over an array

A [counted `for` loop or `for...of`](vts/loops.md#loop-with-for-and-forof) over a readonly array needs no annotation in many cases, because the checker infers its index bounds and progress. When the checker asks for a loop invariant, write it in a [comment before the loop](#loop-invariants-and-assertions). [Loop invariants](loop-invariants.md) has one example for each common kind of loop.

A `Map`, `ReadonlyMap`, `Set` or `ReadonlySet` parameter supports [the Map and Set subset](vts/collections.md#use-map-and-set). JavaScript has no non-null assertion, so compare the value of `get` with `undefined` or give a fallback, as in `counts.get(item) ?? 0`. A contract can use `m.get(k)!`.

## Check array callbacks

Contracts and function bodies can use `every`, `some`, `find`, `findIndex`, `findLast`, `findLastIndex`, `map`, `filter` and `reduce` with inline arrow callbacks, and `includes`, `indexOf`, `slice` and spread.

```js
/**
 * @param {readonly int[]} scores
 * @param {int} bonus
 * @returns {readonly int[]}
 * @requires 0 <= bonus && bonus <= 10
 * @requires scores.every((s) => 0 <= s && s <= 100)
 * @ensures result.length === scores.length
 * @ensures result.every((s, i) => s === scores[i] + bonus)
 */
export function curve(scores, bonus) {
  return scores.map((s) => s + bonus);
}
```

See [array callbacks](vts/collections.md#check-array-callbacks) and [search, copy and join arrays](vts/collections.md#search-copy-and-join-arrays) for what each method proves.

## Loop invariants and assertions

`@invariant`, `@decreases` and `@assert` go in a `/**` comment on its own line inside a checked function or [class method](classes.md). [Loop invariants](loop-invariants.md) shows each one in a complete function.

- **`@invariant` before a loop** must hold before the loop and after every iteration. Use as many as you need. It can use the counter of a `for` loop and the index of `for (const [i, x] of xs.entries())`, but not the element or a local of the body.
- **`@decreases` before a loop** gives an integer measure that stays at or above zero and shrinks in every iteration. Use at most one. Leave it and the invariants out where the checker can [infer them](vts/loops.md#infer-bounds-and-progress-for-an-integer-scan).
- **`@invariant` before the callback of `reduce`**, as in `xs.reduce(/** @invariant sum >= 0 */ (sum, x) => sum + x, 0)`, can use the accumulator, the index and outer names, but not the element.
- **`@assert` before a statement** must hold each time execution gets there, and later code can use the fact. A false one fails with a counterexample. It does not narrow a TypeScript type.
- **`@assert` before a closing brace** must hold at the end of that block.

Each tag means the same as a call of the imported [`invariant(...)`, `decreases(...)` or `assert(...)`](#use-helpers-in-typescript-or-javascript) at that place.

**Limits.**

- A comment that the checker cannot use is an error. Examples are a comment inside the callback of an array method, in a function that is not checked, and after a `return`.
- With `--isolated` and in class methods, a plain `number` is binary64 unless you use `--safe-integer`. Give a counter that a measure uses an integer type such as `int`.
- Labeled loops are unsupported.

## Avoid test theater

Ask of each contract which wrong answer would still pass. In the discount example, a function that always charges full price satisfies the range check. Only the promise that a coupon can make the purchase free rejects it. Ben Houston calls the habit of testing what the code happens to do [test theater](https://ben3d.ca/blog/the-rise-of-test-theater).

- **Trace each `@requires` to its callers.** Before you add one, find where each caller establishes it, above all for configuration, network data and files outside the [checked project](tsconfig.md). A JSDoc comment cannot reject a bad value at run time.
- **Decide what a surprising value means.** When a counterexample has a value such as `NaN`, decide whether the API accepts it. If not, test that the public entry point rejects it or applies the documented default. If so, specify the result. An exception added to `@ensures` only to make the check pass leaves callers unprotected.

## Add a contract to a documented function

To leave existing documentation as it is, write the contract in a second comment directly before the function. Save this as `empty.js`.

```js
/**
 * Check if an array has no elements.
 * @param {Array} array The array to inspect.
 */
/**
 * @param {readonly number[]} array
 * @returns {boolean}
 * @ensures result === (array.length === 0)
 */
export function empty(array) {
  return array.length === 0;
}
```

Only the last comment gives the function its types, so it must have the type of every parameter.

## Name a property with a specification

Use `@spec` on a top-level function to name a pure expression that contracts and lemmas can call.

```ts
/** @spec */
function nonnegative(n: bigint): boolean {
  return n >= 0n;
}

/** @ensures nonnegative(result) */
export function square(n: bigint): bigint {
  return n * n;
}
```

**Limits.**

- The function has one return expression that is defined for all inputs. It can call earlier specifications.
- Recursive specifications, `@trusted` specifications and calls of a specification from executable code are rejected.
- The function stays in the source, so TypeScript may report it as unused.

## State and use a lemma

A lemma is a fact with a proof of its own. Use one where the solver does not find a proof alone, which the report shows as `Inconclusive solver result`. Save this as `spread.js`.

```js
/**
 * @lemma
 * @param {readonly bigint[]} a
 * @param {int} i
 * @param {int} j
 * @returns {void}
 * @requires 0 <= i && i <= j && j < a.length
 * @requires forall(0, a.length - 1, (k) => a[k] <= a[k + 1])
 * @ensures a[i] <= a[j]
 * @decreases j - i
 */
function ordered(a, i, j) {
  if (i < j) ordered(a, i, j - 1);
}

/**
 * @param {readonly bigint[]} xs
 * @returns {bigint}
 * @requires xs.length > 0
 * @requires forall(0, xs.length - 1, (k) => xs[k] <= xs[k + 1])
 * @ensures result >= 0n
 */
export function spread(xs) {
  /** @lemma ordered(xs, 0, xs.length - 1) */
  return xs[xs.length - 1] - xs[0];
}
```

Without the comment in `spread`, the check is inconclusive: that each element is at most its right neighbor does not directly say that the first is at most the last.

- **`@lemma` alone on a line of a function's comment** makes the function a lemma. Its `@requires` tags say when the fact holds, its `@ensures` tags state the fact and its body is the proof. A body that calls the lemma itself is a proof by induction and needs a `@decreases` measure.
- **`@lemma name(a, b)` in a comment inside a function** uses the lemma there, wherever `@assert` can stand. The checker proves the lemma's preconditions for these arguments, and later code on that path can use its guarantees.

The comment does not call the lemma when the program runs. A file can import a lemma from another checked `.ts` or `.js` file by name.

**Limits.**

- A lemma is a top-level function declaration with a body. Its parameters are scalars or read-only arrays, its result is `void`, it has at least one `@ensures`, and its body cannot throw, change anything or call a function that is not a lemma.
- A call such as `ordered(xs, 0, 0);` outside a lemma is an error, because it would run.
- A class method can use a top-level lemma from its own file with scalar arguments and read-only array parameters of booleans, strings or bigints.
- A lemma that fails its own proof proves nothing. Each function that uses it is reported with `Unverified callee`.
- `@lemma` is unsupported with `@trusted` and on a function declared by a package's declaration file.
- A separate TypeScript or linter run can flag a lemma that only comments use. Exporting the lemma avoids that.

### Use native proofs without a runtime import

To use a lemma from a `.vts` module in a whole-module check, put one named `@import` comment on the first line of a TypeScript or JavaScript module. The target must be a relative `.vts` file. For example, if `facts.vts` exports a lemma `right` proving `x === x` for a bigint, this module checks its use under a local name.

```ts
/** @import { right as prove } from './facts.vts' */
/** @ensures result === x */
export function identity(x: bigint) {
  /** @lemma prove(x) */
  return x;
}
```

Only contracts and proof comments can use the imported names. An ordinary JavaScript import of a `.vts` file is unsupported.

## Use helpers in TypeScript or JavaScript

You can also write contracts as calls to imported helpers. Both forms use the same checker and can be combined. The calls stay in your program, so install the package with `npm install @verifyscript/core`. Save this as `increment.ts`.

```ts
import { type int, ensures, requires } from '@verifyscript/core';

export function increment(x: int): int {
  requires(x < 9007199254740991);
  ensures((result: int) => result > x);
  return x + 1;
}
```

```sh
vsc check increment.ts
```

Remove the `requires` line and the check reports `Unsafe integer arithmetic` at `x = 9007199254740991`. In plain JavaScript, type the callback parameter with JSDoc, as in [refund.js](https://github.com/bhouston/verifyscript/blob/main/examples/refund.js).

Helpers have a cost that tags do not. `@verifyscript/core` becomes a runtime dependency that brings Z3 and TypeScript with it, about 64 MB installed, and importing it loads the whole checker. It imports Node.js modules, so keep it out of browser code.

| Source       | How contracts are written                      | Runtime behavior                                                                                                                  |
| ------------ | ---------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------- |
| `.vts`       | Native clauses before function and loop bodies | VerifyScript erases every proof clause and keeps function contracts as JSDoc comments                                             |
| `.ts`, `.js` | JSDoc contract tags                            | Comments only. [`--checked-exports`](#check-calls-at-run-time) writes a copy with runtime checks                                  |
| `.ts`, `.js` | Imported helpers, with JSDoc types for JS      | Your build retains calls. `requires`, `assert` and `invariant` throw on failure. `ensures` and `decreases` do no runtime checking |

## Check calls at run time

A proof covers only the calls that VerifyScript checked. A caller in plain JavaScript can still pass a wrong value. To reject such calls, build a checked copy of the file from [Check a discount](#check-a-discount).

```sh
vsc build --checked-exports --outDir checked discount.js
```

The command verifies the file and writes `checked/discount.js` and `checked/discount.d.ts`. The source does not change, and nothing is written if a proof fails. In code, use `compile(paths, { checkedExports: true })`.

Each exported function in the copy checks every call in this order.

1. **Argument types.** Each argument has its declared type. An `int` must be a safe integer, an array must have no holes, and a field of a record must be an own data property.
2. **Preconditions.** Each `@requires` clause is true.
3. **Body.** If it throws, the caller gets that error and nothing else is checked.
4. **Result.** The result has its declared type and each `@ensures` clause is true.

A failed check throws a `TypeError` with the position of the clause, such as `discount.js:6:14 discount precondition failed`. Step 4 finds the cases where something that the proof relied on is false, such as a library that does not do what its contract says.

**Limits.** The build stops with a message if it cannot check a clause exactly.

- A clause with `forall`, `exists` or a helper such as `noNaN` does not run. Use `every` or `some` on an array.
- Parameters can be numbers, strings, booleans, bigints, arrays, records, a `Set` and a `Map`. Library objects are rejected.
- Classes, methods of a constant object, JSX and the extensions `.mts`, `.cts`, `.mjs` and `.cjs` are rejected.
- A module must import other files of the project by a relative path. The output is an ES module that includes the imported `.ts` and `.js` files in the same folders.
- Functions that are not exported have no checks. This includes a function that callers reach only through another exported value, as with `export const api = { discount }`. `@decreases`, `@invariant`, `@assert` and uses of a lemma are only proved.
- Each array parameter is read in full on every call, and the command lists them.
- `@ensures` clauses read scalar parameters and record fields as they were at entry, but an array's elements as they are after the body.
- Fields that a checked function [cannot read](vts/records.md#pass-a-record), such as methods, are checked only if the function copies them into another object.

### Generate tests for trusted functions

To generate Node tests for the [trusted functions](contracts.md) that a module exports, give the build a new `.mjs` file name. Only run generated tests for code you trust to execute.

```sh
vsc build --checked-exports --gen-tests contracts.test.mjs --outDir checked conversions.ts
node --test contracts.test.mjs
```

The test imports the checked copy and calls each trusted export with a fixed set of sample inputs, including `NaN`, `-0`, fractions, empty strings and invalid dates where the type allows them, in up to 256 combinations. It discards inputs that fail the entry checks. A thrown error or a failed result check fails the test and prints the arguments. Add cases of your own for rare preconditions.

The build reports an error instead of overwriting an existing test file.
