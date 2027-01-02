---
title: Formal Verification of VerifyScript
sidebar_label: VerifyScript
---

# Formal Verification of VerifyScript

[VerifyScript](https://github.com/bhouston/verifyscript) checks JavaScript and TypeScript functions against contracts and reports how much of a project those contracts cover. We used VerifyScript to formally check contracts on **43 functions and methods** and found **1 bug**.

## Run it yourself

Check out the branch and run the verification:

```sh
git clone https://github.com/bhouston/verifyscript.git
cd verifyscript
pnpm install --frozen-lockfile
pnpm verify
```

## Example contract

[`trigArity`](https://github.com/bhouston/verifyscript/blob/main/packages/ir/src/verified-math.js) counts the arguments of each trigonometric function that VerifyScript models. One clause checks both directions of a rule.

```js
/** @ensures binary: (result === 2) === (method === 'atan2') */
```

Only `atan2` takes two arguments. When we deliberately made it unary, the checker returned `method = "atan2"` as a counterexample.

## Bugs found

| Bug                                                                                                           | Affected    |
| ------------------------------------------------------------------------------------------------------------- | ----------- |
| **Moving a function raises coverage.** An unverified function in a file of its own was left out of the count. | `vsc check` |

### Moving a function raises coverage from 50% to 100%

**The contract.** Moving a function between source files without changing it should leave project coverage unchanged. With a 100% threshold, one verified function and one skipped function must fail the check. The [CLI test](https://github.com/bhouston/verifyscript/blob/main/tests/cli-output.test.ts) expresses that rule as an assertion.

```ts
expect(run()).toMatchObject({
  status: 1,
  stdout: expect.stringContaining('1 skipped. Verified coverage 50%'),
});
```

**The error.** With one verified function and one unverified function, moving the latter into a file of its own raised the score from 50% to 100%. Writing an unverified function as `export default () => 1` could also hide it.

**The correct behavior.** [The CLI regression tests](https://github.com/bhouston/verifyscript/pull/1200/files) require a 100% threshold to fail in both cases. An imported helper must count only once. A check with an explicit file list still measures just that selection.

## Why coverage stops here

The study counts named top-level functions, methods and accessors in `ir`, `core` and `cli`. It excludes constructors and nested callbacks. Compiler and solver objects pass through many layers of the verifier. The helper proofs leave solver correctness and the effects of callbacks such as those in `trimmed` open ([#491](https://github.com/bhouston/verifyscript/issues/491)).
