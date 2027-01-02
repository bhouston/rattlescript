---
title: Formal Verification of D3 Ease
sidebar_label: D3 Ease
---

# Formal Verification of D3 Ease

[D3 Ease](https://github.com/d3/d3-ease) maps elapsed time to animation progress. We used VerifyScript to formally check contracts on **26 functions and methods** and found **0 bugs**.

## Run it yourself

Check out the branch and run the verification:

```sh
git clone --branch verifyscript-case-study https://github.com/bhouston/d3-ease.git
cd d3-ease
pnpm install --frozen-lockfile
pnpm verify
```

## Example contract

The [quadratic](https://github.com/bhouston/d3-ease/blob/verifyscript-case-study/src/quad.js) and [cubic](https://github.com/bhouston/d3-ease/blob/verifyscript-case-study/src/cubic.js) functions start at zero and end at one. Their midpoints distinguish the curves.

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

## Why coverage stops here

The remaining curves take settings such as overshoot and return functions that retain those settings. The closures in `elasticIn` and `custom` need that context ([#491](https://github.com/bhouston/verifyscript/issues/491)). The solver also reached its resource limit when asked to bound `quadOut` over the entire interval. The proofs assume normalized inputs and leave monotonicity open. Callers of the six extracted helpers must meet their preconditions.
