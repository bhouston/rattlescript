---
description: Learn how VerifyScript compares with TypeScript and testing, which guarantees it checks and how to interpret a failed proof.
---

# Frequently asked questions

## Doesn't TypeScript already do this?

TypeScript checks the types of values. It can say that a function takes two numbers and returns a number. It cannot say that the result is no greater than the first argument. VerifyScript uses TypeScript's parser and type checker, then checks relationships between values.

## Why not just write tests?

Keep writing tests. They run your real code in a real engine and catch things a model leaves out. They only cover the inputs you thought of. VerifyScript considers every permitted input, within its model, for the properties you state.

The two work together. `--gen-tests` turns a counterexample into a [regression test](tutorial.md#4-keep-it-as-a-regression-test).

## Why not property-based testing?

Property-based testing, with a tool such as [fast-check](https://github.com/dubzzz/fast-check), checks similar properties on generated inputs. It runs on nearly any JavaScript, including async code and libraries, so it fits far more code than VerifyScript does.

Generated inputs can miss a bug that needs one exact value, and a passing run is not a proof. VerifyScript solves for a failing input and can establish that none exists in its model. The price is a much smaller language and occasional inconclusive answers.

## What does "verified" mean?

The solver found no permitted input that breaks your `@ensures` clauses or the built-in checks, such as array bounds and safe integer overflow. "Permitted" means the input has the declared type and satisfies `@requires`.

It does not mean the function is correct. If the contract leaves something out, the checker will not notice. The [tutorial](tutorial.md#5-fix-it-badly) shows a wrong function that verifies.

## What am I trusting?

- VerifyScript's translation of your code into logic
- the Z3 solver
- any library contracts the proof uses
- the JavaScript emitter, if you build `.vts` files
- the JavaScript engine
- callers outside the checked code, who must respect the types and `@requires`. In a project check without `--all`, that includes functions without a contract
- code that could [change built-ins or methods at run time](verification.md#changes-to-built-ins-prototypes-and-methods) without naming them

There is [more detail](verification.md#what-you-still-have-to-trust) in the verification guide.

## Can it be wrong?

Yes. VerifyScript translates your code into formulas, and a mistake in that translation could let a false contract pass. It also relies on [stated assumptions](verification.md#what-you-still-have-to-trust), such as callers respecting the declared types.

The test suite compares results with Node and includes adversarial cases, but the checker as a whole is not verified. If you find a wrong "verified" result, please [report it](https://github.com/bhouston/verifyscript/blob/main/SECURITY.md).

## Is every reported failure a real bug?

No. A `Counterexample` gives inputs you can run yourself. With loops, arrays, `Map` and `Set`, or calls to helpers, you may get a `Solver model (may be abstract)` instead. It shows a state that the contracts and invariants allow, and your program might never reach it. The usual cause is a loop invariant or a helper's contract that says too little. See [how to read a model](diagnostics.md#read-a-model).

For a synchronous export with scalar inputs in code you trust, try [`vsc replay file.ts`](cli-guide.md#replay-a-counterexample). It runs the function in Node. A `confirmed` result means the same promise failed on that call. If replay skips a case, the diagnostic still needs investigation.

## Will it work on my existing code?

On some functions. VerifyScript handles a subset of JavaScript and rejects the rest with an error. Most async code and most object mutation are outside it. In a TypeScript project, `vsc check` without files checks only the functions with contracts and [what their proofs use](tsconfig.md#which-files-are-checked). For JavaScript files, use `--isolated`, so that unrelated code does not stop the check. See [Will it work on my code?](supported.md) Some features, such as enums, are [left out on purpose](unsupported.md).

As one data point, 885 of 3,909 eligible declarations in Three.js verify (22.6%), including 377 of 541 functions and methods in its math code (69.7%). Those contracts were written for this project on a fork, not inferred by VerifyScript, and many of them restate the formula. One correction that this work led to, of parameters wrongly documented as optional, is [merged into Three.js](https://github.com/mrdoob/three.js/pull/36146). The [case study](case-studies/threejs.md) covers what the numbers do and do not show.

In [five other open-source TypeScript projects](case-studies/open-source.md), 588 of 5,500 functions verify with a contract (10.7%), from 3.6% in PixiJS to 37% in date-fns. Of those, 436 needed only comments or numeric type annotations.

## How slow is it?

About half a second to a second for a small file with simple arithmetic. In a [latency study](https://github.com/bhouston/verifyscript/blob/main/studies/latency/README.md) on an Apple M3, the median full command-line run took 0.50 s for one function and 1.04 s for 17 functions. Rechecking the 17 unchanged functions in a running session took a median of 52 ms.

Floating point, products of several variables and complex string conditions can take much longer. Each solver query has a [resource limit](api.md#limit-the-solver), which counts solver steps instead of time. A query that reaches it is inconclusive and fails the check, on a slow machine as on a fast one.

## Does it change my bundle or runtime?

JSDoc contracts are comments. They need no imports, add no runtime cost, and `vsc check` never rewrites your source. There are two other cases:

- Imported helpers such as `invariant(...)` are real function calls. They stay in your code, and most of them throw when a condition is false. They also make `@verifyscript/core` a runtime dependency, with Z3 and TypeScript: about 64 MB installed, and startup of an empty script went from 0.03 s to 0.10 s in one measurement. Where startup or size matters, [use comments](jsdoc.md#loop-invariants-and-assertions) for the invariants of loops and of `reduce`, and for assertions.
- `vsc build` compiles `.vts` files to JavaScript and turns the contracts into comments, unless you ask for [runtime validation](vts/publishing.md#validate-callers-of-a-native-module). It can [add the checks](jsdoc.md#check-calls-at-run-time) to `.ts` and `.js` files too.

As a development dependency it is not small. A fresh install took about 70 MB, mostly Z3 and TypeScript.

## Does my code leave my machine?

No. Z3 runs locally as WebAssembly. `vsc check` does not execute your code or contact a server.

## Isn't writing the contract as hard as writing the code?

Sometimes. If the only contract you can think of repeats the implementation, checking it tells you little. Contracts help when the promise is simpler than the code: the parts add up to the total, the index is in range, nothing is lost. See the [contract patterns](ai-agents.md#contract-patterns).

## Is it useful with AI-written code?

It can be. A contract is short enough for a person to review, and a counterexample gives an agent something concrete to fix. An agent can also cheat by weakening the contract, so review contract changes as carefully as code. See [Use it with AI agents](ai-agents.md).

## Is it ready for production?

It is experimental. The checked subset, diagnostics and API may change. JSDoc contracts are low risk to try, because removing them means deleting a comment. Do not make a verified result your only evidence for anything that matters.

## Why not Dafny?

If you can write the code in a language designed for verification, consider [Dafny](https://dafny.org/). It is mature, much more expressive, and can compile to JavaScript.

VerifyScript is for code that is JavaScript or TypeScript and will stay that way. You add a comment, keep your build, and get JavaScript's own number semantics. The [comparison notes](https://github.com/bhouston/verifyscript/blob/main/docs/comparisons/README.md) cover Dafny and other verifiers, including earlier ones for JavaScript and TypeScript.

## Is this made by Anthropic?

No. VerifyScript is an independent project, not affiliated with or endorsed by Anthropic. It is inspired by [Anthropic's Rattle](https://github.com/anthropics/rattle), a research preview of a Rust-like language whose verified backend carries proofs from its intermediate representation to x86-64 executables. VerifyScript borrows the idea of contracts beside code. It has no verified backend, so its guarantees are weaker. See the [comparison](verification.md#how-it-compares-with-rattle).
