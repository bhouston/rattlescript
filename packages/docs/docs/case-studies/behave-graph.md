---
title: Formal Verification of Behave-Graph
sidebar_label: Behave-Graph
---

# Formal Verification of Behave-Graph

[Behave-Graph](https://github.com/bhouston/behave-graph) runs behavior graphs in TypeScript. We verified contracts on **6 of 9 functions and methods** in the scalar math and number formatting code. A single small number can turn into two values when the library reads its own output.

[Proof levels and contract strength](index.md#proof-levels-and-contract-strength) in the review of 6 study proofs

| Core | Under assumptions | Independent exact | Repeated exact | Loose | Undecided | Missing |
| ---: | ----------------: | ----------------: | -------------: | ----: | --------: | ------: |
|    1 |                 5 |                 2 |              0 |     4 |         0 |       0 |

## Run it yourself

```sh
git clone https://github.com/bhouston/behave-graph.git
cd behave-graph
pnpm install --frozen-lockfile
pnpm verify
node --test verifyscript.test.mjs
```

The [CI checks](https://github.com/bhouston/behave-graph/pull/243) verify 6 functions and run generated inputs separately.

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

The contract for `toSafeString` proves that the text starts with `[`, ends with `]` and equals `[]` for an empty list. Generated tests also count the fields in the output. The model of numeric joins leaves open whether a nonempty list can produce empty text or lose a separator ([#4249](https://github.com/bhouston/verifyscript/issues/4249)).

The list parser filters tokens with `Boolean` and calls the scalar parser inside a callback. The inventory counts that callback separately.

| Limitation                                          | Functions | Example           | Issue                                                                                                                        |
| --------------------------------------------------- | --------: | ----------------- | ---------------------------------------------------------------------------------------------------------------------------- |
| Filtering tokens and parsing them inside a callback |         2 | `parseSafeFloats` | [#2243](https://github.com/bhouston/verifyscript/issues/2243), [#2413](https://github.com/bhouston/verifyscript/issues/2413) |
| Invalid text breaks the fallback promise            |         1 | `parseSafeFloat`  | See the fallback example above                                                                                               |

## Scope

We studied [mathUtilities.ts](https://github.com/bhouston/behave-graph/blob/main/packages/core/src/mathUtilities.ts) and [parseFloats.ts](https://github.com/bhouston/behave-graph/blob/main/packages/core/src/parseFloats.ts). The rest of the repository is outside this study. For example, the angle contracts check signs, zero, one unit and a half turn. The [generated tests](https://github.com/bhouston/behave-graph/blob/main/verifyscript.test.mjs) also check round trips at other angles.

## Comparing check settings

The [configuration trial](https://github.com/bhouston/verifyscript/actions/runs/53258249073) verified 5 contracts in each of five runs on the same inputs. Modular checking kept each invocation in one batch. Assuming stable globals or no external aliases added no coverage. See [how to interpret these checks](index.md#comparing-check-settings).
