---
title: Formal Verification of Threeify
sidebar_label: Threeify
---

# Formal Verification of Threeify

[Threeify](https://github.com/bhouston/threeify) provides TypeScript math and rendering tools for 3D graphics. We verified contracts on **10 of 16 functions and methods** in the scalar math and number formatting code. A single small number can turn into two values when the library reads its own output.

[Proof levels and contract strength](index.md#proof-levels-and-contract-strength) in the review of 10 study proofs

| Core | Under assumptions | Independent exact | Repeated exact | Loose | Undecided | Missing |
| ---: | ----------------: | ----------------: | -------------: | ----: | --------: | ------: |
|    2 |                 8 |                 3 |              0 |     7 |         0 |       0 |

## Run it yourself

```sh
git clone https://github.com/bhouston/threeify.git
cd threeify
pnpm install --frozen-lockfile
pnpm verify
node --test verifyscript.test.mjs
```

The [CI checks](https://github.com/bhouston/threeify/pull/329) verify 10 functions and run generated inputs separately.

## Example contract

For finite inputs, the difference must lie strictly inside the tolerance interval. Equality at either boundary fails the test.

```ts
/**
 * @requires Number.isFinite(a) && Number.isFinite(b)
 * @ensures result === (-tolerance < a - b && a - b < tolerance)
 */
export function equalsTolerance(a: number, b: number, tolerance: number = EPSILON): boolean {
  return Math.abs(a - b) < tolerance;
}
```

## Bugs found

| Bug                                                                                                                                      | Affected                            |
| ---------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------- |
| **Invalid text bypasses the fallback.** Parsing `'invalid'` with fallback 42 gives `NaN`. The same happens to the token `'+'` in a list. | `parseSafeFloat`, `parseSafeFloats` |
| **An exponent becomes a separate value.** Reading `[1e-7]` gives two entries.                                                            | `parseSafeFloats`                   |
| **A large odd integer passes the power-of-two test.** The first integer above 2³² passes.                                                | `isPow2`                            |
| **Wrapping a small integer changes it.** With the unusually large period `Number.MAX_SAFE_INTEGER`, 2 becomes 1.                         | `positiveModulo`                    |

### A saved number splits in two

**The contract.** Reading the output of `toSafeString` should preserve each finite value and its position.

**The error.** Build the public package with `pnpm --filter @threeify/math exec tsc` and run the examples as ES modules from the project root. The separator pattern treats the letter `e` as a delimiter.

```js
import { parseSafeFloats, toSafeString } from './packages/math/dist/index.js';

const saved = toSafeString([1e-7]); // "[1e-7]"
parseSafeFloats(saved); // [1, -7]
```

**The correct behavior.** The result should contain exactly one value, `0.0000001`.

### The fallback never runs for invalid text

**The contract.** The fallback argument supplies the value to use when a token cannot be parsed.

**The error.** The code catches exceptions, but `Number.parseFloat` returns `NaN` on these inputs.

```js
import { parseSafeFloat, parseSafeFloats } from './packages/math/dist/index.js';

parseSafeFloat('invalid', 42); // NaN
parseSafeFloats('[+]', 42); // [NaN]
```

**The correct behavior.** The scalar result should be 42 and the list should contain 42.

### Large integers lose their high bits

**The contract.** Every integer power of two above one is even.

**The error.** JavaScript converts both operands of the bitwise test to 32 bits. The test sees 1 and 0.

```js
import { isPow2 } from './packages/math/dist/index.js';

isPow2(2 ** 32 + 1); // true
```

**The correct behavior.** This odd safe integer should fail the test.

### Adding a period changes an in-range value

**The contract.** Euclidean modulo preserves every integer from zero up to the period, excluding the period itself.

**The error.** Adding the period to the first remainder produces 2⁵³ + 1, which rounds to 2⁵³ before the second remainder.

```js
import { positiveModulo } from './packages/math/dist/index.js';

positiveModulo(2, Number.MAX_SAFE_INTEGER); // 1
```

**The correct behavior.** Both inputs are safe integers and 2 is already in range. The result should be 2.

## Why coverage stops here

The contract for `toSafeString` proves that the text starts with `[`, ends with `]` and equals `[]` for an empty list. Generated tests also count the fields in the output. The model of numeric joins leaves open whether a nonempty list can produce empty text or lose a separator ([#4249](https://github.com/bhouston/verifyscript/issues/4249)).

The list parser filters tokens with `Boolean` and calls the scalar parser inside a callback. The inventory counts that callback separately.

| Limitation                                          | Functions | Example                 | Issue                                                                                                                        |
| --------------------------------------------------- | --------: | ----------------------- | ---------------------------------------------------------------------------------------------------------------------------- |
| Filtering tokens and parsing them inside a callback |         2 | `parseSafeFloats`       | [#2243](https://github.com/bhouston/verifyscript/issues/2243), [#2413](https://github.com/bhouston/verifyscript/issues/2413) |
| Rounding a logarithm can break the proposed bound   |         2 | `ceilPow2`, `floorPow2` | [#3406](https://github.com/bhouston/verifyscript/issues/3406)                                                                |
| Invalid text breaks the fallback promise            |         1 | `parseSafeFloat`        | See the fallback example above                                                                                               |
| Bounding a floating-point remainder                 |         1 | `positiveModulo`        | [#2552](https://github.com/bhouston/verifyscript/issues/2552)                                                                |

For unsigned 32-bit integers, `isPow2` rejects zero, accepts one and rejects every odd value above one. This leaves open which positive even numbers it accepts. The [32-bit conversion](https://github.com/bhouston/verifyscript/issues/3407) also puts the failing example `2 ** 32 + 1` outside the proof.

### Rounding near powers of two

Even between 1 and 2³¹, the proposed bounds `ceilPow2(x) >= x` and `floorPow2(x) <= x` can fail. In Node, `Math.log2` rounds to 4 just above 16 and to 3 just below 8. Applying the ceiling or floor leaves those exponents unchanged.

```js
import { ceilPow2, floorPow2 } from './packages/math/dist/index.js';

ceilPow2(16.000000000000004); // 16
floorPow2(7.999999999999999); // 8
```

## Scope

We studied [Functions.ts](https://github.com/bhouston/threeify/blob/main/packages/math/src/Functions.ts). The rest of the repository is outside this study. For example, the angle contracts check signs, zero, one unit and a half turn. The [generated tests](https://github.com/bhouston/threeify/blob/main/verifyscript.test.mjs) also check round trips at other angles.

## Comparing check settings

The [configuration trial](https://github.com/bhouston/verifyscript/actions/runs/53258249073) verified 8 contracts in each of five runs on the same inputs. Modular checking kept each invocation in one batch. Assuming stable globals or no external aliases added no coverage. See [how to interpret these checks](index.md#comparing-check-settings).
