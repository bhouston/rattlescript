# Advanced numerical examples

This page is for code where a small rounding error matters, such as a midpoint or a geometric kernel. Read [Numeric modes](numbers.md) first for the numeric types and the rules of floating-point checks.

## Binary64 intervals and error budgets

`verifyBounds` checks one arithmetic expression against explicit input domains. Use it for small numerical kernels when a conservative range suffices. A proof covers the supplied expression and input box only. This API is separate from file verification and never changes a solver premise.

```js
import { verifyBounds } from '@rattlescript/core';

const report = verifyBounds(
  'Number.isFinite(a + b) ? (a + b) * 0.5 : a * 0.5 + b * 0.5',
  { a: 1e308, b: 1e308 },
  { kind: 'ulp', reference: 1e308, tolerance: 0 },
);
```

The result is `proved` even though `possible` includes overflow in the guard. Each input is a single JavaScript number (including NaN or infinity) or an ordered inclusive pair without NaN. Use `[-0, 0]` for both zero signs. The returned `range` gives ordered extrema and a separate `mayNaN` flag. Two NaN extrema mean that no ordered value is possible.

| Contract kind | Required fields                       | Test                                                                    |
| ------------- | ------------------------------------- | ----------------------------------------------------------------------- |
| `finite`      | None                                  | All outputs are finite                                                  |
| `between`     | Ordered finite `min` and `max`        | Inclusive numeric bounds                                                |
| `absolute`    | `reference`, `tolerance`              | Absolute difference at most the tolerance                               |
| `relative`    | Nonzero `reference`, `tolerance`      | Absolute difference at most the tolerance times the reference magnitude |
| `ulp`         | `reference`, safe integer `tolerance` | Distance in ordered binary64 encodings, with −0 and +0 one step apart   |

All error checks require finite outputs and references and an explicit finite nonnegative budget. Absolute and relative checks use exact integer multiples of the least subnormal to avoid rounding the comparison. Choose a budget justified by the application. The checker supplies no default accuracy or automatic input restrictions.

The expression language supports numeric literals, domain names, unary minus, `+`, `-`, `*`, `/`, `Math.abs`, `Math.sqrt`, `Math.sin`, `Math.cos` and a conditional guarded by `Number.isFinite(expression)`. It assumes standard binary64 operations with gradual underflow, correctly rounded square root and unmodified intrinsics. For sine and cosine the only trusted bounds are [−1, 1] for finite arguments and NaN for nonfinite arguments. No transcendental accuracy estimate is assumed.

Rounded operations are monotone on rectangles split at zero signs and infinities. The checker encloses the corner results, tracking NaN separately. It can lose correlations between repeated variables and between a guard and its branches. A proof requires the entire enclosure to satisfy the contract. A single failing output with no possible successful value gives `refuted`. Other failures to prove give `inconclusive`. The diagnostic list flags possible overflow, division by zero, tiny products or quotients (including exact subnormals), and possible cancellation from opposing terms. It inspects both branches, so a warning can concern an unreachable intermediate.

## Error guarantees on methods

Error predicates state how far a result can be from a reference. Use them in the contract of a top-level function or of a method, in the default mode and with `--isolated`. The checker runs the body and enforces the guarantee on the returned value or updated fields. A contract needs no import for them. These predicates also have runtime implementations exported by `@rattlescript/core`, and a call in code that runs is an error.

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

`withinMidpoint(value, a, b, tolerance)` requires finite arguments and compares the value against the exact mathematical midpoint. The solver checks the real inequality `|2 value − a − b| ≤ 2 tolerance`. An additional sufficient condition speeds up the common rounded sum followed by halving. For endpoints of magnitude at most L ≤ 2¹⁰²², the sum stays finite. Rounding the sum then halving contributes at most L × 2⁻⁵³ plus three quarters of the least subnormal. Here L = 2 and a budget of 2⁻⁵¹ covers both contributions. The sufficient condition checks that the observed result equals the rounded computation. Other results still face the exact inequality.

`withinAbsolute(value, reference, tolerance)`, `withinRelative(value, reference, tolerance)` and `withinUlps(value, reference, tolerance)` use the interval API's budget definitions. The reference expression itself evaluates in binary64. All operands must be finite, and a relative reference must be nonzero. Write a finite nonnegative literal for the tolerance, with a safe integer for ULP distance. A solver that reaches its limit remains inconclusive.

For a method writing a box center into a possibly aliased target, use `@ensures withinMidpoint(target.x, old(this.min.x), old(this.max.x), 0)` to demand exactness. On the pinned Three.js Box2 this rejects an overflowing point box, the span from zero to the smallest subnormal, and the span from 1 to the next representable value. The latter has midpoint error exactly 2⁻⁵³. Run `pnpm exec vitest run tests/error-methods.test.ts` for the passing budget and negative controls.
