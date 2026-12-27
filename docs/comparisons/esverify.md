# RattleScript and esverify

The most useful idea to borrow from [esverify](https://github.com/levjj/esverify#supported-features) is a way to prove a function correct for **any callback satisfying a contract**. RattleScript already borrows one level of call expansion from this JavaScript research prototype. Expanding a known implementation answers a different question from checking what happens when a caller supplies the implementation.

## What can two calls guarantee?

In [esverify’s higher-order tests](https://github.com/levjj/esverify/blob/183b077e0ecbf1904eb3b62a62ff73cf40b004c7/tests/higher-order.ts#L39-L68), `twice(f, n)` returns `f(f(n))`. A `spec` predicate says that `f` accepts an integer and returns a strictly larger integer. The tests expect three distinct checks to succeed.

1. The first result is an integer, so it is legal to pass it back to `f`.
2. Each call increases its input by at least one in integer arithmetic. The final result exceeds `n + 1`.
3. The concrete increment function supplied by the caller satisfies the required contract.

This separates responsibility for the callback from responsibility for its use. The proof of `twice` also covers a callback that adds ten. It cannot establish that every callback adds exactly one.

[RattleScript’s inlining test](../../tests/inline.test.ts) makes a useful companion example. It calls a fixed `next` twice on a nonnegative `bigint`. The helper promises only growth, while the caller promises **exactly** `value + 2n`. RattleScript marks the failure as abstract because the contract permits larger jumps. With `--inline-calls`, it can inspect both calls and prove the exact result. That precision costs modularity. Changing `next` to add ten preserves its contract and breaks the caller. If exact increments are part of the API, strengthening the helper’s postcondition makes that dependency explicit.

## Where the guarantees differ

The esverify example also exposes a numerical pitfall. Its increment function requires `Number.isInteger(n)`. In Node.js, `2 ** 53` passes that check, yet adding one rounds back to the input. Applying the increment twice still produces `9007199254740992`, so the claimed strict inequality fails at runtime. This is a check of the example’s JavaScript arithmetic. The upstream tests describe expected verifier outcomes. RattleScript’s use of `bigint` avoids that rounding issue, and its [numeric modes](../../packages/docs/docs/numbers.md#mix-integers-and-floats) distinguish safe integers from floating-point calculations.

The [native example](../../examples/native/callbacks.rts) now proves `twice` using `IncreasingBigInt` as the first parameter of a private function. Both `increment` and `addTen` pass. Substituting the identity produces a counterexample at the argument. The caller must supply a named function from the same module with a single arithmetic return.

[GrowingStep<T>](../../examples/native/growing-step.rts) takes a further step. A helper can forward an opaque context to a callback. The caller can supply a bigint or a fresh record with one readonly bigint field. For example, adding `context.delta * context.delta` fails strict growth at zero even if the current caller supplies a positive value. Adding another `1n` makes the [proof work for every context](../../tests/growing-step.test.ts). A captured write or a stronger precondition falls outside this pure contract.

RattleScript’s [parameter representation](../../packages/core/src/ir.ts) has no general function sort. Its [isolated notification rule](../../packages/docs/docs/classes/aliasing-and-calls.md#state-preserving-notifications) lets a method require that a replacement callback preserve state, but the checker leaves that obligation to the caller. This narrow rule keeps the implementation small and supports existing mutable JavaScript classes. A general callback contract would also need to account for exceptions and writes through captured aliases.

## Action items for RattleScript

1. **Done** · **First, pin down the arithmetic.** Add paired tests for a direct `next(next(n))` with a growth contract. Prove the lower bound for nonnegative `bigint` inputs and reproduce the failed increment at `2 ** 53` in floating-point mode. The [inlining test](../../tests/inline.test.ts) checks exact increments. The [paired growth tests](../../tests/growth.test.ts) prove the integer case and reproduce binary64 stagnation in JavaScript.
2. **Done** · **Prototype a restricted callback parameter.** Start with pure, named, nonrecursive `bigint` functions. Verify `twice` once from the callback contract. Accept both increment and add-ten, and reject an identity function at the argument site. The [callback tests](../../tests/callbacks.test.ts) also check emitted dispatch and invalidate dependent proofs after an edit.
3. **Done** · **Test the boundaries before broadening support.** Reject callbacks requiring a narrower input domain, throwing, or writing captured state. Distinguish a failed callback obligation from an unsupported callback body in JSON diagnostics. The [frontend](../../packages/core/src/frontend.ts) rejects unsupported bodies. A supported body that fails strict growth receives a distinct callback obligation diagnostic. The separate [notification rule](../../packages/docs/docs/classes/aliasing-and-calls.md#state-preserving-notifications) still assumes preservation.
