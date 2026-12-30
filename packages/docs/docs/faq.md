---
description: Learn how VerifyScript compares with TypeScript and testing, which guarantees it checks and how to interpret a failed proof.
---

# Frequently asked questions

Short answers to what newcomers ask first, each with a link to the page that has the detail.

## Doesn't TypeScript already do this?

TypeScript checks the types of values. It can say that a function takes two numbers and returns a number, but not that the result is no greater than the first argument. VerifyScript uses TypeScript's parser and type checker, then checks relationships between values.

## Why not just write tests?

Keep writing tests. They run your real code in a real engine and catch things a model leaves out, but they only cover the inputs you thought of. VerifyScript considers every permitted input, within its model, for the properties you state. `--gen-tests` turns a counterexample into a [regression test](tutorial.md#4-keep-it-as-a-regression-test).

## Will it work on my existing code?

On some functions. VerifyScript handles a subset of JavaScript and rejects the rest with an error. In a TypeScript project, `vsc check` without files checks only the functions with contracts and [what their proofs use](tsconfig.md#which-files-are-checked). For JavaScript files, use `--isolated`, so that unrelated code does not stop the check. See [Will it work on my code?](supported.md), what is [left out on purpose](unsupported.md), and the [case studies](case-studies/index.md) for how much of Three.js and five other open-source projects verifies.

## Do I have to verify the whole project?

No. VerifyScript is designed to be adopted incrementally. Put a contract on one function, run the check, and grow coverage over time. Functions without contracts keep working as before, and there is no build step to add. An agent can [set it up for you](agent-setup.md).

## What does "verified" mean?

The solver found no permitted input that breaks your `@ensures` clauses or the built-in checks, such as array bounds and safe integer overflow. "Permitted" means the input has the declared type and satisfies `@requires`. It does not mean the function is correct: if the contract leaves something out, the checker will not notice. The [tutorial](tutorial.md#5-fix-it-badly) shows a wrong function that verifies.

## Is every reported failure a real bug?

No. A `Counterexample` gives inputs you can run yourself, and [`vsc replay file.ts`](cli-guide.md#replay-a-counterexample) runs them for you in Node on code you trust. With loops, arrays, `Map` and `Set`, or calls to helpers, you may get a `Solver model (may be abstract)` instead: a state that the contracts and invariants allow and your program might never reach. The usual cause is a loop invariant or a helper's contract that says too little. See [how to read a model](diagnostics.md#read-a-model).

## Does it change my bundle or runtime?

No. JSDoc contracts are comments: they need no imports, add no runtime cost, and `vsc check` never rewrites your source. A development install takes about 70 MB, mostly for the solver and TypeScript. There are two exceptions:

- Imported helpers such as `invariant(...)` are real function calls and make `@verifyscript/core` a runtime dependency. Where startup or size matters, [use comments](jsdoc.md#loop-invariants-and-assertions) instead.
- `vsc build` can add [runtime checks](jsdoc.md#check-calls-at-run-time) for callers when you ask for them.

## How slow is it?

About half a second to a second for a small file with simple arithmetic. In a [latency study](https://github.com/bhouston/verifyscript/blob/main/studies/latency/README.md) on an Apple M3, the median command-line run took 0.50 s for one function and 1.04 s for 17 functions, and rechecking the 17 unchanged functions in a running session took 52 ms. Floating point, products of several variables and complex string conditions can take much longer. Each solver query has a [resource limit](api.md#limit-the-solver) in solver steps, so a query that reaches it is inconclusive on a slow machine as on a fast one.

## Does my code leave my machine?

No. Verification runs locally. `vsc check` reads the source under verification without running it. A [CLI config](config.md) and its imports run with your permissions and can access the network. Use `--no-config` to skip them. If VerifyScript itself crashes, it sends a report only if you [turned crash reports on](cli-guide.md#crash-reports).

## Is it useful with AI-written code?

It can be. A contract is short enough for a person to review, and a counterexample gives an agent something concrete to fix. An agent can also cheat by weakening the contract, so review contract changes as carefully as code. See [Use it with AI agents](ai-agents.md).

## Isn't writing the contract as hard as writing the code?

Sometimes. If the only contract you can think of repeats the implementation, checking it tells you little. Contracts help when the promise is simpler than the code: the parts add up to the total, the index is in range, nothing is lost. See the [contract patterns](ai-agents.md#contract-patterns).

## Why not property-based testing?

Property-based testing, with a tool such as [fast-check](https://github.com/dubzzz/fast-check), checks similar properties on generated inputs and runs on nearly any JavaScript, including async code and libraries. Generated inputs can miss a bug that needs one exact value, and a passing run is not a proof. VerifyScript solves for a failing input and can establish that none exists in its model, at the price of a much smaller language and occasional inconclusive answers.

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
