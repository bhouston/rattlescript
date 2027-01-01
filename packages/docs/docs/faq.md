---
description: Learn how VerifyScript compares with TypeScript and testing, which guarantees it checks and how to interpret a failed proof.
---

# Frequently asked questions

## Doesn't TypeScript already do this?

TypeScript can check that a function takes two numbers and returns a number. VerifyScript can also check that the result never exceeds the first argument.

## Why not write tests?

Tests run the code you ship and catch behavior the model may miss. VerifyScript checks the properties you specify for every permitted input in its model. Use `--gen-tests` to turn a counterexample into a [regression test](tutorial.md#4-keep-it-as-a-regression-test).

## Will it work on my existing code?

VerifyScript supports a [subset of JavaScript](supported.md) and reports [unsupported features](unsupported.md). In a TypeScript project, `vsc check` checks annotated functions and [their proof dependencies](tsconfig.md#which-files-are-checked). For JavaScript, use `--isolated` to skip unrelated functions. See the [case studies](case-studies/index.md) for examples.

## Do I have to verify the whole project?

No. Add a contract to one function and run the check. You can keep your existing build. A coding agent can [set it up for you](agent-setup.md).

## What does "verified" mean?

Within its model, VerifyScript proved your `@ensures` clauses and built-in checks for all inputs that match the declared types and satisfy `@requires`. A contract can omit a requirement. The [tutorial](tutorial.md#5-fix-it-badly) shows how incorrect code can still pass.

## Is every reported failure a real bug?

No. A `Counterexample` gives inputs you can try. For trusted code, [`vsc replay file.ts`](cli-guide.md#replay-a-counterexample) runs the call in Node.

A `Solver model (may be abstract)` can describe a state your program never reaches. This can happen with loops, arrays, `Map`, `Set` and helper calls. Check whether a loop invariant or helper contract is too weak. See [how to read a model](diagnostics.md#read-a-model).

## Does it change my bundle or runtime?

No. JSDoc contracts are comments: they need no imports and add no runtime cost, and `vsc check` never rewrites your source. The exception is an imported helper such as `invariant(...)`, which is a real function call. [Use comments](jsdoc.md#loop-invariants-and-assertions) to avoid it.

## How slow is it?

A small file takes about a second: in a [latency study](https://github.com/bhouston/verifyscript/blob/main/studies/latency/README.md) on an Apple M3, the median was 0.50 s for one function and 1.04 s for 17. Floating-point arithmetic, products of several variables and complex string conditions can take much longer. Each query has a [limit](api.md#limit-the-solver), and reaching it gives an inconclusive result.

## Does my code leave my machine?

`vsc check` reads your source locally without running it. A [CLI config](config.md) and its imports run with your permissions and can access the network. Use `--no-config` to skip them. VerifyScript sends crash reports only if you [enable them](cli-guide.md#crash-reports).

## Is it useful with AI-written code?

Yes. Review the contract before asking [an agent](ai-agents.md) to fix a counterexample. Review changes to the contract too. Weakening it can make a check pass without fixing the bug.

## Isn't writing the contract as hard as writing the code?

Sometimes. A contract that repeats the implementation tells you little. Look for a simpler rule, such as “the parts add up to the total” or “the index stays in range.” See [contract patterns](ai-agents.md#contract-patterns).

## How does it compare with other tools?

[fast-check](comparisons/fast-check.md) runs your JavaScript on generated inputs, so it covers libraries and async code, but it can miss a bug that needs one exact input. [Dafny](comparisons/dafny.md) has its own language for programs and proofs. VerifyScript checks the JavaScript or TypeScript you already have. It supports less of the language than a test runner and can return an inconclusive result. See [all comparisons](comparisons/index.md).

## Can it be wrong?

Yes. You trust VerifyScript's translation of your code into logic, the Z3 solver, any library contracts the proof uses, and callers outside the checked code, who must respect the types and `@requires`. The checker itself is not verified. Read [what you still have to trust](verification.md#what-you-still-have-to-trust), and if you find a wrong "verified" result, please [report it](https://github.com/bhouston/verifyscript/blob/main/SECURITY.md).

## Is it ready for production?

Start with small functions that have clear contracts, and keep regression tests for the behavior your application depends on. Pin the VerifyScript version in CI because language support, diagnostics and the API can change.
