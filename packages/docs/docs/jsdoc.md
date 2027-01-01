---
description: Add preconditions, postconditions and loop invariants to JavaScript and TypeScript with JSDoc tags, with a working example for each task.
---

# JavaScript and TypeScript with JSDoc

Use `@requires` to state what callers must provide and `@ensures` to state what the function guarantees when it returns normally.

The examples use the `vsc` command from [`verifyscript`](tutorial.md#1-install). For every tag and where it goes, see the [JSDoc Reference](jsdoc-reference.md).

## Check a discount

A contract is a set of tags in the comment above a function. `@requires` says what callers must provide. `@ensures` says what the function promises about `result`, its return value. Each tag holds one JavaScript expression. The tags are comments, so they need no import and do not change what the function does.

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

The check passes: for every nonnegative price and coupon, the result stays between zero and the price, a smaller coupon reduces the price by exactly its value, and a coupon worth at least the price makes the purchase free.

Change `? 0n` to `? price` and the check fails with a counterexample. Only the last guarantee catches this mistake, because the first allows the original price and the second is true whenever `coupon >= price`.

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

A failure is reported at the expression in the comment. In this second function, returning `0n` would satisfy the first guarantee and fail the second whenever the customer overpays. Save it as `change.ts`.

```ts
/**
 * @requires paid >= price && price >= 0n
 * @ensures result >= 0n
 * @ensures result + price === paid
 */
export function change(paid: bigint, price: bigint): bigint {
  return paid - price;
}
```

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

A tag can use `forall` and `exists` over a range of indexes, as in `@ensures forall(0, result, (i) => a[i] !== 0n)`, and `every` and `some` on an array. It can also use [`uintRange`](classes/recipes.md#check-bounded-integer-layout-calculations), the [array functions](classes/recipes.md#prove-dense-array-reductions) such as `noNaN`, the [error predicates](numbers-advanced.md#error-guarantees-on-methods) such as `withinAbsolute` and the [string operations](strings.md). For methods that read or write fields, see [Class methods](classes.md).

**Limits.**

- Contract tags go on top-level named functions and [class methods](classes.md). In a `.vts` file they are an error: use [native clauses](vts.md).
- A contract cannot call the functions of your program, except a [specification](#name-a-property-with-a-specification). VerifyScript reads `implies`, `old`, `forall` and its other contract functions by name, so it rejects a contract that calls such a name when the file, a parameter or a global declaration also binds it. An import of that name from `@verifyscript/core` is allowed.
- A top-level function’s `@requires` or `@ensures` condition can continue on later lines. Start the expression on the tag’s line. A string, template or regular expression literal in a tag stays on one line. TypeScript reads an `@` after a space as the start of a tag, also in a literal. Write that one as `\x40`, as in `' \x40home'`, and also the `@` of `{@link` and of a contract tag such as `@ensures`.
- A parameter documented as optional, such as `@param {number} [b]`, is `undefined` when the caller omits it, or takes its constant default. A type can include [`null` or `undefined`](supported/values.md#values-that-can-be-null-or-undefined), as in `{int | null}`, and `{unknown}`, `{any}` or `{*}` takes [any value](supported/values.md#values-of-any-type).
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

`implies` means `!condition || consequence`, and the checker checks the array access only where the condition holds. Both arguments must be Boolean. In executable code, write the `||` form directly.

## Name an entry value

Use `@snapshot name = expression` to name a value that several clauses need. The expression has the value that it has when the function is called, and later snapshots and every `@ensures` can use the name.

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

- A local of the body can have the same name, as `distance` does here. The two are separate, so the check compares them. A `var` or a parameter needs another name.
- The value is a number, bigint, boolean or string. It can use scalar parameters and earlier snapshots. In an [async function](supported/async.md) or a function that [changes an object parameter](vts/records.md#change-a-record), it can also read fields and array elements.
- Unless the function changes an object parameter, `@requires`, `@decreases` and the comments in the body cannot use the name. Code never can.
- For a class method, see [its rules for snapshots](classes/isolated.md#name-an-entry-value).

## Loop over an array

A [counted `for` loop or `for...of`](vts/loops.md#loop-with-for-and-forof) over a readonly array infers its index bounds and progress, so many simple loops need no annotation. Save this as `count.js` and run `vsc check count.js`.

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

When the checker asks for a loop invariant, write what is true at the start of every iteration in a comment before the loop. To build an array in a loop, annotate the local and [push](vts/collections.md#build-an-array-with-push) to it. This function keeps the positive values.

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

[Loop invariants](loop-invariants.md) has one example for each common kind of loop.

A `Map`, `ReadonlyMap`, `Set` or `ReadonlySet` parameter supports [the Map and Set subset](vts/collections.md#use-map-and-set). JavaScript has no non-null assertion, so compare the value of `get` with `undefined` or give a fallback. A contract can use `m.get(k)!`.

```js
/**
 * @param {ReadonlyMap<string, int>} counts
 * @param {string} item
 * @returns {int}
 * @ensures counts.has(item) || result === 0
 */
export function stockOrZero(counts, item) {
  return counts.get(item) ?? 0;
}
```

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

`@invariant`, `@decreases` and `@assert` go in a `/**` comment inside a checked function or [class method](classes.md). This function finds the last element that reaches a limit. Save it as `reaches.js`.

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

- **`@invariant` before a loop** must hold before the loop and after every iteration. Use as many as you need. It can use the counter of a `for` loop and the index of `for (const [i, x] of xs.entries())`, but not the element or a local of the body.
- **`@decreases` before a loop** gives an integer measure that stays at or above zero and shrinks in every iteration. Use at most one. Leave it and the invariants out where the checker can [infer them](vts/loops.md#infer-bounds-and-progress-for-an-integer-scan).
- **`@invariant` before the callback of `reduce`**, as in `xs.reduce(/** @invariant sum >= 0 */ (sum, x) => sum + x, 0)`, can use the accumulator, the index and outer names, but not the element. See [fold an array with reduce](vts/collections.md#fold-an-array-with-reduce).
- **`@assert` before a statement** must hold each time execution gets there, and later code can use the fact. A false one fails with a counterexample. It does not narrow a TypeScript type.
- **`@assert` before a closing brace** must hold at the end of that block: a loop body, a branch, a function, or a `case` of a `switch`.

Each tag means the same as a call of the imported [`invariant(...)`, `decreases(...)` or `assert(...)`](#use-helpers-in-typescript-or-javascript) at that place.

**Limits.**

- The comment stands on its own line. Before a `reduce` callback it can share the line with the call.
- A comment that the checker cannot use is an error. Examples are a comment inside the callback of an array method, in a function that is not checked, and at a place that no execution reaches, such as after a `return`.
- Before a branch or a loop body without braces, `@assert` holds on entry to that branch or iteration. Before the `if` of an `else if` on its own line, it holds only in the `else` branch.
- In a loop such as `while (++i < n)`, an invariant holds [each time after the update](vts/loops.md#update-the-counter-in-the-condition).
- With `--isolated` and in class methods, a plain `number` is binary64 unless you use `--safe-integer`. Give a counter that a measure uses an integer type such as `int`.
- Before a [`do` loop](vts/loops.md#run-the-body-first-with-do-and-while), `@invariant` is about the start of each pass, also the first one.
- Labeled loops are unsupported.

## Avoid test theater

Ask of each contract which wrong answer would still pass. In the discount example, a function that always charges full price satisfies the range check. Only the promise that a coupon can make the purchase free rejects it. Ben Houston calls the habit of testing what the code happens to do [test theater](https://ben3d.ca/blog/the-rise-of-test-theater).

- **Trace each `@requires` to its callers.** Before you add one, find where each caller establishes it, above all for configuration, network data and files outside the [checked project](tsconfig.md). A JSDoc comment cannot reject a bad value at run time.
- **Decide what a surprising value means.** When a counterexample has a value such as `NaN`, decide whether the API accepts it. If not, test that the public entry point rejects it or applies the documented default. If so, specify the result. An exception added to `@ensures` only to make the check pass leaves callers unprotected.

In [axios-eventsource](https://github.com/bhouston/axios-eventsource/pull/89), a reconnect helper proved that its next delay stays below a configured maximum. Reviewing its precondition showed that the client used a server's `retry: 5000` value directly for the first wait, before the helper ran, even with a maximum of 100 ms.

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

Only the last comment gives the function its types, so it must have the type of every parameter. An earlier comment can use types that TypeScript does not accept there, such as `{Array}` without type arguments.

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
- With `--isolated`, a top-level function declaration can call a specification from the same file.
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

The comment does not call the lemma when the program runs. A build with `--checked-exports` drops a module-local lemma from the JavaScript when only comments and its own proof name it. It keeps exported lemmas and conservatively keeps local ones if the module uses `eval`. A file can import a lemma from another checked `.ts` or `.js` file by name.

**Limits.**

- A lemma is a top-level function declaration with a body. Its parameters are scalars or read-only arrays, its result is `void`, it has at least one `@ensures`, and its body cannot throw, change anything or call a function that is not a lemma. These are the rules of a [`lemma function`](vts/proofs.md#reuse-a-proof-in-a-native-module) in a `.vts` module.
- A call such as `ordered(xs, 0, 0);` outside a lemma is an error, because it would run.
- A use stands in a top-level function or in a [function inside one](supported/functions.md#functions-inside-functions). A block callback of an array method such as `every` can use a lemma before a statement. The preconditions must hold for every array index that can reach the use, including any branch conditions.
- A class method can use a top-level lemma from its own file with scalar arguments and read-only array parameters of booleans, strings or bigints. The proof may call itself with a decreasing measure. It cannot depend on other functions.
- A lemma that fails its own proof proves nothing. Each function that uses it is reported with `Unverified callee`.
- `@lemma` is unsupported with `@trusted` and on a function declared by a package's declaration file. For a lemma from a `.vts` module, use a [proof-only import](#use-native-proofs-without-a-runtime-import) in a whole-module check. With `--isolated`, a function can also use a lemma imported by name from a relative JavaScript module. Export the lemma directly on its function declaration, and use the imported name only in comments.
- VerifyScript counts a lemma comment as a use when checking with `noUnusedLocals`. A separate TypeScript or linter run can still flag a lemma that only comments use. Exporting the lemma avoids that.

### Use native proofs without a runtime import

For whole-module checking, put one named `@import` comment on the first line of a TypeScript or JavaScript module. The target must be a relative `.vts` file. For example, if `facts.vts` exports a lemma `right` proving `x === x` for a bigint, this module checks its use under a local name.

```ts
/** @import { right as prove } from './facts.vts' */
/** @ensures result === x */
export function identity(x: bigint) {
  /** @lemma prove(x) */
  return x;
}
```

Only contracts and proof comments may use the imported names. A named specification works in a contract too. A runtime export guard must still be expressible without the proof module. An ordinary JavaScript import of a `.vts` file would run at startup and is unsupported.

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

Remove the `requires` line and the check reports `Unsafe integer arithmetic` at `x = 9007199254740991`. In plain JavaScript, type the callback parameter with JSDoc, as in [refund.js](https://github.com/bhouston/verifyscript/blob/main/examples/refund.js). The repository has [more examples](https://github.com/bhouston/verifyscript/blob/main/examples/README.md).

Helpers have a cost that tags do not. `@verifyscript/core` becomes a runtime dependency that brings Z3 and TypeScript with it, about 64 MB installed. Importing it loads the whole checker: on an Apple M3 with Node 26, the median startup of an empty script went from 0.03 s to 0.10 s. It imports Node.js modules, so keep it out of browser code.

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

1. **Argument types.** Each argument has its declared type. An `int` must be a safe integer, an array must have no holes, and a field of a record must be an own data property. A parameter with a default is checked after the default applies.
2. **Preconditions.** Each `@requires` clause is true.
3. **Body.** If it throws, the caller gets that error and nothing else is checked.
4. **Result.** The result has its declared type and each `@ensures` clause is true.

A failed check throws a `TypeError` with the position of the clause, such as `discount.js:6:14 discount precondition failed`. The proof already covers step 4 if everything it relied on is true. The run-time check finds the cases where it is not, such as a library that does not do what its contract says.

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

The test imports the checked copy and calls each trusted export with a fixed set of sample inputs, including `NaN`, `-0`, fractions, empty strings and invalid dates where the type allows them, in up to 256 combinations. Inputs that fail the entry checks are discarded, and the test is skipped if none qualify. A thrown error or a failed result check fails the test and prints the arguments. Add cases of your own for rare preconditions.

- The build reports an error instead of overwriting an existing test file.
- For a trusted Date factory marked `@fresh`, the test calls it twice with the same inputs. It fails if a result is an argument, a value returned by a sampled callback or the same Date as the other result. This can expose shared objects but cannot rule out other aliases.
