---
sidebar_label: Verus
---

# VerifyScript versus Verus

[Verus](https://github.com/verus-lang/verus) verifies Rust programs. It separates executable code, mathematical specifications and [proof functions](https://verus-lang.github.io/verus/guide/proof_functions.html) so a proof can be reused without running it in the program.

## Prove a recursive sum

### Verus

The [Verus induction guide](https://verus-lang.github.io/verus/guide/induction.html) defines a mathematical sum, then requires the executable Rust function to return that sum. A contract for the recursive implementation looks like this.

```rust
fn total(n: u32) -> (answer: u32)
    requires triangle(n as nat) <= u32::MAX,
    ensures answer == triangle(n as nat),
    decreases n,
{
    if n == 0 { 0 } else { total(n - 1) + n }
}
```

Here `triangle` is the guide’s specification function. The precondition excludes inputs whose mathematical sum overflows `u32`.

### VerifyScript

The [Verus induction guide](https://verus-lang.github.io/verus/guide/induction.html) sums the integers from one to a given bound. VerifyScript’s [triangular function](https://github.com/bhouston/verifyscript/blob/main/examples/native/triangular.vts) expresses the same formula with exact JavaScript integers.

```text
export function triangular(n: bigint): bigint
  requires n >= 0n;
  ensures 2n * result === n * (n + 1n);
  decreases n;
{
  if (n === 0n) return 0n;
  return n + triangular(n - 1n);
}
```

At zero the formula holds directly. For a positive input, the recursive call has a smaller argument. VerifyScript can use the formula for `n - 1n` to prove it for `n`.

The Verus example uses a 32-bit result and must rule out overflow. With `bigint` the sum has no fixed width. A decreasing argument still gives no guarantee that a large call fits the JavaScript stack.

## Reuse a proof

Use a [specification function](../vts/proofs.md#specify-an-algorithm) to name a property and a [lemma](../vts/proofs.md#reuse-a-proof-in-a-native-module) to prove it once. VerifyScript removes both from emitted JavaScript. In an existing JavaScript file, use [`@lemma`](../jsdoc.md#state-and-use-a-lemma) in a comment.
