# Diagnosing failures and reviewing guarantees

A failed check ends in one of three ways: with inputs that break the function, with a state that might not be reachable, or with no answer. This page shows how to tell them apart and what to do next.

## Find a bug

A shop takes a coupon and store credit. Each must fit the price. Save this as `checkout.js`.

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

Read it from the top:

- **The first line** gives the file, line and column, and the kind of failure. `Postcondition failed` means an `@ensures` did not hold.
- **The source line** has a caret under the promise that broke.
- **The last line** gives inputs that break it, and `$result` is what the function returned. The price is one cent, and the coupon and the credit are one cent each. Each fits the price alone. Together they make the amount negative.

Call `amountDue(1n, 1n, 1n)` in Node and you get `-1n`. The bug is real. Fix the body and rerun the check.

```js
export function amountDue(price, coupon, credit) {
  const due = price - coupon - credit;
  return due > 0n ? due : 0n;
}
```

The report has the same form for TypeScript files and for [`.vts` modules](vts.md). The values can differ between runs.

## What to do with each result

Look at the last line of the failure.

| Last line                                                       | What it is                                                                 | What to do                                                                                                                                                   |
| --------------------------------------------------------------- | -------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `Counterexample`                                                | Concrete inputs that break the contract                                    | Run the function on them. Fix the code, or correct the contract if it says the wrong thing. [Save it as a test](#turn-counterexamples-into-regression-tests) |
| `Solver model (may be abstract)`                                | A state that the model allows. It might be unreachable from any real input | Reproduce it in JavaScript first. If you cannot, strengthen a loop invariant or the contract of a helper                                                     |
| `Inconclusive solver result for …` as the message, and no model | The solver timed out or gave up. It is neither a proof nor a bug           | Try tighter input bounds, smaller functions, or `int` or `bigint` instead of fractions                                                                       |

A message without a model can also be a type error or code that VerifyScript [does not support](supported.md). [Unsupported features](unsupported.md) lists what to write instead.

### A concrete input

A `Counterexample` lists values that you can pass to the function, as in `price = 1, coupon = 1, credit = 1`. Run them. Then decide which is wrong: the code, or the contract. If callers never pass such values, say so with a `@requires`, and check that every caller really guarantees it.

`--gen-tests` can [write the failing call as a Node test](#turn-counterexamples-into-regression-tests) for a failed postcondition.

### An abstract model

This example describes a possible state in the model. Reproduce it in JavaScript before treating it as a bug.

```text
count.vts:7:15  Loop invariant not preserved
  7 |     invariant 0 <= i && i <= n && k === i;
    |               ^
  Solver model (may be abstract)  n = 1, k (iteration start) = 0, i (iteration start) = 0, k (iteration end) = 2, i (iteration end) = 1
```

The checker does not run a loop from its first iteration. It looks at one arbitrary iteration, and assumes only what the invariants say at its start. An abstract model may involve such an iteration, the contract of a library or of a function that is called, or a quantifier. These states might be unreachable from any real input.

- **If you can reproduce it,** it is a bug. Here it is: the invariant `k === i` holds at the start, but `k` grows by two per iteration, so it fails at the end.
- **If you cannot,** the checker knows too little about the state. Add what is true to the loop invariant, or to the `@ensures` of the helper whose result appears in the model. [With `reduce`](common-functions.md#with-reduce) shows a total that needs one invariant.

### An inconclusive check

`Inconclusive solver result for …` means the solver reached a limit or gave up without a model. The check fails, and nothing is known about the function. A rerun gives the same answer, unless the solver used its processor time or crashed. The message says which.

Try tighter input bounds, smaller functions, or `int` or `bigint` instead of fractions. Where the solver does not find a proof alone, a [lemma](jsdoc.md#state-and-use-a-lemma) can state the missing fact.

## Read a model

A failure prints its location and message, then the source line with a caret. If the solver found a model, the last line is either a `Counterexample` or a `Solver model (may be abstract)`, as [above](#what-to-do-with-each-result). This section describes how values are chosen and printed.

When inputs are `float64` or `float32`, the checker looks for a violation with simple values: 0 and 1, then integers up to 10 in magnitude, then other ordinary finite numbers. If it cannot find one within a fixed amount of work, it prints a violation with less simple values. This search never changes whether a check passes.

```text
total.vts:2:11  Postcondition failed
  2 |   ensures result === x + y;
    |           ^
  Counterexample  x = 0, y = NaN, $result = NaN
  This failure needs an input that is NaN or infinite. NaN === NaN is false, so compare with Object.is if NaN is intended, or require finite inputs
```

The last line appears only when the solver proves that this clause cannot fail with ordinary inputs. It says whether the failure needs NaN, an infinity or a negative zero, and suggests a change. A failure can also suggest a [narrower numeric type](numbers.md#narrow-your-numbers) there. [Clamp a number that might be NaN](common-functions.md#clamp-a-number-that-might-be-nan) and [Add up fractions](common-functions.md#add-up-fractions) show the two usual answers: handle NaN in the body, or rule it out with a `@requires`. JSON and API diagnostics carry this line as `hint`.

The CLI leaves out inputs that cannot affect the failure. An input that a precondition, the failing path or an aliasing choice uses is always shown, and so are arrays, maps and sets. JSON and API diagnostics keep every input in `counterexample` and list the names that do not matter in `irrelevant`.

Strings print as JavaScript literals. An array of up to eight elements prints in full, as in `xs.length = 1, xs = [-1]`. A longer array lists only the cells read on the failing path, such as `xs[50] = 5`, and is always abstract. A failure inside a loop body also shows the loop variables at the start of that iteration. For a loop invariant or measure that fails, the model also shows the values at the end of the iteration.

```text
sum.vts:8:5  Unsafe integer arithmetic
  8 |     total += xs[i];
    |     ^
  Solver model (may be abstract)  xs.length = 1, xs = [-1], total (iteration start) = -9007199254740991, i (iteration start) = 0
count.vts:7:15  Loop invariant not preserved
  7 |     invariant 0 <= i && i <= n && k === i;
    |               ^
  Solver model (may be abstract)  n = 1, k (iteration start) = 0, i (iteration start) = 0, k (iteration end) = 2, i (iteration end) = 1
```

The iteration-start state satisfies the loop test and the invariants. It need not be reachable from the inputs shown. JSON and API diagnostics carry the same entries in `counterexample` and set `abstract: true` for abstract models.

## Name individual guarantees

A function with several guarantees can give each one a name. For example, the first two postconditions of `clamp` can read

```text
ensures inRange: low <= result && result <= high;
ensures unchanged: x < low || x > high || result === x;
```

Use the same syntax in JSDoc, including isolated methods, as in `@ensures inRange: low <= result && result <= high`. Most examples in [Common functions](common-functions.md) name their guarantees this way. Names start with an ASCII letter or underscore and may also contain digits. They are case-sensitive and must be unique within the function. Named and unnamed clauses can coexist.

On failure the CLI prints `Postcondition failed [inRange]`. JSON and API diagnostics carry `clause: "inRange"` alongside the usual message and source location. Labels have no effect on proof obligations or emitted code.

## Find clauses that did not get a proof

A safe division can still give a wrong answer. Save this as `quotient.ts` and run `vsc check --clause-coverage quotient.ts`.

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

Add `--json` to read the `clauses` array, or call `verifyWithClauseCoverage(files, options)` from `@verifyscript/core`. Each entry gives the declaration, source span, kind, optional label, status and individual checks in execution order. A merged return can yield one check for several paths. When returns are checked separately, every check must pass or be unreachable, and at least one must pass. The checker makes extra queries to identify guards that cannot hold. If it cannot decide reachability, a proved conditional guarantee remains proved.

- `assumed` identifies a precondition and `trusted` marks a trusted declaration. Neither counts toward proof coverage.
- `proved` and `refuted` describe a clause under the verifier's model. An earlier clause may pass in a function that fails later. Use the overall result to decide whether the function verified.
- `inconclusive` means the solver could not establish the clause. `unsupported` identifies a translation problem. `unchecked` means a check was missing or verification stopped early. `unreachable` means every checked path to that clause was ruled out.

Use `vsc check --require-clause-coverage` in CI to fail if any proof clause lacks a proof, even if the function otherwise passes. This inventories explicit `requires`, `ensures`, `assert`, `invariant` and `decreases` clauses in implementation sources, including JSDoc, named imports of annotation helpers and native modules. Built-in checks, implicit type refinements and external declaration packs are separate. Use `--require-postconditions` to also require a guarantee on functions that have none.

## Check whether a contract permits a simpler implementation

```sh
vsc check --review scan.vts first.vts
```

Download [scan.vts](https://github.com/bhouston/verifyscript/blob/main/examples/native/scan.vts) and [first.vts](https://github.com/bhouston/verifyscript/blob/main/examples/native/first.vts) to try this. Both searches verify. The review finds that `findNonzero` could always return `items.length`, even when a match exists. `firstNonzero` rules out that replacement by specifying what must hold before the result. An allowed replacement is a reason to review the contract. A deliberately weak contract can be useful.

After a group verifies, the checker independently tries replacing each eligible function body with a constant (zero or one, false or true, `""` or `"a"`), a parameter of the result type or an array length for an integer result. It checks every original guarantee, then checks whether the original result always equals a surviving replacement. Floating-point comparisons use `Object.is` and other results use `===`. The review checks return values only. It never executes application code.

Use `--json` or `reviewContracts(paths, options)` from `@verifyscript/core` to see every case in `review`. An `allowed` case includes a model where results differ, which may be abstract. An `equivalent` case proved equality. A `rejected` candidate failed verification. An `inconclusive` case could not be decided. The CLI highlights allowed and inconclusive cases without changing the normal verification exit code.

Review skips specifications, lemmas, functions without guarantees, functions with a recursion measure, functions that [may throw](supported/statements.md#functions-that-throw) and isolated methods or specialized projections with synthetic names. Passing this finite set of checks cannot establish that a specification is complete. Use `--review` separately from `build` and `--gen-tests`.

## Turn counterexamples into regression tests

Inspired by [TheoremTS](https://github.com/theoremts/theorem), `check --gen-tests` writes a Node test that calls the original export with the solver’s inputs and checks the failed postcondition. Generation never executes your module. Running the test does.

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

The first command exits with 1 because verification failed. The generated test fails too. Change the high branch to `return high;` and rerun the same test to confirm the fix. If the function [may throw](supported/statements.md#functions-that-throw), its test is skipped when the call throws, because the postcondition describes only results. Use the project's TypeScript loader (for example, `node --import tsx --test clamp.test.mjs`) if Node cannot import the source directly.

Use a new `.mjs` path in an existing directory. The CLI never overwrites a file. It writes nothing if there are no eligible cases. The generator supports concrete scalar and short array inputs to named JS and TS exports with postconditions using literals, parameters, the result, unary and binary operators, and conditionals. It skips abstract models, native modules, default exports, async functions, calls and quantifiers in predicates, and other kinds of failures. The API `verifyWithTests(paths, testFile, options)` returns the report plus a `tests` string or `undefined` without writing to disk.

Both the API and `--gen-tests --json` include a `generation` object with `generated` and `skipped` counts. Each entry in `generation.reasons` pairs the zero-based `diagnostic` index with a reason such as `abstract-model`, `not-named-export` or `unsupported-predicate`. A skipped case still counts as a verification failure.

## Suggest a first contract

`vsc suggest` reads functions that have no contract and proposes preconditions. It checks top-level functions and named class methods. A method gets a temporary `@requires true` to enable checking. Give the method an explicit return type if the inferred type is wrong. For a call such as `Math.sqrt(x)`, the command tries `x >= 0`. Review any caller lines in the suggestion. They show new precondition failures in the same file. Check other files separately.

Each distinct trial for a function checks an in-memory copy of the file. To reduce the cost on large files, start with a small example. For a native `.vts` function, use a TypeScript equivalent to try suggestions.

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

There are two kinds of suggestion.

- **A failure** of a built-in check, such as a division by zero, an array index out of bounds or the precondition of a library function, with its counterexample. For a division, an array index and a conversion to an integer, the command proposes a precondition over the parameters. It adds the precondition to a copy of the file in memory and keeps it only if the checker then stops reporting the failure. Otherwise the report says `No simple precondition found`. That is also the report when a recursive call of the function cannot prove the precondition.
- **A guard**: an `if` without `else` at the start of the body that only throws, such as `if (n < 0) throw new RangeError()`. The suggestion is the condition under which it does not throw, here `@requires n >= 0`. Several guards in a row each give one. A guard that returns a value gives none, because it handles valid input, and neither does a block that can return before it throws.

For numbers, `n >= 0` is stricter than the guard `if (n < 0) throw`: the guard lets `NaN` pass. The suggestion says so in a note. A comparison of bigints has no note.

The checker stops at the first failure in a function. After a precondition removes one failure, the command checks again with it and reports the next one, so the suggestions for a function are meant to be added together, in order.

A suggestion describes what the code does, not what it should do, so it is a proposal for you to review. A precondition for a failure is checked: with it, the checker no longer reports that failure. A precondition from a guard is only read from the code. A guard can be the way a function handles input that callers are allowed to pass, and then the precondition is wrong. The command writes no file, and no proof ever uses a suggestion as a fact.

The command exits with 0 when it has run, whatever it suggests. It lists code that it cannot check, such as unsupported syntax, a type error or an unsupported class, as `Not checked` with the reason. Such a function gets no suggestions. A syntax error or a type error stops the built-in checks of the whole file, so no function in that file gets a failure suggestion.

The default mode skips functions that already have a contract, class methods and `.vts` files, and it looks only at guards that read parameters with comparisons, arithmetic, `!`, `&&`, `||`, property reads, `typeof`, and calls of `Math` functions, `Number.isFinite`, `Number.isInteger`, `Number.isSafeInteger`, `Number.isNaN` and `Array.isArray`. Give it files by name. The options that select the project and the numeric mode are those of `vsc check`, and `--json` prints the report.

The API is `suggestContracts(paths, options)`. Each suggestion has `kind` (`failure` or `guard`), the function `name`, the location, `message`, and `requires` when there is a precondition to propose.

```js
import { suggestContracts } from '@verifyscript/core';

const { suggestions, unsupported } = await suggestContracts(['average.ts']);
for (const { name, line, message, requires } of suggestions) {
  console.log(name, line, message, requires ? '@requires ' + requires : '');
}
```

## Suggest postconditions and loop annotations

Use `vsc suggest --ensures bounds.ts` to check possible return guarantees. This mode looks for a top-level function with an `if` comparing two `bigint` or two `number` parameters and two paths that return those parameters. It reads TypeScript types or JSDoc.

```ts title="bounds.ts"
export function floorAt(x: bigint, low: bigint): bigint {
  if (x < low) return low;
  return x;
}
```

The checker proves `@ensures result >= low` and `@ensures x < low || result === x` independently. With `number` instead of `bigint`, NaN can refute both. A suggestion can be proved, refuted, inconclusive or unsupported. Review the domain and any counterexample before copying a clause into your contract.

Use `vsc suggest --loops scan.ts` to see inferred bounds and measures for `while` and `for` loops in top-level functions, including those with existing preconditions.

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

The checker suggests `@invariant 0n <= i && i <= n` and `@decreases n - i`. Insert both in one JSDoc block immediately before the loop. The checker tries each group in a separate copy of the source. It only shows a group when the function verifies with those explicit clauses. Some inferred facts use internal values that cannot be written as source expressions and are omitted.

Either flag replaces the default precondition report. Combine both to get both kinds of suggestions. Add `--json` or call `suggestAnnotations(paths, { ensures: true, loops: true })` from `@verifyscript/core` to read the source positions, domains, statuses and groups of clauses. The original files stay unchanged.

## Suggest independent properties

Use the JavaScript API to review additional guarantees for one JSDoc file. It runs isolated binary64 checks without executing the source.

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

By default only `writeSpanSuggester` runs: a direct indexed write to a parameter suggests that cells outside the intended span keep their old values. That needs a user-specified span, so it is reported as unsupported. Core rules never depend on class, method or field names. A suggester receives the declaration, its owner class, name, parameters, whether every parameter is numeric, the identifiers in its body and the indexed write targets. It returns proposals with an optional bounded `probe` that can only refute. Passing `suggesters` replaces the default list.

The private [`packages/three`](https://github.com/bhouston/verifyscript/tree/main/packages/three) workspace package has name-based rules for Three.js. They recognize three-number `clamp`, `lerp` and `inverseLerp` signatures, box centers, sphere containment and vector copies. For vector `toArray`, they enumerate cells outside the vector width when separate equality preconditions fix the offset and a length of at most 32. A method's name and field accesses are clues. Review whether the intended behavior matches the suggestion before adding an `@ensures` clause.

Each check uses its own in-memory copy of the original file. A **proved** candidate holds under the existing contract and the stated guards. A **refuted** candidate has a concrete model for its own named clause. The midpoint and containment checks first try specific extreme inputs to find counterexamples. These extra constraints can never establish a proof. An **inconclusive** result means that the solver could not decide the candidate, because of a solver limit or an unrelated contract failure. **Unsupported** means that VerifyScript could not check the code: missing types, type errors, unsupported syntax and relational properties that need a separate test harness. No candidate becomes a premise for another suggestion or changes the public contract.
