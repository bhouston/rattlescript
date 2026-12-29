# Where VerifyScript can improve

A search that always reports “no match” can pass a weak contract. Try `pnpm verifyscript check --review examples/native/scan.rts examples/native/first.rts` to see which guarantees rule out that implementation. Run `pnpm verifyscript check --assumptions examples/lookup.js` to see what callers must supply.

## How the JavaScript and TypeScript tools compare

The [home page](https://verifyscript.org/#comparison) has a table of what each tool does. The goal is for VerifyScript to do what each of the others does, in one tool. It is not a superset of them: [each gap has an open issue](#where-another-tool-does-more). The home page table does not show the issues, so this section has them, with the evidence for each row. Update both together.

The VerifyScript column was checked against [0.0.18](https://github.com/bhouston/verifyscript/tree/v0.0.18). The other revisions are [LemmaScript](https://github.com/midspiral/LemmaScript/tree/75f305e) `75f305e`, [Theorem](https://github.com/theoremts/theorem/tree/0551ca3) `0551ca3`, [formver-ts](https://github.com/n3m6/formver-ts/tree/a76c4eb) `a76c4eb`, [esverify](https://github.com/levjj/esverify/tree/183b077) `183b077` and [RefScript](https://github.com/UCSD-PL/refscript/tree/884306f) `884306f`. We ran small examples through VerifyScript and Theorem 0.11.0, and generated Dafny with LemmaScript 0.6.24 without running Dafny. The formver-ts, esverify and RefScript columns come from their documentation, source and tests.

### Source files and contracts

The JavaScript and TypeScript rows refer to source files the verifier reads directly. Each tool supports a subset of its input language. The JSDoc rows distinguish where you write a contract from how you give a JavaScript parameter a type.

- [VerifyScript](../../packages/docs/docs/jsdoc.md) reads `@requires` and `@ensures` in both languages. In JavaScript it also reads types such as `@param {number} x` and `@returns {number}`.
- [formver-ts](https://github.com/n3m6/formver-ts/blob/a76c4eb/README.md) reads `@pre` and `@post` in JSDoc on TypeScript functions. The types come from TypeScript.
- [LemmaScript](https://github.com/midspiral/LemmaScript/blob/75f305e/SPEC.md) uses `//@ requires` comments in TypeScript. [RefScript](https://github.com/UCSD-PL/refscript/blob/884306f/tests/pos/loops/for-03.ts) uses `/*@ ... */` refinement annotations in TypeScript. Both allow comment-only specifications.
- [Theorem](https://github.com/theoremts/theorem/blob/0551ca3/README.md) uses calls such as `requires()` in TypeScript. [esverify](https://github.com/levjj/esverify/blob/183b077/README.md) uses similar pseudo-calls in JavaScript.

### Where VerifyScript does more

- **Numbers.** VerifyScript models [binary64 rounding, NaN and infinities](../../packages/docs/docs/numbers.md) for plain `number`. For example, `x === x` fails for NaN and `x < Infinity` fails for positive infinity. VerifyScript refutes `0.1 + 0.2 === 0.3`, and refutes `x + 1 > x` for a large integer `x`. Theorem proves both, because it models `number` as a real number. LemmaScript [documents](https://github.com/midspiral/LemmaScript/blob/75f305e/MODEL.md) unbounded integers and exact reals. esverify also uses integers and reals. formver-ts accepts only safe integers and checks their range.
- **String methods.** VerifyScript can prove that [the last part of `path.split('/')`](../../packages/docs/docs/strings.md#parts-of-a-split) contains no slash and is a suffix of `path`. VerifyScript also reasons about the contents of strings returned by `replaceAll`, `repeat`, `padStart` and `padEnd`. LemmaScript’s default Dafny model [knows](https://github.com/midspiral/LemmaScript/blob/75f305e/tools/src/dafny-preambles.ts#L410-L414) only how many parts `split` can have and how long they can be. A project can [replace that model](https://github.com/midspiral/LemmaScript/blob/75f305e/DESIGN_PREAMBLES.md) with its own Dafny definition, which can prove facts about the contents, as [an example](https://github.com/midspiral/string-split-example-lemmascript) shows. Both support `trim`, and both know the exact case only of ASCII strings.
- **Loops that never end.** Theorem accepts a `while (true)` loop with no `decreases` clause and then proves any postcondition. VerifyScript requires a measure, or infers one.
- **Errors.** VerifyScript runs a `catch` or `finally` block with the state that the code has where it throws, and checks class invariants there. Theorem accepts `try`, but [starts the `catch`](https://github.com/theoremts/theorem/blob/0551ca3/packages/core/src/parser/expr.ts#L758) without the assignments of the block. LemmaScript treats a `throw` as unreachable. RefScript accepts `throw` and rejects `try`.
- **Replay.** On the home page example, [`verifyscript replay checkout.js`](../../packages/docs/docs/cli-guide.md#replay-a-counterexample) calls the exported function in Node with three `1n` arguments and confirms the result `-1n`. It supports synchronous scalar cases and executes trusted code only at the user's request. [esverify](https://github.com/levjj/esverify/blob/183b077/src/verification.ts#L69-L115) evaluates a test built from the model. The row counts running a solver counterexample as part of verification or replay. [Theorem's test generation](https://github.com/theoremts/theorem/blob/0551ca3/packages/cli/src/index.ts#L41) is counted separately, as is [LemmaScript's replay of Quint traces](https://github.com/midspiral/LemmaScript/blob/75f305e/TUTORIAL_QUINT.md#6-replay-quint-traces-against-your-real-typescript-runtime).
- **Clause coverage.** [`verifyscript check --require-clause-coverage`](../../packages/docs/docs/diagnostics.md#find-clauses-that-did-not-get-a-proof) can fail CI for an explicit proof clause that never received a proof, including one unreachable on every path. This row requires a coverage check beyond failing on refuted contracts. Run it with `--json examples/checkout/checkout.js examples/checkout/split.ts` to see 13 proved guarantees and six assumed preconditions.
- **Loop annotations.** [`--init-proof` and `--proof`](../../packages/docs/docs/loop-invariants.md#keep-loop-annotations-in-a-separate-file) let a separate file supply invariants and measures for ordinary `for` and `while` loops in named top-level TypeScript functions. This row concerns loops inside an existing implementation. External declarations for library calls have their own row.
- **Suggestions.** [`verifyscript suggest --ensures`](../../packages/docs/docs/diagnostics.md#suggest-postconditions-and-loop-annotations) checks candidate guarantees independently. Plain `verifyscript suggest` proposes input requirements. [Theorem](https://github.com/theoremts/theorem/blob/0551ca3/README.md?plain=1#L123) can propose both together. In VerifyScript, `verifyscript suggest --loops examples/count.js` also prints a proved index bound and decreasing measure for `firstZero`.
- **Weak contracts.** [`verifyscript check --review`](../../packages/docs/docs/diagnostics.md) checks whether a verified contract still holds when the function returns a constant or one of its arguments. For example, a search contract that checks only the range of the result may allow `return -1` for every input. LemmaScript’s `claimcheck` compares a contract with a description in prose.
- **Trusted contracts.** [`--approved-contracts`](../../packages/docs/docs/contracts.md#limit-what-is-trusted) lets a project name the packages or files whose contracts it trusts. Verification fails if a proof uses an unapproved external contract.
- **Installation.** LemmaScript needs Dafny or Lean, and formver-ts, esverify and RefScript need a separate Z3.

[Generic calls](../../packages/docs/docs/supported/generics.md#objects-for-a-type-parameter) can now pass record parameters with required scalar fields. A private receiver can also use a [contract on a TypeScript callback alias](../../packages/docs/docs/rts/callbacks.md#define-your-own-callback-contract-in-typescript) to reason about every step that meets it. This covers unary bigint arithmetic callbacks.

### Where another tool does more

Each row is a “Partial” in the VerifyScript column of the home page table. The second column names that row.

| Gap in VerifyScript                                                                          | Home page row                     | Tools that do it                                                     | Issue                                                                                                                      |
| -------------------------------------------------------------------------------------------- | --------------------------------- | -------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------- |
| `null` for keys of a `Map` or `Set`, a tagged union as a result, and arrays in class methods | null and undefined                | LemmaScript                                                          | [#1025](https://github.com/bhouston/verifyscript/issues/1025)                                                              |
| Arrays inside the elements of an array, changes to arrays of objects in methods              | Arrays of objects                 | LemmaScript, RefScript                                               | [#598](https://github.com/bhouston/verifyscript/issues/598)                                                                |
| Passing a new object literal to a generic function, or passing a record with optional fields | Generic functions                 | LemmaScript, Theorem, formver-ts, RefScript                          | [#392](https://github.com/bhouston/verifyscript/issues/392)                                                                |
| Returning a closure from a function                                                          | Closures and function parameters  | LemmaScript, esverify, RefScript. Theorem verifies returned closures | [#491](https://github.com/bhouston/verifyscript/issues/491)                                                                |
| Abstract methods, static methods                                                             | Classes                           | RefScript checks subclasses                                          | [#811](https://github.com/bhouston/verifyscript/issues/811)                                                                |
| Async functions that change an object                                                        | await                             | Theorem accepts them, and treats `await x` as `x`                    | [#894](https://github.com/bhouston/verifyscript/issues/894), [#1017](https://github.com/bhouston/verifyscript/issues/1017) |
| Loop invariants for steps that are not constant                                              | Infers loop invariants            | Theorem suggests them. RefScript infers refinements                  | [#997](https://github.com/bhouston/verifyscript/issues/997)                                                                |
| Conditions on a whole array in a schema, such as that all ids differ                         | Reads Zod and Effect 3 schemas    | Theorem                                                              | [#910](https://github.com/bhouston/verifyscript/issues/910)                                                                |
| Lemmas about specification functions outside `.rts` files, and lemmas in methods             | Handwritten lemmas                | LemmaScript, esverify                                                | [#993](https://github.com/bhouston/verifyscript/issues/993)                                                                |
| Proofs checked by a small kernel                                                             | Proofs checked without the solver | formver-ts, and LemmaScript with Lean                                | [#503](https://github.com/bhouston/verifyscript/issues/503)                                                                |

## Implementation progress

**Done** means the requested behavior works in the stated subset. **Partial** identifies the remaining gap. **Open** means the proposed capability still needs implementation. The studies preserve historical examples and link to current evidence in their action lists. Counts below cover the eight studies only. The six priorities at the end overlap with those studies.

| Study                       | Done | Partial | Open |
| --------------------------- | ---: | ------: | ---: |
| [Rattle](rattle.md)         |    7 |       3 |    0 |
| [TheoremTS](theoremts.md)   |    3 |       0 |    0 |
| [formver-ts](formver-ts.md) |    3 |       0 |    0 |
| [RefScript](refscript.md)   |    1 |       1 |    1 |
| [esverify](esverify.md)     |    3 |       0 |    0 |
| [JaVerT](javert.md)         |    3 |       0 |    0 |
| [Dafny](dafny.md)           |    3 |       0 |    0 |
| [Verus](verus.md)           |    3 |       0 |    0 |
| **Total**                   |   26 |       4 |    1 |

The latest changes cover [record results, proof imports and bounded queues](rattle.md), [generic callbacks with readonly context](esverify.md) and [per-goal evidence](../../tests/evidence.test.ts). These milestones cover the specific examples in each action. The [Rattle capability tables](rattle.md) describe where support is still narrower.

See the [fork experiments and open box failures](../../packages/three/threejs-formal-verification.md#sequence-contracts-and-stronger-checks-on-the-fork) for direct checks, adaptations and counterexamples.

The next priorities are to allow explicit callback write sets, invalidate array facts after potentially mutating calls, and distinguish normal completion from exceptions and cancellation.

## Which tool offers the most useful idea?

Each study links to primary sources, works through an example and ends with testable improvements. The rows compare specific capabilities. A tool can check more properties of one program while accepting fewer programs overall.

| Tool                                     | What it does well                                                                                              | What adopting the idea would cost                                                                                                 |
| ---------------------------------------- | -------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------- |
| [TheoremTS](theoremts.md) · TypeScript   | Extracts candidate contracts from guards and recreates shared object arguments in tests.                       | Authors must review inferred requirements. A guard may handle a valid input by returning early.                                   |
| [formver-ts](formver-ts.md) · TypeScript | Keeps runtime checks at public entry points and can remove redundant internal checks.                          | Validating every element of an exported numeric array can turn a constant-time lookup into a linear scan.                         |
| [RefScript](refscript.md) · TypeScript   | Infers local index bounds from control flow and refinements.                                                   | Facts about length need a reason to survive writes through aliases.                                                               |
| [esverify](esverify.md) · JavaScript     | Specifies what a callback accepts and returns, allowing a proof for multiple implementations.                  | Captured state, exceptions and numeric rounding complicate that promise.                                                          |
| [JaVerT](javert.md) · JavaScript         | Describes property descriptors and prototype lookup, including why a write can fail.                           | Authors must describe more of the heap than VerifyScript requires for ordinary fields.                                            |
| [Dafny](dafny.md)                        | Guesses termination measures and checks them.                                                                  | A failed guess needs a useful explanation and a way to override it.                                                               |
| [Verus](verus.md) · Rust                 | Packages inductive arguments as reusable proof functions.                                                      | The checker must prevent erased proof code from changing executable behavior.                                                     |
| [Rattle](rattle.md) · Rust-like          | Reports foreign assumptions and proves backend properties from an intermediate representation to machine code. | Auditing trusted declarations is feasible here. Extending a proof through a JavaScript engine would be a much larger undertaking. |

## How could `ensures` read more naturally?

Consider the lower endpoint of [clamp](../../examples/native/clamp.rts). When the input falls below the lower bound, the result must equal that bound. Here are three ways to state the same rule for integers, assuming a named result in Dafny.

```text
VerifyScript OR       ensures x >= low || result === low;
Dafny                ensures x < low ==> result == low
VerifyScript JSDoc    @ensures lower: implies(x < low, result === low)
```

[Dafny’s implication operator](https://dafny.org/dafny/DafnyRef/DafnyRef) lets the author write the triggering case directly. VerifyScript accepts the same condition in `implies`. A failed JSDoc guarantee can identify the clause as `lower`.

The translation needs care. Lower `implies(a, b)` to `!a || b` so the verifier checks an indexed read in `b` only when `a` holds. A normal JavaScript function evaluates both arguments first. Also, rewriting `!(x < low)` as `x >= low` changes the answer for `NaN`. Keep the logical negation in [floating-point mode](../../packages/docs/docs/numbers.md#check-floating-point-code).

## What would a deeper check catch?

In [findNonzero](../../examples/native/scan.rts), returning the array length always satisfies the range and conditional element checks. For `[0n, 3n, 5n]`, results 1, 2 and 3 all pass. [firstNonzero](../../examples/native/first.rts) additionally promises that every earlier element is zero. Only 1 passes. The contract review checks this replacement. The author decides whether the weaker promise was deliberate.

A separate risk arises when the caller violates the model. A sparse array can pass a bounds check and still return `undefined`. The [lookup example](../../examples/lookup.js) needs a dense array. The assumption report shows this requirement. Native builds can opt into validation with `--checked-exports`.

## Which verifier gets back to the developer faster?

TheoremTS finished sooner on three small TypeScript checks on one Apple M3. These are **fresh CLI process times** in milliseconds, including startup, parsing, verification and reporting. Each cell gives the median and observed range. A long-running editor session, a large project or a different specification could reverse the order.

| Workload                          |    VerifyScript |       TheoremTS |
| --------------------------------- | --------------: | --------------: |
| One correct function              |   418 (366–706) | 273.5 (243–468) |
| Twenty correct copies in one file | 603.5 (491–758) |   381 (350–447) |
| One broken function               | 380.5 (363–437) | 261.5 (244–305) |

Here is the complete VerifyScript input.

```ts
import { ensures } from '@verifyscript/core';
export function clip(x: number): number {
  ensures((result: number) => 0 <= result && result <= 10);
  if (x < 0) return 0;
  if (x > 10) return 10;
  return x;
}
```

For [TheoremTS](https://github.com/theoremts/theorem#writing-contracts), import `ensures` and `output` from `theoremts` and use `ensures(0 <= output() && output() <= 10)`. For the batch, keep one import and name the functions `clip0` through `clip19`. For the failure, replace `return 10` with `return x`. Both tools proved every correct copy and reported `x = 11` on the broken branch. TheoremTS also printed the branch decisions and fractional witnesses including `10.5`. At that revision VerifyScript assumed safe integers by default. It now uses binary64 numbers. The same range check therefore covers different inputs. Neither contract requires the function to preserve in-range inputs.

To reproduce, use Node 26.3.0 on arm64, VerifyScript at `ed6c78f` with `z3-solver` 5.5.0 and `theoremts-cli` 0.11.0 with `z3-solver` 4.16.0. Run the built files directly with `node dist/cli.js check file.ts` and `node node_modules/theoremts-cli/dist/index.js verify --strict file.ts` in the corresponding projects. For each workload, alternate which tool goes first, run sequentially, discard two warm-ups per tool and time ten runs each with a monotonic clock through process exit, capturing output. Round each sample to milliseconds before computing the median.

This measures the feedback delay for these examples. It cannot isolate solver speed or establish an overall winner among eight tools. The small increase from one to twenty functions makes it worth measuring repeated edits in a single process. [Verification sessions](../../packages/core/src/incremental.ts) now reuse successful proofs in memory. In a separate local experiment on the fork’s `MathUtils.js` in isolated float64 mode, the initial check took 1,947 ms and an unchanged check took 47 ms. Changing the lower endpoint guarantee rechecked one function, reused seven and reported the deliberate error in 703 ms. These are individual API observations from the first implementation wave, separate from the CLI medians above.

On the pinned Three.js fork (`ff0605d`), four new sessions in one Node 26.3.0 process checked `src/math/Vector2.js` with `{ isolated: true, numericMode: 'float64' }` at VerifyScript `32c5108`. The initial calls took 1,484, 896, 811 and 753 ms for 46 functions each. Immediate repeats took 149, 92, 111 and 89 ms respectively and reused all 46 proofs. These local timings include frontend work. Only the first session paid process-wide initialization costs.

## Action items for VerifyScript

1. **Done** · **Expose gaps in guarantees.** Add an opt-in review that tries constant or sentinel returns. Report the surviving array-length replacement for `findNonzero` and reject it for `firstNonzero`. List trusted declarations and input assumptions separately. See the [review](../../tests/review.test.ts) and [assumption](../../tests/assumptions.test.ts) tests.
2. **Done** · **Make conditional guarantees easier to read.** Prototype proof-only `implies` in JSDoc. Test a guarded array read on empty input and a floating-point comparison with `NaN`. The [implication tests](../../tests/implies.test.ts) exercise both edge cases.
3. **Done** · **Automate routine annotations.** Suggest both a counter bound and a decreasing measure for a unit-step scan. Verify each suggestion independently. With a step of two, suppress the inclusive upper bound if the counter can overshoot. [Inference](../../tests/inferred-loops.test.ts) proves both clauses for simple scans. An invalid candidate is suppressed and the checker requests an explicit clause.
4. **Done** · **Make failures reproducible.** Generate tests that preserve object identity. Reproduce the in-place swap failure from TheoremTS’s comparison and explain skipped cases. The [replay tests](../../tests/regression.test.ts) run the in-place swap before and after its repair.
5. **Done** · **Expand proof reuse.** Begin with erased lemmas, then introduce contracts for pure callbacks. Reject an identity callback where strict growth is required and verify that lemma calls leave emitted JavaScript unchanged. [Imported lemmas](../../tests/proof-imports.test.ts) let multiple modules share a proof. [IncreasingBigInt](../../examples/native/callbacks.rts) supports the strict-growth case for named arithmetic callbacks.
6. **Done** · **Reduce edit latency.** Measure unchanged checks and one-function edits in a persistent process. Compare diagnostics with clean runs after changing a callee contract, a library declaration or numeric mode. Require matching results before enabling reuse. The [session tests](../../tests/incremental.test.ts) compare reuse with clean verification. The measurements above cover one actual edit.
