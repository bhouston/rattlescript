---
title: Formal Verification of Behave-Graph
sidebar_label: Behave-Graph
---

# Formal Verification of Behave-Graph

[Behave-Graph](https://github.com/bhouston/behave-graph) runs behavior graphs in TypeScript. We used VerifyScript to formally check contracts on **6 functions and methods** and found **2 bugs**.

## Run it yourself

Check out the branch and run the verification:

```sh
git clone https://github.com/bhouston/behave-graph.git
cd behave-graph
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

### A saved number splits in two

**The contract.** Reading the output of `toSafeString` should preserve each finite value and its position.

**The error.** Build the public package with `pnpm --filter @behave-graph/core build` and run the examples as ES modules from the project root. The separator pattern treats the letter `e` as a delimiter.

```js
import { parseSafeFloats, toSafeString } from './packages/core/dist/index.js';

const saved = toSafeString([1e-7]); // "[1e-7]"
parseSafeFloats(saved); // [1, -7]
```

**The correct behavior.** The result should contain exactly one value, `0.0000001`.

### The fallback never runs for invalid text

**The contract.** The fallback argument supplies the value to use when a token cannot be parsed.

**The error.** The code catches exceptions, but `Number.parseFloat` returns `NaN` on these inputs.

```js
import { parseSafeFloat, parseSafeFloats } from './packages/core/dist/index.js';

parseSafeFloat('invalid', 42); // NaN
parseSafeFloats('[+]', 42); // [NaN]
```

**The correct behavior.** The scalar result should be 42 and the list should contain 42.

## Why coverage stops here

The study covers `mathUtilities.ts` and `parseFloats.ts`. For `toSafeString`, the proof checks the surrounding brackets and the empty list. The model of numeric joins leaves open whether a nonempty list can lose a separator or produce empty text ([#4249](https://github.com/bhouston/verifyscript/issues/4249)). Generated tests count the fields on sample outputs.
