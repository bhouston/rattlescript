---
sidebar_label: Theorem
---

# VerifyScript versus Theorem

[Theorem](https://github.com/theoremts/theorem) checks TypeScript contracts with Z3 and can [turn a counterexample into a regression test](https://github.com/theoremts/theorem#counterexamples-as-regression-tests), and this page suggests a contract and saves a failing input in both tools.

## Save a failing input

### Theorem

[`theorem suggest`](https://github.com/theoremts/theorem#zero-annotation-analysis-scan-suggest-infer) proposes contracts, and `theorem verify --gen-tests` saves failing inputs.

```sh
theorem suggest src/
theorem verify --gen-tests src/
```

For example, a subtraction function that promises a nonnegative result can fail for `0.25 - 0.5`. Theorem writes a `node:test` case to `.theorem/regressions/` that calls the function and checks the guarantee.

### VerifyScript

Use `vsc suggest` for input requirements and `--ensures` for output guarantees. Pass an explicit test filename to `--gen-tests`. For the same subtraction example, save this as `subtract.ts`.

```ts
/**
 * @requires Number.isFinite(a) && Number.isFinite(b)
 * @ensures result >= 0
 */
export function subtract(a: number, b: number): number {
  return a - b;
}
```

```sh
vsc suggest --ensures subtract.ts
vsc check --gen-tests subtract.test.mjs subtract.ts
node --test subtract.test.mjs
```

The solver can choose a different failing pair. If the intended result has a floor of zero, use `return Math.max(0, a - b);` for finite inputs and rerun the test.

## What carries over

Review [suggestions](../diagnostics.md#suggest-a-first-contract) in either tool: requiring `a >= b` would exclude the very case you wanted to handle.
