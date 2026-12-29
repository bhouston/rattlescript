---
sidebar_label: Theorem
---

# VerifyScript and Theorem

[Theorem](https://github.com/theoremts/theorem) checks TypeScript contracts with Z3. It can suggest predicates and [turn a counterexample into a regression test](https://github.com/theoremts/theorem#counterexamples-as-regression-tests).

## Find a contract

In VerifyScript, use `vsc suggest file.ts` for input requirements or `vsc suggest --ensures file.ts` for guarantees about the result. Review each [suggestion](../diagnostics.md#suggest-a-first-contract) against the intended API. Requiring a nonzero divisor, for example, would exclude zero even if the function should handle it.

## Save a failing input

The [broken clamp](https://github.com/bhouston/verifyscript/blob/main/examples/failing/clamp.ts) promises a result between `low` and `high`. For `(9n, 0n, 5n)` it returns `9n`. From the repository root, generate a test and run it against the exported function.

```sh
vsc check --gen-tests clamp.test.mjs examples/failing/clamp.ts
node --test clamp.test.mjs
```

The check exits with status 1. The test checks the promised range using a failing input chosen by the solver. Change the upper branch to `return high;` and run the same test again.

Generating the test leaves the module unexecuted. Running it executes the module, so use trusted code. [Test generation](../diagnostics.md#turn-counterexamples-into-regression-tests) skips cases such as abstract counterexamples that lack a concrete input.
