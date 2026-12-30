---
description: Learn how VerifyScript compares with TypeScript and testing, which guarantees it checks and how to interpret a failed proof.
---

# Frequently asked questions

## Doesn't TypeScript already do this?

TypeScript can check that a function takes two numbers and returns a number. VerifyScript can also check that the result never exceeds the first argument.

## Why not just write tests?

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

No. JSDoc contracts are comments: they need no imports, add no runtime cost, and `vsc check` never rewrites your source. A development install takes about 70 MB, mostly for the solver and TypeScript. There are two exceptions:

- Imported helpers such as `invariant(...)` are real function calls and make `@verifyscript/core` a runtime dependency. Where startup or size matters, [use comments](jsdoc.md#loop-invariants-and-assertions) instead.
- `vsc build` can add [runtime checks](jsdoc.md#check-calls-at-run-time) for callers when you ask for them.

## How slow is it?

In a [latency study](https://github.com/bhouston/verifyscript/blob/main/studies/latency/README.md) on an Apple M3, median CLI times were 0.50 s for one function and 1.04 s for 17. Rechecking the same 17 functions in a running session took 52 ms. Floating-point arithmetic, products of several variables and complex string conditions can take much longer. Each query has a [limit on solver steps](api.md#limit-the-solver). Reaching it gives an inconclusive result regardless of machine speed.

## Does my code leave my machine?

`vsc check` reads your source locally without running it. A [CLI config](config.md) and its imports run with your permissions and can access the network. Use `--no-config` to skip them. VerifyScript sends crash reports only if you [enable them](cli-guide.md#crash-reports).

## Is it useful with AI-written code?

Yes. Review the contract before asking [an agent](ai-agents.md) to fix a counterexample. Review changes to the contract too. Weakening it can make a check pass without fixing the bug.

## Isn't writing the contract as hard as writing the code?

Sometimes. A contract that repeats the implementation tells you little. Look for a simpler rule, such as “the parts add up to the total” or “the index stays in range.” See [contract patterns](ai-agents.md#contract-patterns).

## Why not property-based testing?

[fast-check](https://github.com/dubzzz/fast-check) runs your JavaScript on generated inputs, including calls to libraries and async code. It can miss a bug that needs one exact input. VerifyScript can prove that no failing input exists in its model. It supports less of JavaScript and can return an inconclusive result.

## Why not Dafny?

[Dafny](https://dafny.org/) has its own language for programs and proofs and can compile to JavaScript. VerifyScript checks the JavaScript or TypeScript you already have. See [how to prove a search finds the first match](comparisons/dafny.md) or [compare other verifiers](comparisons/index.md).

## What am I trusting?

VerifyScript's translation of your code into logic, the Z3 solver, any library contracts the proof uses, the JavaScript engine, and callers outside the checked code, who must respect the types and `@requires`. The full list is in [what you still have to trust](verification.md#what-you-still-have-to-trust).

## Can it be wrong?

Yes. A mistake in the translation of your code into formulas could let a false contract pass. The test suite compares results with Node and includes adversarial cases, but the checker as a whole is not verified. If you find a wrong "verified" result, please [report it](https://github.com/bhouston/verifyscript/blob/main/SECURITY.md).

## Is it ready for production?

Start with small functions that have clear contracts, and keep regression tests for the behavior your application depends on. Pin the VerifyScript version in CI because language support, diagnostics and the API can change.

## Is this made by Anthropic?

No. VerifyScript is an independent project, not affiliated with or endorsed by Anthropic. It is inspired by [Anthropic's Rattle](https://github.com/anthropics/rattle), a research preview of a Rust-like language with a verified backend. VerifyScript checks source code and has no verified backend. See the [comparison](verification.md#how-it-compares-with-rattle).
