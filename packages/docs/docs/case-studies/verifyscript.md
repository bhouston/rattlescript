---
title: Verifying VerifyScript with VerifyScript
sidebar_label: VerifyScript
---

# Verifying VerifyScript with VerifyScript

[VerifyScript](https://github.com/bhouston/verifyscript) checks JavaScript and TypeScript functions against contracts. Its command-line tool also reports how much of a project those contracts cover.

We added and verified contracts on **35 of 1,872 declarations** in its core and CLI packages.

## How it was integrated

To verify the arithmetic and reporting helpers, run `pnpm check:core` in a VerifyScript checkout.

Two more checks cover [contract parsing and trigonometry](https://github.com/bhouston/verifyscript/blob/main/packages/core/src/verified-es.js). The normalized clause must occur in the original text and cannot be longer. Only `atan2` takes two arguments among the modeled trigonometric functions. When we deliberately made it unary, the checker returned `method = "atan2"` as a counterexample.

## Bugs found

**Contract.** Moving a function between source files without changing it should leave project coverage unchanged. With a 100% threshold, one verified function and one skipped function must fail the check. The [CLI test](https://github.com/bhouston/verifyscript/blob/main/tests/cli-output.test.ts#L323) expresses that rule as an assertion.

```ts
expect(run()).toMatchObject({
  status: 1,
  stdout: expect.stringContaining('1 skipped. Verified coverage 50%'),
});
```

**Error.** With one verified function and one unverified function, moving the latter into a file of its own raised the score from 50% to 100%. Writing an unverified function as `export default () => 1` could also hide it.

**Correction.** [The CLI regression tests](https://github.com/bhouston/verifyscript/pull/1200/files) require a 100% threshold to fail in both cases. An imported helper must count only once. A check with an explicit file list still measures just that selection.

## Limits to further coverage

The contracts cover individual helpers. They leave the behavior of the underlying solver outside the check.
