# VerifyScript and Dafny

Dafny offers a useful division of labor for array searches. The author explains what the search has learned so far. The verifier can often work out why the search stops. VerifyScript at `4abf229` already supports the harder part of that proof, but asks authors to spell out both parts.

## What counts as a successful search?

Consider `[0n, 3n, 5n]`. VerifyScript’s [findNonzero](../../examples/native/scan.rts) returns index 1. Its contract also permits index 2, since that element is nonzero, and even 3, the sentinel for a failed search. A replacement implementation that always returned the array length would satisfy both postconditions. The existing contract suffices to protect a caller that checks the sentinel before reading a nonzero value. A caller that treats the sentinel as evidence that every element is zero needs a stronger promise.

[Dafny’s linear search tutorial](https://dafny.org/dafny/OnlineTutorial/guide#arrays) shows how to establish that promise. Its `Find` searches for a key and returns a negative index on failure. A quantified loop invariant records that every earlier element differs from the key. At the end of an unsuccessful search, this fact covers the whole array. The contract allows any matching position on success.

VerifyScript’s [firstNonzero](../../examples/native/first.rts) goes further for its search predicate. Its `allZero(items, index)` invariant becomes a postcondition about the prefix before the result. Returning 2 or 3 would put the nonzero value at index 1 inside that prefix. Only 1 satisfies the full contract. The [compiler tests](../../tests/proof-only.test.ts) also check that proof machinery disappears from the generated JavaScript. The two examples give VerifyScript users a way to see exactly what the extra specification buys them.

## How much progress must the author explain?

Dafny’s [termination tutorial](https://dafny.org/dafny/OnlineTutorial/Termination) describes a simple heuristic. For a guard `i < n`, try `n - i` as the quantity that must shrink. The verifier still checks progress. Dafny also accepts tuples for algorithms where one counter can reset when an earlier counter decreases.

Both VerifyScript searches explicitly declare `decreases items.length - index;`. At `4abf229`, the frontend rejected a missing measure. The [frontend](../../packages/core/src/frontend.ts) now infers a measure for either guard and the [engine](../../packages/core/src/engine.ts) checks progress. The explicit clause makes the proof easy to audit and keeps diagnostics anchored to a source expression. Repetition becomes costly when many loops follow the same pattern.

There is a wrinkle in borrowing Dafny’s heuristic. Both VerifyScript guards combine a bounds check with a test of the current element. The first comparison alone provides a candidate because it must hold whenever the body runs. Replacing `&&` with `||` would invalidate that reasoning. VerifyScript also has to check the subtraction under its [numeric rules](../../packages/docs/docs/verification.md#what-is-checked).

## Action items for VerifyScript

1. **Done** · **Make the contract difference executable.** Test a function that always returns the length against both search contracts. Expect success for the weaker contract and a failed postcondition for the stronger one. The [review test](../../tests/review.test.ts) checks the same unconditional sentinel against both contracts.
2. **Done** · **Infer a measure for simple integer scans.** Start with `i < n` and the same comparison leading a conjunction. Reuse the existing progress checks. Verify both searches with the measure omitted and confirm identical emitted JavaScript. Both searches produced identical output with their measures omitted. The [scan test](../../tests/inferred-loops.test.ts) also checks omission of both annotations.
3. **Done** · **Report failed inference.** Replace the increment with a no-op and check that the diagnostic requests an explicit measure and points to the guard. Test that an explicit measure takes precedence and unsupported guards still request one. The [diagnostic tests](../../tests/inferred-loops.test.ts) cover stalled counters, explicit measures and unsupported guards.
