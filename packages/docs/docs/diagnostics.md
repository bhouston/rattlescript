# Diagnosing failures and reviewing guarantees

A failed proof gives a real counterexample, a model that your program may not reach, or no answer. The last line of the diagnostic says which.

## What to do with each result

| Last line                                                       | What it is                                                                 | What to do                                                                                                                                                   |
| --------------------------------------------------------------- | -------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `Counterexample`                                                | Concrete inputs that break the contract                                    | Run the function on them. Fix the code, or correct the contract if it says the wrong thing. [Save it as a test](#turn-counterexamples-into-regression-tests) |
| `Solver model (may be abstract)`                                | A state that the model allows. It might be unreachable from any real input | Reproduce it in JavaScript first. If you cannot, strengthen a loop invariant or the contract of a helper                                                     |
| `Inconclusive solver result for …` as the message, and no model | The solver timed out or gave up. It is neither a proof nor a bug           | Try tighter input bounds, smaller functions, or `int` or `bigint` instead of fractions                                                                       |

A message without a model can also be a type error or code that VerifyScript does not support. See [Common rejections](supported/rejections.md) and [Unsupported features](unsupported.md) for what to write instead.

On trusted code, [compare a replacement with its model](cli-guide.md#compare-a-replacement-with-its-model) or [replay a default export](cli-guide.md#replay-a-default-export) to see what happens when Node runs the example.

### `Counterexample`

A `Counterexample` lists values that you can pass to the function. A shop takes a coupon and store credit, and each must fit the price. Save this as `checkout.js`.

```js
/**
 * @param {bigint} price
 * @param {bigint} coupon
 * @param {bigint} credit
 * @returns {bigint}
 * @requires coupon >= 0n && coupon <= price
 * @requires credit >= 0n && credit <= price
 * @ensures result >= 0n
 */
export function amountDue(price, coupon, credit) {
  return price - coupon - credit;
}
```

```sh
vsc checkout.js
```

```text
checkout.js:8:13  Postcondition failed
  8 |  * @ensures result >= 0n
    |             ^
  Counterexample  price = 1, coupon = 1, credit = 1, $result = -1
0 verified, 1 diagnostics
```

- **The first line** gives the file, line and column, and the kind of failure. `Postcondition failed` means an `@ensures` did not hold.
- **The source line** has a caret under the promise that broke.
- **The last line** gives inputs that break it, and `$result` is what the function returned. The coupon and the credit each fit the price alone. Together they make the amount negative.

Run the values: `amountDue(1n, 1n, 1n)` in Node gives `-1n`. Then decide which is wrong, the code or the contract. Here it is the code, so fix the body and rerun the check.

```js
export function amountDue(price, coupon, credit) {
  const due = price - coupon - credit;
  return due > 0n ? due : 0n;
}
```

If callers never pass such values, say so with a `@requires` instead, and check that every caller guarantees it. The values can differ between runs.

### `Solver model (may be abstract)`

An abstract model describes a state that the checker's model allows. Your program may never reach it, so reproduce it in JavaScript before you treat it as a bug.

```text
count.vts:7:15  Loop invariant not preserved
  7 |     invariant 0 <= i && i <= n && k === i;
    |               ^
  Solver model (may be abstract)  n = 1, k (iteration start) = 0, i (iteration start) = 0, k (iteration end) = 2, i (iteration end) = 1
```

The checker looks at one arbitrary iteration of a loop and assumes only what the invariants say at its start. For a call, it assumes only the contract of the function that is called. An abstract model can come from either.

- **If you can reproduce it,** it is a bug. Here it is: the invariant `k === i` holds at the start, but `k` grows by two per iteration, so it fails at the end.
- **If you cannot,** the checker knows too little about the state. Add what is true to the loop invariant, or to the `@ensures` of the helper whose result appears in the model. [With `reduce`](common-functions.md#with-reduce) shows a total that needs one invariant.

### `Inconclusive solver result`

The solver reached a limit or gave up without a model. The check fails, and nothing is known about the function. The message says what happened.

Try tighter input bounds, smaller functions, or `int` or `bigint` instead of fractions. Where the solver does not find a proof alone, a [lemma](jsdoc.md#state-and-use-a-lemma) can state the missing fact.

## Read a model

A model prints the values of the inputs, and `$result` for a failed postcondition.

```text
total.vts:2:11  Postcondition failed
  2 |   ensures result === x + y;
    |           ^
  Counterexample  x = 0, y = NaN, $result = NaN
  This failure needs an input that is NaN or infinite. NaN === NaN is false, so compare with Object.is if NaN is intended, or require finite inputs
```

- **Hints.** The line under the model appears only when the solver proves that this clause cannot fail with ordinary inputs. It says whether the failure needs NaN, an infinity or a negative zero, and suggests a change. [Clamp a number that might be NaN](common-functions.md#clamp-a-number-that-might-be-nan) and [Add up fractions](common-functions.md#add-up-fractions) show the two usual answers: handle NaN in the body, or rule it out with a `@requires`.
- **Inputs left out.** The CLI leaves out inputs that cannot affect the failure.
- **Arrays.** An array of up to eight elements prints in full, as in `xs.length = 1, xs = [-1]`. A longer array lists only the cells read on the failing path, such as `xs[50] = 5`, and is always abstract.
- **Loops.** A failure inside a loop body also shows the loop variables at the start of that iteration. That state satisfies the loop test and the invariants. It need not be reachable from the inputs shown.

```text
sum.vts:8:5  Unsafe integer arithmetic
  8 |     total += xs[i];
    |     ^
  Solver model (may be abstract)  xs.length = 1, xs = [-1], total (iteration start) = -9007199254740991, i (iteration start) = 0
```

JSON and API diagnostics carry the hint as `hint`, keep every input in `counterexample`, list the names that do not matter in `irrelevant`, and set `abstract: true` for abstract models.

## Turn counterexamples into regression tests

`check --gen-tests` writes a Node test that calls the original export with the solver’s inputs and checks the failed postcondition. Generation never executes your module. Running the test does.

Save this as `clamp.ts`. It imports the helpers, so install `@verifyscript/core` as well.

```ts
import { ensures, requires } from '@verifyscript/core';

export function brokenClamp(x: bigint, low: bigint, high: bigint): bigint {
  requires(low <= high);
  ensures((result: bigint) => low <= result && result <= high);

  if (x < low) return low;
  if (x > high) return x; // Bug: this branch should return high.
  return x;
}
```

```sh
vsc check --gen-tests clamp.test.mjs clamp.ts
node --test clamp.test.mjs
```

The first command exits with 1 because verification failed. The generated test fails too. Change the high branch to `return high;` and rerun the same test to confirm the fix.

**Details**

- Use a new `.mjs` path in an existing directory. The CLI never overwrites a file, and writes nothing if there are no eligible cases.
- Use the project's TypeScript loader, for example `node --import tsx --test clamp.test.mjs`, if Node cannot import the source directly.
- The generator supports concrete scalar and short array inputs to named JS and TS exports. It skips abstract models, native modules, default exports, async functions, postconditions with calls or quantifiers, and other kinds of failures. A skipped case still counts as a verification failure.
- If the function [may throw](supported/statements.md#functions-that-throw), its test is skipped when the call throws, because the postcondition describes only results.
- The API `verifyWithTests(paths, testFile, options)` returns the report plus a `tests` string without writing to disk. It and `--gen-tests --json` include a `generation` object with `generated` and `skipped` counts and the reason for each skipped case.

## Name individual guarantees

A function with several guarantees can give each one a name, and a failure then prints it, as in `Postcondition failed [inRange]`.

```text
ensures inRange: low <= result && result <= high;
ensures unchanged: x < low || x > high || result === x;
```

Use the same syntax in JSDoc, as in `@ensures inRange: low <= result && result <= high`. JSON and API diagnostics carry `clause: "inRange"`.

Names start with an ASCII letter or underscore and may also contain digits. They must be unique within the function. A name does not change what is proved.

## Suggest a first contract

`vsc suggest` reads functions that have no contract and proposes preconditions.

```ts title="average.ts"
export function average(total: bigint, count: bigint): bigint {
  return total / count;
}
```

```console
$ vsc suggest average.ts
average.ts:2:10  average: Division by zero
  2 |   return total / count;
    |          ^
  Counterexample  count = 0
  Suggestion  @requires count !== 0n
1 suggestions, 0 not checked
```

A suggestion describes what the code does, not what it should do, so review it. The command writes no file, and no proof uses a suggestion as a fact. There are two kinds:

- **A failure** of a built-in check, such as a division by zero or an array index out of bounds, with its counterexample. The command proposes a precondition and keeps it only if the checker then stops reporting the failure. Otherwise the report says `No simple precondition found`.
- **A guard**: an `if` without `else` at the start of the body that only throws, such as `if (n < 0) throw new RangeError()`. The suggestion is the condition under which it does not throw, here `@requires n >= 0`. If the guard is the way the function handles input that callers are allowed to pass, the precondition is wrong.

The checker stops at the first failure in a function. After a precondition removes one failure, the command checks again with it and reports the next one, so add the suggestions for a function together, in order.

**Details**

- The command checks top-level functions and named class methods without a contract, in the files that you name. It skips `.vts` files.
- For numbers, `n >= 0` is stricter than the guard `if (n < 0) throw`: the guard lets `NaN` pass. The suggestion says so in a note.
- Code that the command cannot check, such as unsupported syntax or a type error, is listed as `Not checked` with the reason.
- The command exits with 0 when it has run, whatever it suggests. The options that select the project and the numeric mode are those of `vsc check`, and `--json` prints the report.

The API is `suggestContracts(paths, options)`.

```js
import { suggestContracts } from '@verifyscript/core';

const { suggestions, unsupported } = await suggestContracts(['average.ts']);
for (const { name, line, message, requires } of suggestions) {
  console.log(name, line, message, requires ? '@requires ' + requires : '');
}
```

## Suggest postconditions and loop annotations

`vsc suggest --ensures` checks possible return guarantees, and `vsc suggest --loops` shows inferred loop annotations. Either flag replaces the default precondition report, and you can combine them.

```ts title="bounds.ts"
export function floorAt(x: bigint, low: bigint): bigint {
  if (x < low) return low;
  return x;
}
```

`vsc suggest --ensures bounds.ts` proves `@ensures result >= low` and `@ensures x < low || result === x` independently. This mode looks for a top-level function with an `if` comparing two `bigint` or two `number` parameters and two paths that return those parameters. A suggestion can be proved, refuted, inconclusive or unsupported. Review it before you copy a clause into your contract.

```ts title="scan.ts"
/** @requires n >= 0n */
export function scan(n: bigint): bigint {
  let i = 0n;
  while (i < n) {
    i += 1n;
  }
  return i;
}
```

`vsc suggest --loops scan.ts` suggests `@invariant 0n <= i && i <= n` and `@decreases n - i`. Insert both in one JSDoc block immediately before the loop. This mode reads `while`, `do` and `for` loops in top-level functions. It shows a group of clauses only when the function verifies with them.

Add `--json` or call `suggestAnnotations(paths, { ensures: true, loops: true })` from `@verifyscript/core` to read the suggestions in code. The command does not change your files.

## Find clauses that did not get a proof

`vsc check --clause-coverage` reports the status of each clause on its own. Save this as `quotient.ts` and run `vsc check --clause-coverage quotient.ts`.

```ts
/**
 * @requires d > 0n
 * @ensures sign: result >= 0n
 * @ensures exact: result * d === 5n
 */
export function quotient(d: bigint): bigint {
  return 5n / d;
}
```

The checker assumes `d > 0n`, proves `sign` and refutes `exact` for `d = 2n`. Integer division rounds down here, so multiplying the result by two gives four. Change `===` to `<=` and both guarantees verify.

| Status         | Meaning                                                                    |
| -------------- | -------------------------------------------------------------------------- |
| `proved`       | The clause holds under the verifier's model                                |
| `refuted`      | The clause fails under the verifier's model                                |
| `assumed`      | A precondition. It does not count toward proof coverage                    |
| `trusted`      | A clause of a trusted declaration. It does not count toward proof coverage |
| `inconclusive` | The solver could not establish the clause                                  |
| `unsupported`  | A translation problem                                                      |
| `unchecked`    | A check was missing or verification stopped early                          |
| `unreachable`  | Every checked path to that clause was ruled out                            |

Use `vsc check --require-clause-coverage` in CI to fail if any proof clause lacks a proof, even if the function otherwise passes. Use `--require-postconditions` to also require a guarantee on functions that have none.

**Details**

- Coverage counts explicit `requires`, `ensures`, `assert`, `invariant` and `decreases` clauses in your sources. Built-in checks, implicit type refinements and external declaration packs are separate.
- An earlier clause may pass in a function that fails later. Use the overall result to decide whether the function verified.
- Add `--json` to read the `clauses` array, or call `verifyWithClauseCoverage(files, options)` from `@verifyscript/core`.

## Check whether a contract permits another result

`vsc check --review` reports whether each verified contract determines the result. It also tries to replace each function body with a trivial one and reports the replacements that the contract still allows.

```sh
vsc check --review scan.vts first.vts
```

Download [scan.vts](https://github.com/bhouston/verifyscript/blob/main/examples/native/scan.vts) and [first.vts](https://github.com/bhouston/verifyscript/blob/main/examples/native/first.vts) to try this. Both searches verify. `findNonzero` is `loose`: it could always return `items.length`, even when a match exists. `firstNonzero` is `exact`, because it also specifies what must hold before the result. A loose contract is a reason to review it, not an error. [Review the contract](ai-agents.md#review-the-contract) lists the statuses.

**Contract strength**

- The solver looks for one permitted input and two different results that both satisfy every `@ensures` clause. If there are none, the contract is `exact`. The function body plays no part in this.
- Two NaNs count as the same result, and so do both zeros.
- An exact contract can state the wrong rule, or permit very few inputs. The report shows the number of preconditions below the status.
- `repeats the body` means that a clause has the form `result === E`, where `E` is the returned expression.
- An example marked `may be abstract` depends on something that the solver knows only through a contract, so real code may not reach it.

**Require strength in CI**

`vsc check --require-strength` runs the review and exits with code 1 if a contract is loose or repeats the body. It does not fail for contracts without guarantees, inconclusive checks or unsupported cases. Use `--require-postconditions` too if you need an explicit guarantee.

Accept a deliberate exception with its source file and the name in the review. Repeat the option for each exception.

```sh
vsc check --require-strength --allow-weak src/search.ts#findNonzero
```

You can also put `requireStrength: true` and `allowWeak: ['src/search.ts#findNonzero']` in the [configuration](config.md). Paths there are relative to the configuration file.

**Replacements**

- The review replaces the body with a constant (zero or one, false or true, `""` or `"a"`), a parameter of the result type, or an array length for an integer result, and checks every original guarantee on each.
- `--review-changes` also makes up to 20 small changes, one at a time, to each body whose contract is loose or inconclusive: another comparison, `+` for `-`, a constant plus one, a swapped or dropped branch, or two swapped parameters of one type. It covers bodies with only constants, branches and returns.

**Scope**

- The review checks return values only. It never executes application code.
- It covers scalar results, records with scalar fields and fixed-length tuples of scalars. Static methods without heap state are reviewed like free functions.
- For a function that [may throw](supported/statements.md#functions-that-throw), `exact` means that the contract determines the result whenever the function returns. It says nothing about which inputs throw.
- Variable-length arrays, records with array fields or conditional fields, functions without a result, functions that change an object, functions with a recursion measure, async functions, instance methods, specifications and lemmas are `unsupported`.
- Use `--review` separately from `build` and `--gen-tests`. It does not change the normal verification exit code.
- `--json` or `reviewContracts(paths, options)` from `@verifyscript/core` lists the status, example and preconditions of each function in `strength`, and every replacement in `review`.

## Suggest independent properties

The API function `suggestProperties` reviews additional guarantees for one JSDoc file. It runs isolated binary64 checks without executing the source.

```js
import { suggestProperties, writeSpanSuggester } from '@verifyscript/core';

/** @type {import('@verifyscript/core').PropertySuggester} */
const nonnegative = ({ name, params, numeric }) =>
  name === 'abs' && numeric && params.length === 1
    ? [{ property: 'Number.isNaN(result) || result >= 0', domain: 'Every binary64 input' }]
    : [];

for (const suggestion of await suggestProperties('math.js', { suggesters: [nonnegative, writeSpanSuggester] })) {
  console.log(suggestion.name, suggestion.property, suggestion.domain, suggestion.status);
  if (suggestion.counterexample) console.log(suggestion.counterexample);
}
```

A suggester receives the declaration and returns proposals. Review whether the intended behavior matches a suggestion before adding an `@ensures` clause.

| Status           | Meaning                                                                                                                                 |
| ---------------- | --------------------------------------------------------------------------------------------------------------------------------------- |
| **proved**       | The candidate holds under the existing contract and the stated guards                                                                   |
| **refuted**      | The candidate has a concrete model for its own named clause                                                                             |
| **inconclusive** | The solver could not decide the candidate, because of a solver limit or an unrelated contract failure                                   |
| **unsupported**  | VerifyScript could not check the code: missing types, type errors, unsupported syntax or relational properties that need a test harness |

Passing `suggesters` replaces the default list, which has only `writeSpanSuggester`. No candidate becomes a premise for another suggestion or changes the public contract.
