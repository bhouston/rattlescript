# Advanced numerical examples

To bound rounding error, use `verifyBounds` for a single expression or error predicates in a contract. Start with [Numeric modes](numbers.md).

## Binary64 intervals and error budgets

`verifyBounds` checks one arithmetic expression against a range for each input. Use it for a small numerical kernel when a conservative range suffices.

```js
import { verifyBounds } from '@verifyscript/core';

const report = verifyBounds(
  'Number.isFinite(a + b) ? (a + b) * 0.5 : a * 0.5 + b * 0.5',
  { a: 1e308, b: 1e308 },
  { kind: 'ulp', reference: 1e308, tolerance: 0 },
);
```

The result is `proved` even though `possible` includes overflow in the guard. A proof covers the supplied expression and input ranges only. This API is separate from file verification.

| Contract kind | Required fields                       | Test                                                                    |
| ------------- | ------------------------------------- | ----------------------------------------------------------------------- |
| `finite`      | None                                  | All outputs are finite                                                  |
| `between`     | Ordered finite `min` and `max`        | Inclusive numeric bounds                                                |
| `absolute`    | `reference`, `tolerance`              | Absolute difference at most the tolerance                               |
| `relative`    | Nonzero `reference`, `tolerance`      | Absolute difference at most the tolerance times the reference magnitude |
| `ulp`         | `reference`, safe integer `tolerance` | Distance in ordered binary64 encodings, with −0 and +0 one step apart   |

**Details**

- Each input is a single JavaScript number (including NaN or infinity) or an ordered inclusive pair without NaN. Use `[-0, 0]` for both zero signs.
- The returned `range` gives ordered extrema and a separate `mayNaN` flag.
- All error checks require finite outputs and references and an explicit finite nonnegative budget. The checker supplies no default accuracy, so choose a budget that the application justifies.
- The expression language supports numeric literals, input names, unary minus, `+`, `-`, `*`, `/`, `Math.abs`, `Math.sqrt`, `Math.sin`, `Math.cos` and a conditional guarded by `Number.isFinite(expression)`.
- It assumes standard binary64 operations with gradual underflow, correctly rounded square root and unmodified intrinsics. For sine and cosine the only trusted bounds are [−1, 1] for finite arguments and NaN for nonfinite arguments.
- A single failing output with no possible successful value gives `refuted`. Other failures to prove give `inconclusive`.
- The diagnostic list flags possible overflow, division by zero, tiny products or quotients, and possible cancellation.

## Error guarantees on methods

Error predicates state how far a result can be from a reference. Use them in the contract of a top-level function or of a method, in the default mode and with `--isolated`.

```js
class Span {
  /**
   * @return {number}
   * @requires -2 <= this.lo && this.lo <= this.hi && this.hi <= 2
   * @ensures center: withinMidpoint(result, this.lo, this.hi, 4.440892098500626e-16)
   */
  center() {
    return (this.lo + this.hi) * 0.5;
  }
}
```

| Predicate                                     | Test                                                                                |
| --------------------------------------------- | ----------------------------------------------------------------------------------- |
| `withinMidpoint(value, a, b, tolerance)`      | The real inequality `\|2 value − a − b\| ≤ 2 tolerance`, against the exact midpoint |
| `withinAbsolute(value, reference, tolerance)` | The `absolute` budget of the interval API                                           |
| `withinRelative(value, reference, tolerance)` | The `relative` budget. The reference must be nonzero.                               |
| `withinUlps(value, reference, tolerance)`     | The `ulp` budget. The tolerance is a safe integer.                                  |

All operands must be finite. Write a finite nonnegative literal for the tolerance. The reference expression itself evaluates in binary64. A contract needs no import for the predicates. `@verifyscript/core` also exports runtime implementations, but a call in code that runs is an error.

In the example the endpoints have a magnitude of at most 2, and a budget of 2⁻⁵¹ covers the rounding of the sum and of the halving. A tolerance of `0` demands the exact midpoint.

## Limits

- `verifyBounds` can lose the connection between repeated variables and between a guard and its branches, so it can fail to prove a true bound. It inspects both branches of a conditional, so a warning can concern a value that is never computed.
- An error predicate whose proof reaches the solver limit remains inconclusive.
