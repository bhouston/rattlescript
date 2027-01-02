---
title: Formal Verification of Threeify
sidebar_label: Threeify
---

# Formal Verification of Threeify

[Threeify](https://github.com/bhouston/threeify) provides TypeScript math and rendering tools for 3D graphics. We used VerifyScript to formally check contracts on **10 functions and methods** and found **4 bugs**.

## Run it yourself

Check out the branch and run the verification:

```sh
git clone https://github.com/bhouston/threeify.git
cd threeify
pnpm install --frozen-lockfile
pnpm verify
```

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

The study covers `Functions.ts`. The `toSafeString` contract checks the surrounding brackets and the empty list. For a nonempty list, the numeric join model leaves open whether the output can be empty or lose a separator ([#4249](https://github.com/bhouston/verifyscript/issues/4249)). Generated tests check the number of fields on sample outputs.
