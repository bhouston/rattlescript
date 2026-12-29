# Advanced numerical examples

This page shows two ways to bound the rounding error of floating-point code such as a midpoint or a geometric kernel: `verifyBounds` for one expression and error predicates in a contract. Read [Numeric modes](numbers.md) first.

## Binary64 intervals and error budgets

`verifyBounds` checks one arithmetic expression against explicit input domains. Use it for small numerical kernels when a conservative range suffices.

```js
import { verifyBounds } from '@verifyscript/core';

const report = verifyBounds(
  'Number.isFinite(a + b) ? (a + b) * 0.5 : a * 0.5 + b * 0.5',
  { a: 1e308, b: 1e308 },
  { kind: 'ulp', reference: 1e308, tolerance: 0 },
);
```

The result is `proved` even though `possible` includes overflow in the guard. A proof covers the supplied expression and input box only. This API is separate from file verification and never changes a solver premise.

| Contract kind | Required fields                       | Test                                                                    |
| ------------- | ------------------------------------- | ----------------------------------------------------------------------- |
| `finite`      | None                                  | All outputs are finite                                                  |
| `between`     | Ordered finite `min` and `max`        | Inclusive numeric bounds                                                |
| `absolute`    | `reference`, `tolerance`              | Absolute difference at most the tolerance                               |
| `relative`    | Nonzero `reference`, `tolerance`      | Absolute difference at most the tolerance times the reference magnitude |
| `ulp`         | `reference`, safe integer `tolerance` | Distance in ordered binary64 encodings, with −0 and +0 one step apart   |

**Details**

- Each input is a single JavaScript number (including NaN or infinity) or an ordered inclusive pair without NaN. Use `[-0, 0]` for both zero signs.
- The returned `range` gives ordered extrema and a separate `mayNaN` flag. Two NaN extrema mean that no ordered value is possible.
- All error checks require finite outputs and references and an explicit finite nonnegative budget. The checker supplies no default accuracy or automatic input restrictions, so choose a budget that the application justifies.
- Absolute and relative checks use exact integer multiples of the least subnormal to avoid rounding the comparison.
- The expression language supports numeric literals, domain names, unary minus, `+`, `-`, `*`, `/`, `Math.abs`, `Math.sqrt`, `Math.sin`, `Math.cos` and a conditional guarded by `Number.isFinite(expression)`.
- It assumes standard binary64 operations with gradual underflow, correctly rounded square root and unmodified intrinsics. For sine and cosine the only trusted bounds are [−1, 1] for finite arguments and NaN for nonfinite arguments.
- A single failing output with no possible successful value gives `refuted`. Other failures to prove give `inconclusive`.
- The diagnostic list flags possible overflow, division by zero, tiny products or quotients (including exact subnormals), and possible cancellation from opposing terms.

## Error guarantees on methods

Error predicates state how far a result can be from a reference. Use them in the contract of a top-level function or of a method, in the default mode and with `--isolated`. The checker runs the body and enforces the guarantee on the returned value or updated fields.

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

For a rounded sum followed by halving, with endpoints of magnitude at most L ≤ 2¹⁰²², the sum stays finite and the error is at most L × 2⁻⁵³ plus three quarters of the least subnormal. In the example L = 2, and a budget of 2⁻⁵¹ covers both contributions. The checker uses this bound where the result equals the rounded computation. Other results still face the exact inequality.

For a method that writes a box center into a possibly aliased target, use `@ensures withinMidpoint(target.x, old(this.min.x), old(this.max.x), 0)` to demand exactness. On the pinned Three.js Box2 this rejects an overflowing point box, the span from zero to the smallest subnormal, and the span from 1 to the next representable value, whose midpoint error is exactly 2⁻⁵³.

## Limits

- `verifyBounds` encloses the corner results of rounded operations, which are monotone on rectangles split at zero signs and infinities. It can lose correlations between repeated variables and between a guard and its branches, and a proof requires the entire enclosure to satisfy the contract.
- `verifyBounds` inspects both branches of a conditional, so a warning can concern an unreachable intermediate.
- An error predicate whose proof reaches the solver limit remains inconclusive.
