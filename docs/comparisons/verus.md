# RattleScript and Verus

Both projects teach induction by adding the integers from one to _n_. The most interesting difference appears when the programmer moves the addition from after the recursive call to before it. In [Verus for Rust](https://verus-lang.github.io/verus/guide/induction.html), a recursive argument about the sum can survive that rewrite as a separate proof. RattleScript supports private recursive lemmas for implementations that share a mathematical property in one native module.

## Why the position of the recursive call matters

[RattleScript’s triangular function](../../examples/native/triangular.rts) takes a nonnegative `bigint`. It calls itself on a smaller argument and adds the current term on the way back. Its postcondition states the familiar formula without division.

```text
ensures 2n * result === n * (n + 1n);
```

For an input of `10n`, the [compiler test](../../tests/compiler.test.ts) checks that the emitted JavaScript returns `55n`. For the general case, the verifier can use the postcondition of the smaller call as its induction hypothesis. Exact integer arithmetic keeps the contract short. As the [verification limits](../../packages/docs/docs/verification.md#what-is-checked) explain, proving that the argument decreases leaves open whether a large input will exhaust the JavaScript stack.

The [Verus tutorial](https://verus-lang.github.io/verus/guide/induction.html) uses a 32-bit unsigned result and a mathematical specification called `triangle`. Callers must establish that the final sum fits. In the simple recursive version, expanding the definition once tells the verifier that the sum for the preceding input also fits.

Now pass a running total into each recursive call, starting at zero. At step four, the accumulator holds six and the program adds four. Why does a guarantee about the final sum of 55 ensure that this intermediate addition fits? The missing general fact is that every prefix sum is bounded by the final sum. Verus lets the programmer prove this once by induction in `triangle_is_monotonic` and invoke it at the addition. The proof recurses even though the addition itself needs no such computation.

## What a reusable proof adds

Verus distinguishes [specifications, proofs and executable code](https://verus-lang.github.io/verus/guide/modes.html). Authors have to learn which calls each context permits and sometimes supply an explicit induction argument. In return, a [proof function](https://verus-lang.github.io/verus/guide/proof_functions.html) gives callers a checked fact without adding work to the binary.

RattleScript at `4abf229` already [erases specifications and snapshots](../../tests/proof-only.test.ts). A `spec function` can name a predicate, and an assertion can ask the verifier to establish it locally. Neither packages a multi-step proof for reuse. For the original `bigint` example, the direct contract is simpler. A reusable bound becomes valuable when several callers have to show that intermediate values fit a storage format.

RattleScript supports [proof imports](../../tests/proof-imports.test.ts). A native library can export a lemma or pure specification for use by multiple callers. RattleScript checks the shared declaration once per verification run and erases the import from each emitted module. The [Three.js clamp test](../../tests/three-proof-imports.test.ts) also shows that a false imported bound prevents emission.

## Action items for RattleScript

1. **Done** · **Start with private, nonrecursive lemmas in native modules.** Check each body against its postcondition and require callers to establish its preconditions. Prove that adding a nonnegative term cannot decrease a sum. Reject a call with a negative term. The [lemma tests](../../tests/lemmas.test.ts) verify growth and reject a call with a negative argument.
2. **Done** · **Enforce erasure and isolation.** Reject calls that change executable state or determine a return value. Compile a function with and without a redundant lemma call and compare both JavaScript and declaration output. The [stride test](../../tests/lemmas.test.ts) compares both outputs and runs the emitted module.
3. **Done** · **Extend the [recursion checks](../../tests/recursion.test.ts) to lemmas.** Prove that `i * (i + 1)` is monotone for nonnegative integers by induction on the upper index. Reject a proof that calls itself with unchanged arguments, even when the claimed conclusion is true. The [monotonicity example](../../examples/native/monotone.rts) decreases the upper index. [Regression tests](../../tests/lemmas.test.ts) reject unchanged and increasing arguments.
