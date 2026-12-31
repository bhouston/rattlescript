# Diagnosing failures and reviewing guarantees

## What to do with each result

Match the last line of the diagnostic to the table below.

| Last line                                                       | What it is                                                                 | What to do                                                                                                                                                   |
| --------------------------------------------------------------- | -------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `Counterexample`                                                | Concrete inputs that break the contract                                    | Run the function on them. Fix the code, or correct the contract if it says the wrong thing. [Save it as a test](#turn-counterexamples-into-regression-tests) |
| `Solver model (may be abstract)`                                | A state that the model allows. It might be unreachable from any real input | Reproduce it in JavaScript first. If you cannot, strengthen a loop invariant or the contract of a helper                                                     |
| `Inconclusive solver result for …` as the message, and no model | The solver timed out or gave up. It is neither a proof nor a bug           | Try tighter input bounds, smaller functions, or `int` or `bigint` instead of fractions                                                                       |

A message without a model can also be a type error or code that VerifyScript does not support. See [Common rejections](supported/rejections.md) and [Unsupported features](unsupported.md) for what to write instead.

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

If callers never pass such values, say so with a `@requires` instead, and check that every caller really guarantees it. The report has the same form for TypeScript files and for [`.vts` modules](vts.md). The values can differ between runs.

### `Solver model (may be abstract)`

An abstract model describes a state that the model allows. Reproduce it in JavaScript before treating it as a bug.

```text
count.vts:7:15  Loop invariant not preserved
  7 |     invariant 0 <= i && i <= n && k === i;
    |               ^
  Solver model (may be abstract)  n = 1, k (iteration start) = 0, i (iteration start) = 0, k (iteration end) = 2, i (iteration end) = 1
```

The checker does not run a loop from its first iteration. It looks at one arbitrary iteration, and assumes only what the invariants say at its start. An abstract model may involve such an iteration, the contract of a library or of a function that is called, or a quantifier.

- **If you can reproduce it,** it is a bug. Here it is: the invariant `k === i` holds at the start, but `k` grows by two per iteration, so it fails at the end.
- **If you cannot,** the checker knows too little about the state. Add what is true to the loop invariant, or to the `@ensures` of the helper whose result appears in the model. [With `reduce`](common-functions.md#with-reduce) shows a total that needs one invariant.

### `Inconclusive solver result`

The solver reached a limit, ran out of memory or stack space, crashed or gave up without a model. The check fails, and nothing is known about the function. The message says which. A rerun gives the same answer, unless the solver used its processor time or crashed.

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

- **Simple values first.** For `float64` and `float32` inputs, the checker looks for a violation with 0 and 1, then integers up to 10 in magnitude, then other ordinary finite numbers. If it finds none within a fixed amount of work, it prints less simple values. This search never changes whether a check passes.
- **Hints.** The line under the model appears only when the solver proves that this clause cannot fail with ordinary inputs. It says whether the failure needs NaN, an infinity or a negative zero, and suggests a change, sometimes a [narrower numeric type](numbers.md#narrow-your-numbers). [Clamp a number that might be NaN](common-functions.md#clamp-a-number-that-might-be-nan) and [Add up fractions](common-functions.md#add-up-fractions) show the two usual answers: handle NaN in the body, or rule it out with a `@requires`.
- **Inputs left out.** The CLI leaves out inputs that cannot affect the failure. An input that a precondition, the failing path or an aliasing choice uses is always shown, and so are arrays, maps and sets.
- **Strings and arrays.** Strings print as JavaScript literals. An array of up to eight elements prints in full, as in `xs.length = 1, xs = [-1]`. A longer array lists only the cells read on the failing path, such as `xs[50] = 5`, and is always abstract.
- **Loops.** A failure inside a loop body also shows the loop variables at the start of that iteration. For a loop invariant or measure that fails, the model also shows the values at the end of the iteration. The iteration-start state satisfies the loop test and the invariants. It need not be reachable from the inputs shown.

```text
sum.vts:8:5  Unsafe integer arithmetic
  8 |     total += xs[i];
    |     ^
  Solver model (may be abstract)  xs.length = 1, xs = [-1], total (iteration start) = -9007199254740991, i (iteration start) = 0
```

JSON and API diagnostics carry the hint as `hint`, keep every input in `counterexample`, list the names that do not matter in `irrelevant`, and set `abstract: true` for abstract models.

## Turn counterexamples into regression tests

`check --gen-tests` writes a Node test that calls the original export with the solver’s inputs and checks the failed postcondition. Generation never executes your module. Running the test does. The idea comes from [TheoremTS](https://github.com/theoremts/theorem).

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
- If the function [may throw](supported/statements.md#functions-that-throw), its test is skipped when the call throws, because the postcondition describes only results.
- The generator supports concrete scalar and short array inputs to named JS and TS exports. The postcondition can use literals, parameters, the result, unary and binary operators, and conditionals.
- It skips abstract models, native modules, default exports, async functions, calls and quantifiers in predicates, and other kinds of failures. A skipped case still counts as a verification failure.
- The API `verifyWithTests(paths, testFile, options)` returns the report plus a `tests` string or `undefined` without writing to disk.
- The API and `--gen-tests --json` include a `generation` object with `generated` and `skipped` counts. Each entry in `generation.reasons` pairs the zero-based `diagnostic` index with a reason such as `abstract-model`, `not-named-export` or `unsupported-predicate`.

## Name individual guarantees

A function with several guarantees can give each one a name, and a failure then prints it, as in `Postcondition failed [inRange]`.

```text
ensures inRange: low <= result && result <= high;
ensures unchanged: x < low || x > high || result === x;
```

Use the same syntax in JSDoc, including isolated methods, as in `@ensures inRange: low <= result && result <= high`. JSON and API diagnostics carry `clause: "inRange"`.

Names start with an ASCII letter or underscore and may also contain digits. They are case-sensitive and must be unique within the function. Named and unnamed clauses can coexist. Labels have no effect on proof obligations or emitted code.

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

A suggestion describes what the code does, not what it should do, so review it. The command writes no file, and no proof ever uses a suggestion as a fact. There are two kinds:

- **A failure** of a built-in check, such as a division by zero, an array index out of bounds or the precondition of a library function, with its counterexample. For a division, an array index and a conversion to an integer, the command proposes a precondition over the parameters. It keeps the precondition only if the checker then stops reporting the failure. Otherwise the report says `No simple precondition found`. That is also the report when a recursive call of the function cannot prove the precondition.
- **A guard**: an `if` without `else` at the start of the body that only throws, such as `if (n < 0) throw new RangeError()`. The suggestion is the condition under which it does not throw, here `@requires n >= 0`. Several guards in a row each give one. A precondition from a guard is only read from the code. If the guard is the way the function handles input that callers are allowed to pass, the precondition is wrong.

The checker stops at the first failure in a function. After a precondition removes one failure, the command checks again with it and reports the next one, so add the suggestions for a function together, in order.

**Details**

- The command checks top-level functions and named class methods without a contract, in the files that you name. It skips `.vts` files. For a native `.vts` function, try a TypeScript equivalent.
- A method gets a temporary `@requires true` to enable checking. Give the method an explicit return type if the inferred type is wrong.
- Caller lines in a suggestion show new precondition failures in the same file. Check other files separately.
- Each trial checks an in-memory copy of the file. To reduce the cost on large files, start with a small example.
- For numbers, `n >= 0` is stricter than the guard `if (n < 0) throw`: the guard lets `NaN` pass. The suggestion says so in a note.
- A guard that returns a value gives no suggestion, because it handles valid input, and neither does a block that can return before it throws.
- Guards are read only if they use parameters with comparisons, arithmetic, `!`, `&&`, `||`, property reads, `typeof`, and calls of `Math` functions, `Number.isFinite`, `Number.isInteger`, `Number.isSafeInteger`, `Number.isNaN` and `Array.isArray`.
- Code that the command cannot check, such as unsupported syntax, a type error or an unsupported class, is listed as `Not checked` with the reason. A syntax error or a type error stops the built-in checks of the whole file.
- The command exits with 0 when it has run, whatever it suggests. The options that select the project and the numeric mode are those of `vsc check`, and `--json` prints the report.

The API is `suggestContracts(paths, options)`. Each suggestion has `kind` (`failure` or `guard`), the function `name`, the location, `message`, and `requires` when there is a precondition to propose.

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

`vsc suggest --ensures bounds.ts` proves `@ensures result >= low` and `@ensures x < low || result === x` independently. With `number` instead of `bigint`, NaN can refute both. This mode looks for a top-level function with an `if` comparing two `bigint` or two `number` parameters and two paths that return those parameters. A suggestion can be proved, refuted, inconclusive or unsupported. Review the domain and any counterexample before copying a clause into your contract.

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

`vsc suggest --loops scan.ts` suggests `@invariant 0n <= i && i <= n` and `@decreases n - i`. Insert both in one JSDoc block immediately before the loop. This mode reads `while`, `do` and `for` loops in top-level functions, including those with existing preconditions. It only shows a group of clauses when the function verifies with them. Some inferred facts use internal values that cannot be written as source expressions and are omitted.

Add `--json` or call `suggestAnnotations(paths, { ensures: true, loops: true })` from `@verifyscript/core` to read the source positions, domains, statuses and groups of clauses. The original files stay unchanged.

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

- Coverage inventories explicit `requires`, `ensures`, `assert`, `invariant` and `decreases` clauses in implementation sources, including JSDoc, named imports of annotation helpers and native modules. Built-in checks, implicit type refinements and external declaration packs are separate.
- An earlier clause may pass in a function that fails later. Use the overall result to decide whether the function verified.
- A merged return can yield one check for several paths. When returns are checked separately, every check must pass or be unreachable, and at least one must pass.
- The checker makes extra queries to identify guards that cannot hold. If it cannot decide reachability, a proved conditional guarantee remains proved.
- Add `--json` to read the `clauses` array, or call `verifyWithClauseCoverage(files, options)` from `@verifyscript/core`. Each entry gives the declaration, source span, kind, optional label, status and individual checks in execution order.

## Check whether a contract permits another result

`vsc check --review` reports whether each verified contract determines the result. It also tries to replace each function body with a trivial one and reports the replacements that the contract still allows.

```sh
vsc check --review scan.vts first.vts
```

Download [scan.vts](https://github.com/bhouston/verifyscript/blob/main/examples/native/scan.vts) and [first.vts](https://github.com/bhouston/verifyscript/blob/main/examples/native/first.vts) to try this. Both searches verify. `findNonzero` is `loose`: it could always return `items.length`, even when a match exists. `firstNonzero` is `exact`, because it also specifies what must hold before the result. A loose contract is a reason to review it. A deliberately weak contract can be useful.

**Contract strength**

- The solver looks for one permitted input and two different results that both satisfy every `@ensures` clause. If there are none, the contract is `exact`. The function body plays no part in this. A result for which a clause has no value, such as an index out of bounds, does not count.
- Two NaNs count as the same result, and so do both zeros.
- An exact contract can state the wrong rule, or permit very few inputs. The report shows the number of preconditions below the status.
- `repeats the body` means that a clause has the form `result === E`, where `E` is the returned expression. Names of local constants and the choice between `if` and `?:` make no difference.
- An example marked `may be abstract` depends on something that the solver knows only through a contract, so real code may not reach it.

**Require strength in CI**

`vsc check --require-strength` runs the review and exits with code 1 if a contract is loose or repeats the body. It leaves contracts without guarantees, inconclusive checks and unsupported cases out of this policy. Use `--require-postconditions` too if you need an explicit guarantee.

Accept a deliberate exception with its source file and the name in the review. Repeat the option for each exception. An accepted function still counts in the summary. For a project with existing loose contracts, list those you have reviewed so that a new one fails CI.

```sh
vsc check --require-strength --allow-weak src/search.ts#findNonzero
```

You can also put `requireStrength: true` and `allowWeak: ['src/search.ts#findNonzero']` in the [configuration](config.md). Paths there are relative to the configuration file.

**Replacements**

- The candidates are a constant (zero or one, false or true, `""` or `"a"`), a parameter of the result type, or an array length for an integer result.
- The checker checks every original guarantee on a candidate, then checks whether the original result always equals a surviving replacement. Floating-point comparisons use `Object.is` and other results use `===`.
- `--review-changes` also makes up to 20 small changes, one at a time, to each body whose contract is loose or inconclusive: another comparison, `+` for `-`, a constant plus one, a swapped or dropped branch, or two swapped parameters of one type. It covers bodies with only constants, branches and returns. The count of rejected changes leaves out those that never change the result.

**Scope**

- Static methods without heap state are reviewed like free functions. The review checks return values only. It never executes application code.
- For a function that [may throw](supported/statements.md#functions-that-throw), `exact` means that the contract determines the result whenever the function returns. It says nothing about which inputs throw. The review skips replacement bodies in this case.
- For a record with scalar fields, the solver compares all field values together. Two objects with the same values count as one result. It can compare nested records and distinguish a missing result from a present one. For a direct record literal, the review checks if equalities repeat every field. It skips replacement bodies for records.
- For fixed-length tuples of scalars, the review compares corresponding elements and shows both tuples when the contract is loose.
- Variable-length arrays, records with array fields or conditional fields, functions without a result, functions that change an object, functions with a recursion measure, async functions, instance methods, specifications and lemmas are `unsupported`.
- Use `--review` separately from `build` and `--gen-tests`. It does not change the normal verification exit code.
- `--json` or `reviewContracts(paths, options)` from `@verifyscript/core` lists the status, example and preconditions of each function in `strength`. It lists every replacement in `review`: `allowed` (with a model where results differ, which may be abstract), `equivalent` (equality proved), `rejected` (the candidate failed verification) or `inconclusive`. The CLI shows allowed and inconclusive cases.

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

A suggester receives the declaration, its owner class, name, parameters, whether every parameter is numeric, the identifiers in its body and the indexed write targets. It returns proposals with an optional bounded `probe` that can only refute. Review whether the intended behavior matches a suggestion before adding an `@ensures` clause.

| Status           | Meaning                                                                                                                                 |
| ---------------- | --------------------------------------------------------------------------------------------------------------------------------------- |
| **proved**       | The candidate holds under the existing contract and the stated guards                                                                   |
| **refuted**      | The candidate has a concrete model for its own named clause                                                                             |
| **inconclusive** | The solver could not decide the candidate, because of a solver limit or an unrelated contract failure                                   |
| **unsupported**  | VerifyScript could not check the code: missing types, type errors, unsupported syntax or relational properties that need a test harness |

**Details**

- Passing `suggesters` replaces the default list, which has only `writeSpanSuggester`. For a direct indexed write to a parameter, it suggests that cells outside the intended span keep their old values. That needs a user-specified span, so it is reported as unsupported.
- Core rules never depend on class, method or field names. The [Three.js study](https://github.com/bhouston/three.js/blob/proofscript-math/verification/src/suggesters.ts) has name-based rules for Three.js. They recognize three-number `clamp`, `lerp` and `inverseLerp` signatures, box centers, sphere containment and vector copies.
- Each check uses its own in-memory copy of the original file. No candidate becomes a premise for another suggestion or changes the public contract.
