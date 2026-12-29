---
title: Verifying D3 Ease with VerifyScript
sidebar_label: D3 Ease
---

# Verifying D3 Ease with VerifyScript

[D3 Ease](https://github.com/d3/d3-ease) maps elapsed time to animation progress. We verified **3 of 44 functions and methods**.

## Bugs found

We found no bugs. A separate runtime check evaluated all the default easing exports at zero and one. Each returned the expected endpoint.

## What the contracts establish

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

A separate attempt to bound `quadOut` over the entire interval reached the solver's resource limit. Its checked contract covers only the three exact values. The combined in-out curves update `t` inside a conditional expression, which the verifier cannot check here. These contracts assume numeric input and leave coercion and monotonicity open.

## Run it yourself

From the [study branch](https://github.com/bhouston/d3-ease/tree/verifyscript-contracts), run the contract check and the separate runtime check.

```sh
vsc check --isolated src/quad.js src/cubic.js
node --input-type=module -e 'import * as ease from "./src/index.js"; for (const [name, f] of Object.entries(ease)) if (f(0) !== 0 || f(1) !== 1) throw Error(name)'
```
