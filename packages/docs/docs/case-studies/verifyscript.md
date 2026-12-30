---
title: Verifying VerifyScript with VerifyScript
sidebar_label: VerifyScript
---

# Verifying VerifyScript with VerifyScript

[VerifyScript](https://github.com/bhouston/verifyscript) checks JavaScript and TypeScript functions against contracts and reports how much of a project those contracts cover. We verified contracts on **43 of 1,891 declarations** in its core and CLI packages and found that moving one function into a file of its own raised the reported coverage from 50% to 100%.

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

## How it was integrated

The contracts cover arithmetic and reporting helpers, [contract parsing](https://github.com/bhouston/verifyscript/blob/main/packages/core/src/verified-es.js) and [trigonometry](https://github.com/bhouston/verifyscript/blob/main/packages/ir/src/verified-math.js). The normalized clause must occur in the original text and cannot be longer. Only `atan2` takes two arguments among the modeled trigonometric functions. When we deliberately made it unary, the checker returned `method = "atan2"` as a counterexample.

The [runtime helper contracts](https://github.com/bhouston/verifyscript/blob/main/packages/core/src/verified-runtime.ts) check the conditions on normal return from assertions, integer bounds on capacities, the existence of an array element reaching a threshold and the two extrema of an empty array.

## Run it yourself

Run `pnpm check:core` in a VerifyScript checkout.

## Limits to further coverage

The contracts cover individual helpers. They leave the behavior of the underlying solver outside the check.
