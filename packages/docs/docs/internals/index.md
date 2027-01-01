---
description: How VerifyScript lowers JavaScript to a small intermediate language, turns it into questions for Z3, and replays counterexamples and proofs.
title: VerifyScript internals
sidebar_label: Overview
---

# VerifyScript internals

VerifyScript translates each function into a small intermediate language, executes that with symbols in place of values, and asks the [Z3](https://github.com/Z3Prover/z3) solver whether any input can break the contract.

For what a passing check means, read [how verification works](../verification.md). To work on the code, continue with [the pipeline in code](pipeline.md), the [source map](source-map.md) and [how to change the verifier](changing-the-verifier.md).

## The pipeline

```text
.js  .ts  .vts
      │   contracts become typed calls
      ▼
TypeScript compiler      parses and type checks, in strict mode
      │   lowering
      ▼
Intermediate language    one small tree for each function
      │   symbolic execution
      ▼
Queries                  each one describes a way to break a rule
      │
      ▼
Z3 ── no input breaks it ──▶ proved, with a certificate on request
  └── an input breaks it ──▶ counterexample, which can be replayed in Node
```

The running example forgets the case `x > high`:

```js title="clamp.js"
/**
 * @param {bigint} x
 * @param {bigint} low
 * @param {bigint} high
 * @returns {bigint}
 * @requires low <= high
 * @ensures inRange: low <= result && result <= high
 */
export function clamp(x, low, high) {
  if (x < low) return low;
  return x;
}
```

## The intermediate language

The intermediate language, or IR, is a set of TypeScript types in [ir.ts](https://github.com/bhouston/verifyscript/blob/main/packages/ir/src/ir.ts). It has no text syntax and is never written to disk. It is part of the package [`@verifyscript/ir`](source-map.md#packages), together with the engine that checks it. That package knows nothing of TypeScript syntax, JSDoc or `.vts`. Without source positions, `clamp` is this value:

```js
{
  name: 'clamp',
  params: [
    { name: 'x', sort: 'bigint' },
    { name: 'low', sort: 'bigint' },
    { name: 'high', sort: 'bigint' },
  ],
  sort: 'bigint',
  requires: [/* low <= high */],
  ensures: [
    { result: 'result', expr: /* low <= result && result <= high */ },
  ],
  body: [
    {
      kind: 'if',
      test: {
        kind: 'binary',
        op: '<',
        left: { kind: 'var', name: 'x' },
        right: { kind: 'var', name: 'low' },
      },
      yes: [{ kind: 'return', expr: { kind: 'var', name: 'low' } }],
      else: [],
    },
    { kind: 'return', expr: { kind: 'var', name: 'x' } },
  ],
}
```

| Part        | What it holds                                                                                                                                                                |
| ----------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Functions   | Parameters, preconditions, postconditions, an optional `decreases` measure, and a body                                                                                       |
| Statements  | Declarations, assignments, `if`, `while`, `switch`, `try`, `throw`, `return`, jumps, assertions, field writes, the points where an `await` lets other code run, and `yield`  |
| Expressions | Arithmetic, comparisons, calls, quantifiers, and operations on strings, arrays, maps, dates and fields                                                                       |
| Sorts       | The kind of each value: `bigint`, `number` for a safe integer, `float64`, `float32`, `boolean`, `string`, `object`, `unknown`, type parameters, and forms that can be `null` |

Three properties matter more than the list:

- **Contracts and code share one expression language.** `low <= result` in a contract and `x < low` in the body are the same kind of node and get their meaning from the same code.
- **JavaScript stays visible.** Rounding, `NaN`, signed zeros, UTF-16 strings, `null` and `undefined` are part of the language, because a proof about ideal numbers would say little about a program with floats.
- **What does not fit is an error.** Lowering accepts a fixed set of syntax. Anything else gets a diagnostic at its source position and no proof.

The engine also checks its input. A validator reads each function first, and one that is malformed gets no proof. See [step 4 of the pipeline](pipeline.md#4-execute-symbolically).

Many forms disappear during lowering. A counted `for`, a `for...of` and a `do` loop all become a `while`, so only one kind of loop needs a proof rule.

## From a function to questions

The engine gives each parameter a symbol and walks the body once. It keeps the current value of each local and a **path condition**, the formula that must be true for execution to be here. It does not run the rest of the function again for each branch. After an `if`, it merges the two states into conditional values such as `x < low ? low : x`.

Wherever something could go wrong, it adds a **query**: a formula that describes the violation. For `clamp` there are three:

| Query                       | Question                                           | Answer  |
| --------------------------- | -------------------------------------------------- | ------- |
| Unsatisfiable preconditions | Can `low <= high` hold at all?                     | `sat`   |
| Missing return              | Can execution reach the end without a `return`?    | `unsat` |
| Postcondition failed        | Can a permitted input give a result out of bounds? | `sat`   |

In simplified form, the last one asks for values that satisfy:

```text
low <= high                             the precondition
result = (x < low ? low : x)            what the code does
not (low <= result && result <= high)   the contract is broken
```

`unsat` means that no such values exist, so the rule is proved. Here Z3 answers `sat`, and its values become the counterexample `x = 1, low = 0, high = 0`. The first query is the other way around: it must be `sat`, because contradictory preconditions would make every contract true. Z3 can also answer `unknown`, and then the check fails as inconclusive.

`vsc check --trace-solver clamp.js` prints each query with its answer and cost.

### Calls use contracts

Functions are checked in the order of their calls, callees first. A caller proves the callee's `@requires` and assumes its `@ensures`. It does not look at the body.

```ts
/** @ensures result > x */
export function next(x: bigint): bigint {
  return x + 1n;
}

/** @ensures result === x + 1n */
export function same(x: bigint): bigint {
  return next(x);
}
```

`next` verifies and `same` does not: all that `same` knows is that the result is greater than `x`. This keeps each proof small and lets you change a body without breaking its callers. The body does stand in for the contract in these cases: helpers without postconditions, calls of methods that no subclass overrides, and [`--inline-calls`](../vts/proofs.md#use-a-helpers-implementation-in-a-proof).

### Loops use invariants

The engine cannot run a loop an unknown number of times. It proves three things about one iteration:

1. The invariant holds on entry.
2. From any state where the invariant and the loop test hold, one iteration restores the invariant.
3. The `decreases` measure is not negative, and each iteration makes it smaller.

For step 2, it forgets the value of everything the loop can change, so only the invariant says what is known. That is why a weak invariant can produce a [model of a state that your program never reaches](../diagnostics.md#read-a-model).

For many loops [you need no annotations](../vts/loops.md#infer-invariants-for-sums-counts-maxima-and-searches). VerifyScript guesses invariants, tries to prove them, drops those that fail and repeats until all that remain hold together. A wrong guess costs time and cannot cause a false proof.

### Objects can be the same object

This method looks right:

```js
export class Point {
  x = 0;

  /**
   * @param {Point} other
   * @ensures Object.is(this.x, old(other.x))
   */
  take(other) {
    this.x = other.x;
    other.x = 0;
  }
}
```

The check fails with `alias.this.other = true`: in `p.take(p)`, the second write erases the first. Adding `@requires this !== other` proves it.

The engine finds this because it keeps one map per **field name**, from object to value, and allows any two references that the method receives to be equal. A write to `other.x` changes the answer for every object equal to `other`. For `old(...)`, it reads the maps from the start of the method.

## How replay works

Two features have this name. One runs a **failure** in real JavaScript, and the other checks a saved **proof** again.

### Replay a counterexample

A counterexample is a claim about your code, so you can test it. [`vsc replay clamp.js`](../cli-guide.md#replay-a-counterexample) does this after the check:

1. It turns the solver's values into JavaScript literals, such as `1n`, and prints the contract from the IR as a JavaScript condition.
2. It starts a separate Node process and imports **your original file**.
3. It evaluates the preconditions, calls the function once, and evaluates the postcondition that failed.

```text
Replay clamp.js:7:22  confirmed  result = 1n
```

`confirmed` means that the real function broke the same rule. `not-reproduced` means that the result met it, for example because the model describes an unreachable state or, if VerifyScript has a bug, because its model of JavaScript is wrong. The diagnostic stands in every case. Replay adds an observation and never turns a failure into a pass.

This runs your code with your permissions, so use it only on code you trust. [`--gen-tests`](../diagnostics.md#turn-counterexamples-into-regression-tests) writes the same kind of call to a test file that you can keep.

### Replay a proof

For a proof there is no input to run. For a large part of integer arithmetic there is a **certificate** instead, which can be checked without searching.

Take the branch `x < low` of `clamp`, which returns `low`. Breaking the upper bound there needs both of these to hold:

```text
high - low     >= 0     from low <= high
low - high - 1 >= 0     from low > high, for integers
```

Add them and everything cancels, which leaves `-1 >= 0`. So the certificate is the two weights, 1 and 1. Finding weights is a search, while checking them is a multiplication and an addition with exact `bigint` arithmetic.

The [Node API](../api.md#save-and-replay-a-linear-proof) records and replays such proofs:

- **`generateLinearProof`** checks the program and records each query, its formulas, and its weights or derivation steps.
- **`replayLinearProof`** reads your **current** sources and builds every query again. It compares them with the recording and checks the weights against the inequalities that it built itself.

The recording is untrusted. It supplies hints, never a premise or an inequality. With all weights set to zero, replay reports `Invalid linear proof weights`. After an edit that changes a formula it reports `Stale proof step (goal or premises changed)`, and with a step left out, `Missing proof step`.

Replay does not ask Z3 whether a violation is possible. It still uses Z3 to confirm that the preconditions can hold and to represent formulas. It also uses the same translation from JavaScript as the check, so it cannot find a mistake there.

`vsc check --require-certificates` demands a certificate for every violation that is ruled out. Rounded arithmetic, string contents and most reasoning with quantifiers [have none](../api.md#require-checked-certificates), so valid proofs can fail this option.

## Where the design comes from

Lowering a language to a small one, generating logical questions and passing them to a solver is an established design for verifiers. VerifyScript follows it with an IR, a frontend and an engine of its own. It is not built on any of the verifiers below.

**Projects with the same overall shape**

| Project                                                 | Its middle layer                                                                                                                              |
| ------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------- |
| [Boogie](https://github.com/boogie-org/boogie)          | A language made for building verifiers, used by [Dafny](https://dafny.org/) among others. It turns programs into conditions for an SMT solver |
| [Viper](https://www.pm.inf.ethz.ch/research/viper.html) | An intermediate language with two verifiers. One generates conditions through Boogie, the other uses symbolic execution and Z3                |
| [Rattle](https://github.com/anthropics/rattle)          | The compiler's own MIR. Contracts become proof obligations over it, and proofs are written in a proof assistant                               |
| [LemmaScript](https://github.com/midspiral/LemmaScript) | An IR between TypeScript and generated [Dafny or Lean](https://github.com/midspiral/LemmaScript/blob/main/DESIGN.md) code                     |

VerifyScript is closest to the symbolic execution side of this family, except that it merges the states after a branch where a classic [symbolic executor](https://doi.org/10.1145/360248.360252) follows each path separately.

**Ideas it takes from others**

| Idea                                             | Source                                                                                                           |
| ------------------------------------------------ | ---------------------------------------------------------------------------------------------------------------- |
| Contracts and proofs as part of everyday code    | [Rattle](../comparisons/rattle.md)                                                                               |
| Certificates that a separate checker confirms    | [formver-ts](https://github.com/n3m6/formver-ts)                                                                 |
| Expanding the body of a callee for one level     | [esverify](https://github.com/levjj/esverify)                                                                    |
| Regression tests from counterexamples            | [TheoremTS](https://github.com/theoremts/theorem)                                                                |
| Guessing invariants and dropping those that fail | Houdini, from [Flanagan and Leino's annotation assistant for ESC/Java](https://doi.org/10.1007/3-540-45251-6_29) |

The [comparisons](../comparisons/index.md) show the same task in several of these tools.

## Why it is built this way

**Why have an IR at all?** Functions, methods, `.vts` modules and package contracts all lower to it, so they share one engine. A feature added there can usually serve all of them, and there is one symbolic executor to get right. The IR is also useful after a proof: runtime guards, generated tests and replay conditions are printed from the lowered contract, so they have the meaning that was checked.

**Why not Boogie or Viper?** An IR made for JavaScript can represent its numbers, strings and missing values directly and keep a source position on every node, which the diagnostics need. Everything runs in Node or a browser: the TypeScript compiler is JavaScript, and Z3 runs as WebAssembly. There is no other toolchain to install.

This has a cost. Boogie and Viper have been used and studied by many projects, while this translation and engine are used by one, and both are [trusted](../verification.md#what-you-still-have-to-trust). VerifyScript also has no general logic for ownership, such as the permissions in Viper. A [comparison with Silicon](https://github.com/bhouston/verifyscript/blob/main/docs/design/viper/README.md) found that explicit permissions can preserve an unrelated field across a loop and describe an entire linked list. Checked call frames already preserve fields outside a method's write set. Keeping the engine lets ordinary contracts cover aliased arguments by default, retains source-level counterexamples and keeps the browser playground independent of a JVM. The [Boogie comparison](https://github.com/bhouston/verifyscript/issues/1480) is a separate question.

Ordinary checks use [checked frames](https://github.com/bhouston/verifyscript/issues/2507) for eligible method calls. A caller can keep facts about fields outside the helper's inferred or declared writes while using its proved contract. If `a.clear()` can write only `a.x`, then `b.y` stays the same even when `a === b`. Keeping the old value of `b.x` takes a proof that the objects differ or that the call preserves the value. The checker uses the existing heap and makes no ownership assumption.

**Why one value per field instead of solver arrays?** Representing each field as an SMT array is simpler, and [both were measured](https://github.com/bhouston/verifyscript/blob/main/docs/design/object-ir.md#measurements) on Three.js methods. Methods that write to a single object cost the same. When two writes can reach the same object, arrays leave the aliases and the floating-point arithmetic to Z3 together:

| Method               | One value per field | Solver arrays |
| -------------------- | ------------------: | ------------: |
| Vector3.add          |                  10 |            10 |
| Box3.union           |                 858 |     1,641,008 |
| Triangle.getMidpoint |                  14 |    34,900,303 |

The unit is Z3's own count of its steps. Resolving reads and writes in the engine often leaves the solver with nothing to do.

**Why count steps instead of seconds?** Each query has a limit in the same unit, so a busy laptop and an idle server reach the same answer. A time limit exists only to stop a solver that hangs.

## How the translation is tested

A mistake in lowering or in the engine could produce a false proof, and no certificate would show it. These checks look for such mistakes:

- **Search for false proofs.** `pnpm check:sound` runs verified examples in Node on many inputs. It also generates programs with known answers and fails if a false contract verifies.
- **Comparison with an interpreter.** For a small numeric subset, a test evaluates the IR independently and compares the results with the emitted JavaScript.
- **Pairs of programs.** Each feature is tested with a program that verifies and one that must fail.
- **Self-checks.** VerifyScript [checks some of its own arithmetic](https://github.com/bhouston/verifyscript/blob/main/docs/engineering-notes.md#how-verifyscript-checks-its-own-arithmetic), including helpers of the certificate checker.

They can expose a mistake but cannot show that there is none. If you find a wrong "verified", please [report it](https://github.com/bhouston/verifyscript/blob/main/SECURITY.md).
