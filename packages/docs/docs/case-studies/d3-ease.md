---
title: Formal Verification of D3 Ease
sidebar_label: D3 Ease
---

# Formal Verification of D3 Ease

[D3 Ease](https://github.com/d3/d3-ease) maps elapsed time to animation progress. We verified **26 of 50 functions and methods**.

[Proof levels and contract strength](index.md#proof-levels-and-contract-strength) in the batch review of 26 study proofs

| Core | Under assumptions | Independent exact | Repeated exact | Loose | Undecided | Missing |
| ---: | ----------------: | ----------------: | -------------: | ----: | --------: | ------: |
|   17 |                 9 |                 0 |              1 |    25 |         0 |       0 |

## Run it yourself

```sh
git clone --branch verifyscript-contracts https://github.com/bhouston/d3-ease.git
cd d3-ease
pnpm install --frozen-lockfile
pnpm verify
```

The batch review reproduced all 26 contract proofs.

## Example contract

The [quadratic](https://github.com/bhouston/d3-ease/blob/verifyscript-contracts/src/quad.js) and [cubic](https://github.com/bhouston/d3-ease/blob/verifyscript-contracts/src/cubic.js) functions start at zero and end at one. Their midpoints distinguish the curves.

| Function  | Progress halfway through | Proved range on the unit interval |
| --------- | -----------------------: | --------------------------------- |
| `quadIn`  |                     0.25 | 0 to 1                            |
| `quadOut` |                     0.75 | Inconclusive                      |
| `cubicIn` |                    0.125 | 0 to 1                            |

The contract for `cubicIn` specifies the range and the three exact values.

```js
/**
 * @requires 0 <= t && t <= 1
 * @ensures 0 <= result && result <= 1
 * @ensures t !== 0 || result === 0
 * @ensures t !== 1 || result === 1
 * @ensures t !== 0.5 || result === 0.125
 */
```

## Bugs found

We found no bugs. A separate runtime check evaluated all the default easing exports at zero and one. Each returned the expected endpoint.

## What the contracts establish

The incoming and outgoing quadratic and cubic functions and both combined curves preserve the endpoints. The linear function preserves the input, including signed zero. The [bounce](https://github.com/bhouston/d3-ease/blob/verifyscript-contracts/src/bounce.js) and [circular](https://github.com/bhouston/d3-ease/blob/verifyscript-contracts/src/circle.js) families also preserve both endpoints. Circular proofs assume nonnegative square-root arguments. The sine and cosine calls require finite arguments. The sinusoidal checks cover both endpoints of `sinIn` and the start of `sinOut` and `sinInOut`.

For [exponential easing](https://github.com/bhouston/d3-ease/blob/verifyscript-contracts/src/exp.js), the incoming curve ends at one, the outgoing curve starts at zero and the combined curve passes through one half at the midpoint. The shared `tpmt` helper maps zero to one and returns a value between −0.001 and 1.

Six helpers handle [back easing](https://github.com/bhouston/d3-ease/blob/verifyscript-contracts/src/back.js) and [polynomial easing](https://github.com/bhouston/d3-ease/blob/verifyscript-contracts/src/poly.js). The back curves preserve both endpoints for overshoot parameters from −10 through 10. For positive exponents through 10, the incoming polynomial starts at zero, the outgoing polynomial ends at one, and the combined curve preserves both endpoints. The first two stay in the unit interval.

## Why coverage stops here

Every named calculation is verified. What remains are the back, elastic and polynomial curves with a setting, such as the overshoot. A function called `custom` takes the setting and returns the curve, which has another function as its property. Support for closures would extend coverage the most.

The table lists all 24 functions that are not verified.

| Limitation                                                                                              | Functions | Example     | Issue                                                                                                                                                                                     |
| ------------------------------------------------------------------------------------------------------- | --------- | ----------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Functions inside another function                                                                       | 15        | `elasticIn` | [#491](https://github.com/bhouston/verifyscript/issues/491)                                                                                                                               |
| Functions that return a function with a setting as its property, and are called where they are declared | 9         | `custom`    | [#491](https://github.com/bhouston/verifyscript/issues/491), [#2601](https://github.com/bhouston/verifyscript/issues/2601), [#2824](https://github.com/bhouston/verifyscript/issues/2824) |

## Scope

The original source has 44 functions, including 24 nested functions and callbacks. The study branch moves the calculations from six configurable closures into named helpers. Their factories and wrappers remain outside the proofs. The six wrapper calls have unchecked preconditions. The branch also splits updates such as `--t` and `t *= 2` into separate statements and reuses the checked square in `cubicIn`.

A separate attempt to bound `quadOut` over the whole interval reached the solver's resource limit. So did the range proof for `sinInOut` and finiteness checks for the elastic family's sine arguments. The checked contracts assume normalized numeric inputs and leave monotonicity open. The [comparison script](https://github.com/bhouston/d3-ease/blob/verifyscript-contracts/verifyscript-equivalence.mjs) matched 207,858 results against the original source, including customized curves, boundary values and randomized times.

[`vsc check --review`](../ai-agents.md#review-the-contract) finds that 1 of the 26 contracts allows only one result for each permitted input, by repeating the body of the function. Another 25 allow more than one result for some input.

## Comparing check settings

The [configuration trial](https://github.com/bhouston/verifyscript/actions/runs/53259409430) verified 26 contracts in each of five runs on the same inputs. Modular checking kept each invocation in one batch. Either extra assumption made all 17 core proofs conditional. See [how to interpret these checks](index.md#comparing-check-settings).
