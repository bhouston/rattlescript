---
description: Add preconditions, postconditions and loop invariants to JavaScript and TypeScript with JSDoc. See working examples and a reference for each contract tag.
---

# JavaScript and TypeScript with JSDoc

Write one contract expression per line. Use JSDoc types in JavaScript and ordinary type annotations in TypeScript. Contract tags require no runtime imports and leave the function’s behavior unchanged.

The commands below use the `vsc` command from [`verifyscript`](tutorial.md#1-install). Save each example in a file with the name given. In a file that also has untyped or unsupported code, add [`--isolated`](supported.md#default-and-isolated-mode).

The first two sections check one function, in JavaScript and in TypeScript. [Tag lookup](#tag-lookup) lists every tag in one table.

## Check a discount

Save this as `discount.js`. The price and coupon must be nonnegative. The result must stay between zero and the original price. A smaller coupon reduces the price by exactly its value. A coupon worth at least the price makes the purchase free.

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

Try changing `? 0n` to `? price`. The first guarantee allows the original price, and the second is automatically true when `coupon >= price`. Only the final guarantee catches the mistake. For example, a 100-cent coupon on a 100-cent purchase must leave zero to pay.

## Avoid test theater

**What wrong answer would still pass?** In the discount example, a function that always charges full price satisfies the range check. The promise that a coupon can make the purchase free gives a reviewer a reason to reject that implementation. Ben Houston calls the habit of testing what the code happens to do [test theater](https://ben3d.ca/blog/the-rise-of-test-theater).

When adding contracts to existing code, follow a failing input back to its source. Before adding an `@requires`, find where each caller establishes it. Pay particular attention to configuration, network data and files outside the [checked project](tsconfig.md). A JSDoc comment cannot reject a bad value at runtime.

For example, a reconnect helper can prove that its next delay stays below a configured maximum. In [axios-eventsource](https://github.com/bhouston/axios-eventsource/pull/89), the client used a server's `retry: 5000` value directly for the first wait, even when the maximum was 100 ms. The helper ran **after** that wait. Reviewing its precondition exposed the bug. A regression test checked that the next request happened at 100 ms and that the cap still held after a successful reconnect.

When you see a surprising value such as `NaN`, decide what the API should do with it. If the value is invalid, test that the public entry point rejects it or applies the documented default. If it is valid, specify the expected result. Adding an exception to `@ensures` just to make the example pass leaves callers unprotected.

## Check a TypeScript function

In TypeScript, the signature supplies the types of the parameters and of `result`. You can omit `@param` and `@returns`. The contract lines are those of the JavaScript version. Save this as `discount.ts`.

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

When you name a file, `vsc check` checks every function in it, so each one must be typed and supported. [`--isolated`](supported.md#default-and-isolated-mode), which checks only the functions with a contract, is for JavaScript files. For a whole project, see [which files are checked](tsconfig.md#which-files-are-checked).

Here is a second function. Save it as `change.ts`.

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

```sh
vsc check change.ts
```

The caller must pay at least the price. Returning `0n` would satisfy the first guarantee but fail the second whenever the customer overpays. VerifyScript reports the failure at the expression in the comment.

## Tag lookup

The links lead to the rules and an example.

| Tag                                            | Where it goes                                         | What it means                                                                                                                                   |
| ---------------------------------------------- | ----------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------- |
| `@requires`                                    | The comment of a function or method                   | What callers must provide. The checker only considers inputs that satisfy it                                                                    |
| `@ensures`                                     | The comment of a function or method                   | What the function promises. `result` is the return value                                                                                        |
| `@decreases`                                   | The comment of a recursive function, or before a loop | A measure: an integer that stays at or above zero and shrinks in every call or [iteration](#loop-invariants-and-assertions)                     |
| `@invariant`                                   | Before a loop or the callback of `reduce`             | What [holds before the loop and after every iteration](#loop-invariants-and-assertions). On a class, what [every method keeps true](classes.md) |
| `@assert`                                      | Before a statement or a closing brace                 | What [must hold each time execution gets there](#loop-invariants-and-assertions). Later code can use it                                         |
| `@lemma`                                       | Alone on a line of the comment of a function          | Makes the function a [lemma](#state-and-use-a-lemma): a fact with a proof of its own                                                            |
| `@lemma name(a, b)`                            | Before a statement or a closing brace                 | [Uses the lemma](#state-and-use-a-lemma) there for these arguments                                                                              |
| `@trusted`                                     | The comment of a function                             | Callers rely on its contract [without a check of its body](contracts.md#trust-a-function-of-your-own)                                           |
| `@pure`                                        | The comment of a function that takes a function       | Names a [function parameter](supported/functions.md#function-parameters) without effects                                                        |
| `@snapshot`, `@reads`, `@writes`, `@preserves` | The comment of a class or method                      | Contracts for fields. See [Class methods](classes.md)                                                                                           |

- **Name a clause** with `@ensures inRange: low <= result`. A failure then prints [`Postcondition failed [inRange]`](diagnostics.md#name-individual-guarantees).
- **Write a condition** with [`implies(condition, consequence)`](#state-a-conditional-guarantee).
- **Talk about every element** with `every` and `some`, or with `forall` and `exists` over a range of indexes. [Prove an array access is in bounds](#prove-an-array-access-is-in-bounds) lists what a tag can contain.
- **Give types** with `@param` and `@returns` in JavaScript, and with the signature in TypeScript.

Use the exact spelling and case of each tag. The CLI exits with code 1 and the Node API returns a diagnostic for likely typos such as `@ensure` at the start of a JSDoc line. This check catches missing letters, swapped adjacent letters, capitalization errors and `@invariants`. Unrelated custom tags remain available.

## Add a contract to a documented function

You can leave existing documentation as it is and write the contract in a second comment directly before the function. Save this as `empty.js`:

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

As in TypeScript, only the last comment gives the function its parameter and result types, so it must have the type of every parameter. The `@param` and `@returns` types of an earlier comment can be generic types without type arguments, such as `{Array}`, or names that TypeScript does not know. TypeScript reports such a type in the last comment, and in an `@overload`, `@callback` or `@typedef` of any comment. Only `{Array}` is accepted there: it is an array of [values of any type](supported/values.md#arrays-of-any-values).

## State a conditional guarantee

Use `implies(condition, consequence)` in a native contract clause or JSDoc contract, including isolated method specifications. Both arguments must be Boolean. For a function that returns the first number or zero on an empty array, write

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

The checker treats this proof syntax as `!condition || consequence`. It checks the array access only when the guard holds. No runtime helper is imported. In executable TypeScript and JavaScript expressions, use the short-circuit form directly.

A contract in JavaScript or TypeScript cannot call the functions of your program. VerifyScript reads `implies`, `old`, `uintRange` and its other contract functions by name, so it rejects a contract that calls a name which the file, a parameter or a global declaration also binds. An import of the same name from `@verifyscript/core` is allowed.

## Prove an array access is in bounds

Save this as `lookup.js`. The caller must supply a valid index. Try removing the upper bound. VerifyScript will find a length and index for which the access would fail.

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
vsc check discount.js lookup.js
```

Use `@requires` for caller obligations, `@ensures` for guarantees about `result`, and `@decreases` for a recursion measure. These tags work on top-level named JavaScript and TypeScript functions, including functions imported from other checked files. They are static specifications. Check external inputs separately. For a function that cannot be proved, [`@trusted`](contracts.md#trust-a-function-of-your-own) lets callers rely on its contract without a check of its body. In `.vts` files, use native clauses. JSDoc contract tags there are an error. Function bodies use the same subset as TypeScript: `x -= e`, `x++` and `a != b` between same-type primitives check exactly like `x = x - e`, `x = x + 1` and `a !== b`, so overflow and `@type` refinements such as `uint8` still apply. A parameter documented as optional, such as `@param {number} [b]`, is `undefined` if a caller omits it, or takes its constant default, such as `b = 1`. A scalar type can include [`null` or `undefined`](supported/values.md#values-that-can-be-null-or-undefined), as in `{int | null}`. A parameter that takes [any value](supported/values.md#values-of-any-type) is `{unknown}`, `{any}` or `{*}`. The [checked subset](verification.md#what-is-checked) also covers top-level constants, parameter reassignment, block shadowing and the built-in `Math` and `Number` members listed there.

Contract tags can contain string, template and regular expression literals on one line, for example `@ensures result.startsWith("v")`. A literal cannot contain `@`. Tags can also use `forall`, `exists`, [`uintRange`](classes/recipes.md#check-bounded-integer-layout-calculations), the [array functions](classes/recipes.md#prove-dense-array-reductions) such as `noNaN` and the [error predicates](numbers-advanced.md#error-guarantees-on-methods) such as `withinAbsolute` without an import, in the default mode and with `--isolated`, as in `@ensures forall(0, result, (i) => a[i] !== 0n)`, unless the file has its own function with that name. See [Strings](strings.md) for the supported operations. For methods that read or write fields, see [Class methods](classes.md).

## Loop over an array

A [counted `for` loop or `for...of`](vts/loops.md#loop-with-for-and-forof) over a readonly array infers its index bounds and progress. Many simple loops need nothing else. Save this as `count.js` and check it with `vsc check count.js`.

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

When the checker asks for a loop invariant, state what is true at the start of every iteration in a comment before the loop. [Loop invariants](loop-invariants.md) has one example for each common kind of loop. [Loop invariants and assertions](#loop-invariants-and-assertions) describes the tags.

To build an array in a loop, annotate the local and push to it. This function keeps the positive amounts. See [push](vts/collections.md#build-an-array-with-push) for the rules. Here `xs.filter((x) => x > 0)` would verify without an invariant.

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

A `Map`, `ReadonlyMap`, `Set` or `ReadonlySet` parameter supports [the Map and Set subset](vts/collections.md#use-map-and-set). JavaScript code has no non-null assertion, so compare the value of `get` with `undefined` or give a fallback. A contract can use `m.get(k)!`:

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

## Loop invariants and assertions

Comments for loops, `reduce` callbacks and assertions can stand inside a function or a [class method](classes.md) that is checked, and inside a [function with statements inside such a function](supported/functions.md#functions-inside-functions). They need no import and do nothing at runtime. This function finds the last element that reaches a limit. Save it as `reaches.js`. It verifies in the default mode and with `--isolated`.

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

- **`@invariant` and `@decreases` before a loop** mean the same as calls of the imported `invariant(...)` and `decreases(...)` at the start of its body. An invariant must hold before the loop and after every iteration. In a loop such as `while (++i < n)`, that means [each time after the update](vts/loops.md#update-the-counter-in-the-condition). The measure is an integer that stays at or above zero and shrinks in every iteration. Both can use the counter of a `for` loop and the index of `for (const [i, x] of xs.entries())`, but not the element or a local of the body. Use as many `@invariant` tags as you need and at most one `@decreases`. Leave one out if the checker can [infer it](vts/loops.md#infer-bounds-and-progress-for-an-integer-scan).
- **`@invariant` before the callback of `reduce`** means the same as a call of the imported `invariant(...)` at the start of its body. Write the comment directly before the arrow function, as in `xs.reduce(/** @invariant sum >= 0 */ (sum, x) => sum + x, 0)`. The callback can have a block or a single expression as its body. The invariant can use the accumulator, the index and names from outside the callback, but not the element. See [fold an array with reduce](vts/collections.md#fold-an-array-with-reduce) for what it must say.
- **`@assert` before a statement** must hold each time execution gets there. Later code can use the fact. A false one fails with a counterexample. It does not narrow a TypeScript type.
- **`@assert` before the closing brace of a block** must hold each time execution gets to the end of that block: the end of a loop body, of a branch or of a function. It means the same as a call of the imported `assert(...)` as the last statement there, so the last thing in a block needs no statement after it.
- **`@assert` before a branch or a loop body without braces** must hold each time execution gets into that branch or starts that turn of the loop. In `if (c)`, then the comment on a line of its own, then `r = n;`, it means `if (c) { assert(...); r = n; }`. Before the `if` of an `else if` on its own line it holds only in the `else` branch.
- **`@assert` after the last statement of a `case` or `default`**, before the next `case` or the closing brace of the `switch`, must hold each time execution gets to the end of that clause, also when it came from the clause above without a `break`. It means a call of `assert(...)` as the last statement of the clause. After a `case` without statements it holds only when the `switch` enters at that `case`.

This loop ends with an assertion about the counter after the step. Save it as `count.js`.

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

The comment starts with `/**`. Before a loop, a statement or a closing brace it stands on its own line. For `@assert` the statement is one of a block, one after a `case` of a `switch`, or the whole branch of an `if` or the whole body of a loop without braces. Before a callback it can share the line with the call. An expression can have several lines. In `--isolated` mode and in class methods, a value with the plain type `number` is binary64 unless you use `--safe-integer`, so give a counter that a measure uses an integer bound such as `int` or a length.

A comment that the checker cannot use is an error, for example before another statement, inside the callback of an array method, before the callback of another method than `reduce`, in a class inside a function, or in a function that is not checked. Inside a function that is inside a checked one, a comment is read where a call of `assert(...)`, `invariant(...)` or `decreases(...)` could stand, and is an error where that function is unsupported, as in a method or with `--isolated`, and where nothing calls that function. Before a closing brace or a `case`, only the last `/**` comment is read, nothing but white space can follow it, and the brace must end a block of statements or a `switch`. A comment at the end of an object, a class or the body of a callback is an error, and so is one before the first `case` of a `switch`, and one after a `return`, `throw`, `break` or `continue`, because nothing gets to it. That holds also after the braces of a `case` that end with one of them, as in `case 1: { n = 1; break; }`. An `@assert`, `@lemma` or `@invariant` comment, or a call of `assert(...)`, `invariant(...)` or a lemma, is an error with `Nothing gets to this` at any place that the code before it always leaves: after an `if` whose two branches leave, after a `try` whose block and `catch` leave, after a `switch` with a `default` whose last `case` leaves and that has no `break`, and in a block after one of these. Only the form of the code decides this. A condition that is never true, a loop that never ends and a function that nothing reachable calls get no message. A comment before a branch without braces is an error when the branch is a `let`, `const`, function or class declaration, when it shares the line of the `if`, `else` or loop head, and before the statement of a label. So is `@decreases` or `@assert` before a callback, and a second comment before the same callback. Labeled loops and `do` loops are unsupported.

## State and use a lemma

A lemma is a fact with a proof of its own. Use one where the solver does not find a proof alone, which the report shows as `Inconclusive solver result`. Save this as `spread.js`. Without the comment in `spread`, the check of its guarantee is inconclusive: that each element is at most its right neighbor does not directly say that the first is at most the last.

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

- **`@lemma` alone on a line of the comment of a function** makes the function a lemma. Its `@requires` tags say when the fact holds, its `@ensures` tags state the fact and its body is the proof. VerifyScript checks it like any other function, even if nothing uses it. The body can call the lemma itself, which is a proof by induction and needs a `@decreases` measure, and other lemmas. The rules are those of a [`lemma function`](vts/proofs.md#reuse-a-proof-in-a-native-module) in a `.vts` module: the parameters are scalars or read-only arrays, the result is `void`, there is at least one `@ensures`, and the body cannot throw, change anything or call a function that is no lemma.
- **`@lemma name(a, b)` before a statement, the closing brace of a block or the end of a `case`** uses the lemma there, in each place where `@assert` can stand. The checker proves the preconditions of the lemma for these arguments, and a use that does not meet them fails with a counterexample. Later code on that path can use its guarantees. The arguments are expressions without effects, as in `@assert`. The comment stands on its own line, can share a comment with `@assert` tags and can appear several times.

Nothing calls the lemma when the program runs. A call such as `ordered(xs, 0, 0);` outside a lemma is an error, because it would run. The function itself stays in the file. A file can import a lemma from another checked `.ts` or `.js` file by name and use it in a comment. TypeScript's `noUnusedLocals` and linters do not read these comments, so they report a lemma or an import that only comments use. Exporting the lemma avoids that in its own file.

A lemma that fails its own proof proves nothing: each function that uses it is reported with `Unverified callee`. A name that is no lemma, a wrong number or type of arguments and a comment that is not directly before a statement or a closing brace are errors.

A lemma must be a top-level function declaration with a body. `@lemma` is unsupported with `@trusted` and on a function that a declaration file of a package declares. A `.ts` or `.js` file cannot import a lemma from a `.vts` module.

A use stands in a top-level function, or in a [function inside one](supported/functions.md#functions-inside-functions) that has statements. A use in a method of a class, or in the callback of an array method, is an error, and so is a method that calls a function with a use. A use before a `case` belongs to the end of the case above it, so it holds only where that case falls through: after a `break` or a `return`, and before the first `case`, it is an error. With `--isolated`, a function uses the lemmas of its own file, and a lemma from an import is an error.

## Check array callbacks

JSDoc contracts and function bodies can use `every`, `some`, `find`, `findIndex`, `findLast`, `findLastIndex`, `map`, `filter` and `reduce` with inline arrow callbacks, as described in [array callbacks](vts/collections.md#check-array-callbacks), and [`includes`, `indexOf`, `slice` and spread](vts/collections.md#search-copy-and-join-arrays). Write fold invariants in a [comment before the reducer](#loop-invariants-and-assertions). Declare an array result with `@returns {readonly int[]}`. For example:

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

## Use helpers in TypeScript or JavaScript

You can also write contracts as calls to imported helpers and keep your current build. Both forms use the same checker. These calls stay in your program, so install the package as a dependency with `npm install @verifyscript/core`. Save this as `increment.ts`.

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

You can combine tags with imported helpers. The checker reads the tags before the clauses at the start of the body, and those before a loop or a `reduce` callback before the clauses at the start of its body.

Remove the `requires` line and the check reports `Unsafe integer arithmetic` at `x = 9007199254740991`. In plain JavaScript, type the callback parameter with JSDoc, as in [refund.js](https://github.com/bhouston/verifyscript/blob/main/examples/refund.js). The repository has [more examples](https://github.com/bhouston/verifyscript/blob/main/examples/README.md).

| Source       | How contracts are written                      | Runtime behavior                                                                                                                  |
| ------------ | ---------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------- |
| `.vts`       | Native clauses before function and loop bodies | VerifyScript erases every proof clause and keeps function contracts as JSDoc comments                                             |
| `.ts`, `.js` | JSDoc contract tags                            | Comments only. [`--checked-exports`](#check-calls-at-run-time) writes a copy with runtime checks                                  |
| `.ts`, `.js` | Imported helpers, with JSDoc types for JS      | Your build retains calls. `requires`, `assert` and `invariant` throw on failure. `ensures` and `decreases` do no runtime checking |

## Check calls at run time

A proof covers only the calls that VerifyScript checked. A caller in plain JavaScript can still pass a wrong value. To reject such calls, write a checked copy of the file from [Check a discount](#check-a-discount):

```sh
vsc build --checked-exports --outDir checked discount.js
```

The command verifies the file and writes `checked/discount.js` and `checked/discount.d.ts`. The source does not change. If a proof fails, nothing is written. In code, use `compile(paths, { checkedExports: true })`.

To generate Node tests for the [trusted functions](contracts.md) that a TypeScript or JavaScript module exports, give the build a new `.mjs` file name. Only run generated tests for code you trust to execute.

```sh
vsc build --checked-exports --gen-tests contracts.test.mjs --outDir checked conversions.ts
node --test contracts.test.mjs
```

The build leaves an existing test file alone and reports an error. The test imports the checked copy. For each trusted export it tries a fixed set of sample inputs, including `NaN`, `-0`, fractions, empty strings and invalid dates where the type allows them. It tries corresponding samples together and up to 256 combinations. It discards inputs that fail the entry checks. If none qualify, Node marks the test skipped. Otherwise, a thrown error or failed result check fails the test and prints the arguments. Add cases of your own for rare preconditions.

For a trusted Date factory marked `@fresh`, the test calls it twice with the same inputs. It rejects a result that is an argument, a value returned by a sampled callback or the same Date as the other result. A callback parameter that the contract does not mention can have one plain call signature returning a Date, such as `(x: Date) => Date`. The checked copy checks that the argument is a function. The generated test tries callbacks that create a Date and one that returns its Date argument, and tries `undefined` for an optional callback. These samples can expose shared objects. They cannot rule out other aliases or references kept elsewhere.

An exported function in the copy checks each call in this order:

1. Each argument has its declared type. A parameter of type `unknown` or `any`, or an element of an array of them, accepts everything. An `int` must be a safe integer, and a value of type `'up' | 'down'` must be one of the two. An array must have no holes, and every element is checked. A field of a record must be an own data property. Fields that a checked function [cannot read](vts/records.md#pass-a-record), such as methods, are checked only if the function copies them into another object, as in `f({ x: o.tags })`. They must then be own data properties too. A parameter with a default is checked after the default applies.
2. Each `@requires` clause is true.
3. The body runs. If it throws, the caller gets that error and nothing else is checked.
4. The result has its declared type and each `@ensures` clause is true. The clauses read scalar parameters and the fields of records as they were at entry. An array is not copied, so they read its elements after the body. The two differ only if a library changes the array. This check applies to functions with an `@ensures` clause or a result type such as `uint8`.

A failed check throws a `TypeError` with the file, line and column of the clause, such as `discount.js:6:14 discount precondition failed`. The proof already covers step 4 if everything it relied on is true. The check finds the cases where it is not, such as a library that does not do what its contract says.

A clause has the same meaning as in the proof. The build stops with a message if it cannot check something exactly:

- A clause with `forall`, `exists` or a helper such as `noNaN` does not run. Use `every` or `some` on an array.
- Parameters can be numbers, strings, booleans, bigints, arrays, records, a `Set` and a `Map`, whose values and entries are read as an array. Library objects are rejected.
- Classes, JSX and the extensions `.mts`, `.cts`, `.mjs` and `.cjs` are rejected.
- A module must import other files of the project by a relative path.

`@decreases`, `@invariant`, `@assert` and the uses of a [lemma](#state-and-use-a-lemma) are only proved. They add no runtime checks. An exported lemma is checked like any other exported function, and a call of it runs its proof.

The output is an ES module. It includes the `.ts` and `.js` files that the module imports, in the same folders. Functions that are not exported have no checks. An exported function checks every call, including calls from its own module. Each of its array parameters is read in full on every call, and the command lists them. Declarations of files with types such as `int` import them from `@verifyscript/core`.
